"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { z } from "zod";

import { auth } from "@/lib/auth";
import { bumpRevision } from "@/lib/realtime";
import { prisma, withSessionLock } from "@/lib/db";
import {
  buildStandardSchedule,
  standardPartCents,
} from "@/lib/engine/schedule";

// Action de l'éditeur d'affaires (maquette BO-10) : crée une affaire
// complète dans la session — carte d'identité, calibrage, échéancier
// standard généré par le moteur et script d'événements optionnel
// (jusqu'à trois transformations épinglées sur l'échéancier).
// Réservée à l'animateur ; une affaire d'apparition au jalon courant
// est immédiatement souscriptible, une affaire d'un jalon futur
// reste PROGRAMMED (le moteur l'ouvrira le moment venu, brique S7b).

async function requireAnimatorSessionId(): Promise<string> {
  const session = await auth();
  const role = session?.user?.role;
  if (!session?.user?.sessionId || (role !== "ANIMATOR" && role !== "ADMIN")) {
    throw new Error("Action réservée à l'animateur de la session.");
  }
  return session.user.sessionId;
}

const dealSchema = z.object({
  name: z.string().trim().min(3, "Nom de l'affaire requis."),
  beneficiary: z.string().trim().min(3, "Bénéficiaire requis."),
  activityDescription: z.string().trim(),
  assetDescription: z.string().trim(),
  type: z.enum(["CREDIT_BAIL", "CAPITAL", "PRET_PARTICIPATIF"]),
  credibilityNote: z.coerce.number().int().min(0).max(20),
  riskProfile: z.enum(["A", "B", "C"]),
  // Montant saisi en euros : équipement HT (crédit-bail) ou levée /
  // prêt (capital, participatif).
  amountEuros: z.coerce.number().positive().max(100_000_000),
  expectedTriPercent: z.coerce.number().min(0).max(60),
  durationMonths: z.coerce.number().int().min(12).max(360),
  appearAtStep: z.coerce.number().int().min(0).max(4),
});

const eventSchema = z.object({
  anchorMonth: z.coerce.number().int().min(0).max(360),
  type: z.enum(["RETARD", "DEFAUT", "SINISTRE", "SUCCES", "SORTIE"]),
  label: z.string().trim().min(3),
  transformation: z.enum(["DELAY", "SUSPEND", "REDUCE", "INCREASE", "CLOSE"]),
  transformationParam: z.coerce.number().int().min(0).max(120).nullable(),
});

// Un événement n'est créé que si l'animateur a choisi un type ET
// rempli un libellé ; la transformation DELAY demande un paramètre
// (mois), les autres l'acceptent (pourcentage, ou aucun).
function parseEvent(
  formData: FormData,
  index: number
): z.infer<typeof eventSchema> | null {
  const type = formData.get(`ev${index}Type`);
  const label = formData.get(`ev${index}Label`);
  if (typeof type !== "string" || type === "" || typeof label !== "string" || label.trim() === "") {
    return null;
  }
  const paramRaw = formData.get(`ev${index}Param`);
  const parsed = eventSchema.safeParse({
    anchorMonth: formData.get(`ev${index}Anchor`),
    type,
    label,
    transformation: formData.get(`ev${index}Transform`),
    transformationParam:
      typeof paramRaw === "string" && paramRaw.trim() !== ""
        ? paramRaw
        : null,
  });
  return parsed.success ? parsed.data : null;
}

export async function createDealAction(formData: FormData): Promise<void> {
  const sessionId = await requireAnimatorSessionId();

  const parsed = dealSchema.safeParse({
    name: formData.get("name"),
    beneficiary: formData.get("beneficiary"),
    activityDescription: formData.get("activityDescription") ?? "",
    assetDescription: formData.get("assetDescription") ?? "",
    type: formData.get("type"),
    credibilityNote: formData.get("credibilityNote"),
    riskProfile: formData.get("riskProfile"),
    amountEuros: formData.get("amountEuros"),
    expectedTriPercent: formData.get("expectedTriPercent"),
    durationMonths: formData.get("durationMonths"),
    appearAtStep: formData.get("appearAtStep"),
  });
  if (!parsed.success) {
    redirect("/animation/affaires/editeur?statut=invalide");
  }
  const input = parsed.data;
  const isCoupDeCoeur = formData.get("isCoupDeCoeur") !== null;

  // Calibrage moteur (convention S5) : en crédit-bail, le montant
  // souscrit est l'acompte du montage (10 % de l'équipement) ; en
  // capital ou participatif, c'est la levée ou le prêt saisi.
  const targetAmountCents = Math.round(
    input.type === "CREDIT_BAIL"
      ? input.amountEuros * 10
      : input.amountEuros * 100
  );
  const partPerSubscriberCents = standardPartCents(targetAmountCents);

  const schedule = buildStandardSchedule({
    type: input.type,
    targetAmountCents,
    expectedTriPercent: input.expectedTriPercent,
    durationMonths: input.durationMonths,
  });
  if (schedule.length === 0) {
    redirect("/animation/affaires/editeur?statut=invalide");
  }

  const events = [1, 2, 3]
    .map((index) => parseEvent(formData, index))
    .filter((event): event is z.infer<typeof eventSchema> => event !== null);

  // Synchronisation (03/12) : le jalon ouvert est relu SOUS le verrou
  // puis l'affaire est créée dans la même transaction — une
  // validation d'étape concurrente ne peut pas s'intercaler.
  await withSessionLock(sessionId, async (tx) => {
    const openStep = await tx.sessionStep.findFirst({
      where: { sessionId, status: "OPEN" },
      orderBy: { step: "asc" },
    });
    const status =
      openStep !== null && input.appearAtStep <= openStep.step
        ? ("OPEN" as const)
        : ("PROGRAMMED" as const);

    const deal = await tx.deal.create({
      data: {
        sessionId,
        name: input.name,
        beneficiary: input.beneficiary,
        activityDescription: input.activityDescription,
        assetDescription: input.assetDescription,
        type: input.type,
        isCoupDeCoeur,
        credibilityNote: input.credibilityNote,
        riskProfile: input.riskProfile,
        targetAmountCents,
        partPerSubscriberCents,
        expectedTriPercent: input.expectedTriPercent,
        durationMonths: input.durationMonths,
        appearAtStep: input.appearAtStep,
        status,
      },
    });
    await tx.scheduleEntry.createMany({
      data: schedule.map((entry) => ({ ...entry, dealId: deal.id })),
    });
    if (events.length > 0) {
      await tx.gameEvent.createMany({
        data: events.map((event) => ({
          dealId: deal.id,
          anchorMonth: event.anchorMonth,
          type: event.type,
          label: event.label,
          transformation: event.transformation,
          transformationParam: event.transformationParam,
        })),
      });
    }
  });

  await bumpRevision(sessionId);
  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
  revalidatePath("/");
  redirect("/animation/affaires");
}

// Édition d'une affaire éditable (passe S10n, retour d'Olivier :
// « les affaires doivent pouvoir être éditées si elles ne sont pas
// encore passées » ; élargi 04/12 : « les affaires de départ doivent
// rester modifiables, quoi qu'il arrive ») : tant qu'aucun joueur
// n'a pris position dessus, l'animateur peut corriger sa carte
// d'identité, son calibrage et son script d'événements depuis
// l'éditeur prérempli (?id=…). Sont éditables : une affaire
// PROGRAMMÉE (pas encore apparue) et une affaire OUVERTE sans
// position ni écriture de trésorerie — les affaires de départ
// (appearAtStep 0) restent OPEN après un reset, elles doivent
// rester corrigeables en toute période du jeu. L'échéancier
// standard est REGENERÉ (le calibrage change les acomptes et les
// loyers) et les événements sont REMPLACÉS. Une affaire où des
// positions vivent (OPEN souscrite, CLOSED, LOST) garde son
// échéancier : le réécrire réécrirait l'histoire du journal de
// trésorerie.
export async function updateDealAction(
  dealId: string,
  formData: FormData
): Promise<void> {
  const sessionId = await requireAnimatorSessionId();

  const parsed = dealSchema.safeParse({
    name: formData.get("name"),
    beneficiary: formData.get("beneficiary"),
    activityDescription: formData.get("activityDescription") ?? "",
    assetDescription: formData.get("assetDescription") ?? "",
    type: formData.get("type"),
    credibilityNote: formData.get("credibilityNote"),
    riskProfile: formData.get("riskProfile"),
    amountEuros: formData.get("amountEuros"),
    expectedTriPercent: formData.get("expectedTriPercent"),
    durationMonths: formData.get("durationMonths"),
    appearAtStep: formData.get("appearAtStep"),
  });
  if (!parsed.success) {
    redirect("/animation/affaires/editeur?statut=invalide");
  }
  const input = parsed.data;
  const isCoupDeCoeur = formData.get("isCoupDeCoeur") !== null;

  // Calibrage moteur (convention S5) : en crédit-bail, le montant
  // souscrit est l'acompte du montage (10 % de l'équipement) ; en
  // capital ou participatif, c'est la levée ou le prêt saisi.
  const targetAmountCents = Math.round(
    input.type === "CREDIT_BAIL"
      ? input.amountEuros * 10
      : input.amountEuros * 100
  );
  const partPerSubscriberCents = standardPartCents(targetAmountCents);

  const schedule = buildStandardSchedule({
    type: input.type,
    targetAmountCents,
    expectedTriPercent: input.expectedTriPercent,
    durationMonths: input.durationMonths,
  });
  if (schedule.length === 0) {
    redirect("/animation/affaires/editeur?statut=invalide");
  }

  const events = [1, 2, 3]
    .map((index) => parseEvent(formData, index))
    .filter((event): event is z.infer<typeof eventSchema> => event !== null);

  // Synchronisation (03/12) : l'affaire est relue sous le verrou, le
  // jalon ouvert aussi ; l'édition (statut, échéancier regénéré,
  // événements remplacés) se joue dans la même transaction — elle ne
  // peut pas s'entrelacer avec une prise de position ni avec une
  // validation d'étape.
  await withSessionLock(sessionId, async (tx) => {
    const deal = await tx.deal.findUnique({
      where: { id: dealId },
    });
    if (!deal || deal.sessionId !== sessionId) {
      throw new Error("Affaire inconnue dans cette session.");
    }
    // Retour Olivier 04/12 : une affaire OUVERTE sans aucune position
    // ni écriture de trésorerie reste éditable — les affaires de
    // départ (appearAtStep 0) sinon restaient inéditables en toute
    // période du jeu, le reset les laissant OPEN. Dès qu'un joueur y
    // souscrit, l'échéancier ne se réécrit plus (le journal fait
    // foi) ; les affaires closes ou perdues restent figées.
    let positionsCount = 0;
    let transactionsCount = 0;
    if (deal.status === "OPEN") {
      positionsCount = await tx.position.count({ where: { dealId: deal.id } });
      transactionsCount = await tx.cashTransaction.count({
        where: { dealId: deal.id },
      });
    }
    const editable =
      deal.status === "PROGRAMMED" ||
      (deal.status === "OPEN" &&
        positionsCount === 0 &&
        transactionsCount === 0);
    if (!editable) {
      throw new Error(
        "Seule une affaire sans souscription vivante peut être éditée : des joueurs y ont déjà pris position."
      );
    }
    const openStep = await tx.sessionStep.findFirst({
      where: { sessionId, status: "OPEN" },
      orderBy: { step: "asc" },
    });
    const status =
      openStep !== null && input.appearAtStep <= openStep.step
        ? ("OPEN" as const)
        : ("PROGRAMMED" as const);

    await tx.deal.update({
      where: { id: deal.id },
      data: {
        name: input.name,
        beneficiary: input.beneficiary,
        activityDescription: input.activityDescription,
        assetDescription: input.assetDescription,
        type: input.type,
        isCoupDeCoeur,
        credibilityNote: input.credibilityNote,
        riskProfile: input.riskProfile,
        targetAmountCents,
        partPerSubscriberCents,
        expectedTriPercent: input.expectedTriPercent,
        durationMonths: input.durationMonths,
        appearAtStep: input.appearAtStep,
        status,
      },
    });
    // Échéancier regénéré et script d'événements remplacé : une
    // affaire éditable n'a ni position ni écriture de trésorerie,
    // tout peut être réécrit sans toucher à l'histoire.
    await tx.scheduleEntry.deleteMany({ where: { dealId: deal.id } });
    await tx.scheduleEntry.createMany({
      data: schedule.map((entry) => ({ ...entry, dealId: deal.id })),
    });
    await tx.gameEvent.deleteMany({ where: { dealId: deal.id } });
    if (events.length > 0) {
      await tx.gameEvent.createMany({
        data: events.map((event) => ({
          dealId: deal.id,
          anchorMonth: event.anchorMonth,
          type: event.type,
          label: event.label,
          transformation: event.transformation,
          transformationParam: event.transformationParam,
        })),
      });
    }
  });

  await bumpRevision(sessionId);
  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
  revalidatePath("/");
  redirect("/animation/affaires");
}

// Clôture FORCÉE par l'animateur (passe S10l, retour tablette
// d'Olivier 01/12) : dans la vraie vie, une levée de capital a une
// deadline — les 20 % que personne n'a pris restent à la charge du
// client, l'affaire est bouclée au niveau atteint. L'animateur
// ferme l'affaire à son pourcentage ACTUEL : plus aucune
// souscription ni complément possible, les positions existantes
// gardent leurs droits (flux et gains au prorata de leur part).
// Une affaire fermée sous 100 % est signalée « close · forcée » ;
// l'animateur peut la ROUVRIR tant que le jalon n'est pas validé.
export async function forceCloseDealAction(dealId: string): Promise<void> {
  const sessionId = await requireAnimatorSessionId();

  // Synchronisation (03/12) : relecture sous le verrou — la clôture
  // ne peut pas s'entrelacer avec une prise de position sur l'affaire
  // ni avec une validation d'étape.
  await withSessionLock(sessionId, async (tx) => {
    const deal = await tx.deal.findUnique({
      where: { id: dealId },
      include: { positions: true },
    });
    if (!deal || deal.sessionId !== sessionId) {
      throw new Error("Affaire inconnue dans cette session.");
    }
    if (deal.status !== "OPEN") {
      throw new Error("Seule une affaire ouverte peut être clôturée.");
    }

    await tx.deal.update({
      where: { id: deal.id },
      data: { status: "CLOSED" },
    });
  });

  await bumpRevision(sessionId);
  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
  revalidatePath("/");
  revalidatePath(`/affaires/${dealId}`);
}

// Réouverture d'une affaire clôturée de force (fermée sous 100 %) :
// l'animateur fait machine arrière tant que le jalon n'est pas
// validé — les joueurs peuvent à nouveau la compléter. Une affaire
// close à 100 % par remplissage ne se rouvre PAS d'ici : c'est le
// retrait/la baisse d'une position du jalon courant qui la rouvre
// (règle du jeu, moteur).
export async function reopenDealAction(dealId: string): Promise<void> {
  const sessionId = await requireAnimatorSessionId();

  // Synchronisation (03/12) : relecture sous le verrou — la
  // réouverture (place remise en jeu) ne peut pas s'entrelacer avec
  // une prise de position ni avec une validation d'étape.
  await withSessionLock(sessionId, async (tx) => {
    const deal = await tx.deal.findUnique({
      where: { id: dealId },
      include: { positions: true },
    });
    if (!deal || deal.sessionId !== sessionId) {
      throw new Error("Affaire inconnue dans cette session.");
    }
    const souscritCents = deal.positions.reduce(
      (sum, position) => sum + position.investedCents,
      0
    );
    if (deal.status !== "CLOSED" || souscritCents >= deal.targetAmountCents) {
      throw new Error(
        "Seule une affaire clôturée sous 100 % (forçage animateur) peut être rouverte."
      );
    }

    await tx.deal.update({
      where: { id: deal.id },
      data: { status: "OPEN" },
    });
  });

  await bumpRevision(sessionId);
  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
  revalidatePath("/");
  revalidatePath(`/affaires/${dealId}`);
}
