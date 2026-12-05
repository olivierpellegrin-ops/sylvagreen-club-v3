"use server";

import { revalidatePath } from "next/cache";

import { type Prisma } from "@prisma/client";

import { auth } from "@/lib/auth";
import { prisma, withSessionLock } from "@/lib/db";
import { bumpRevision } from "@/lib/realtime";
import {
  ADMIN_REGIONS,
  dealToStockImport,
  eventScriptItemSchema,
  importNewCount,
} from "@/lib/readyDeals";
import { buildStandardSchedule, standardPartCents } from "@/lib/engine/schedule";

// Actions du stock tampon (chantier affaires : G1 import d'essai, G2
// simulation). L'import copie les affaires du club courant vers le
// stock (outil JETABLE en attendant le push Zoho du chantier 1) ;
// « Simuler dans ce club » crée la copie Deal dans la session du club
// sélectionné (spec §3.4 : une même PRÊTE est simulable dans
// plusieurs clubs, une copie indépendante par session ; la ReadyDeal
// reste au stock, réutilisable).

async function requireAnimatorSessionId(): Promise<string> {
  const session = await auth();
  const role = session?.user?.role;
  if (!session?.user?.sessionId || (role !== "ANIMATOR" && role !== "ADMIN")) {
    throw new Error("Action réservée à l'animateur de la session.");
  }
  return session.user.sessionId;
}

export async function importClubDealsToStockAction(): Promise<void> {
  const sessionId = await requireAnimatorSessionId();

  // Les plus récemment modifiées d'abord : ce sont elles que la
  // règle des NOUVELLES retiendra (affaires fraîches = parcours
  // d'édition le plus réaliste).
  const deals = await prisma.deal.findMany({
    where: { sessionId },
    include: { events: true },
    orderBy: { updatedAt: "desc" },
  });
  if (deals.length === 0) {
    throw new Error("Aucune affaire à importer : le club n'a pas encore d'affaire.");
  }

  const existingNames = new Set(
    (
      await prisma.readyDeal.findMany({
        select: { name: true },
      })
    ).map((readyDeal) => readyDeal.name)
  );
  const toImport = deals.filter((deal) => !existingNames.has(deal.name));
  if (toImport.length === 0) {
    throw new Error(
      "Toutes les affaires du club sont déjà dans le stock d'essai."
    );
  }

  const newCount = importNewCount(toImport.length);
  // Champ Json Prisma : null au SOMMET interdit tel quel (clé omise
  // sans script) ; les null IMBRIQUÉS passent au runtime, le cast
  // satisfait seulement le type InputJsonValue.
  await prisma.readyDeal.createMany({
    data: toImport.map((deal, index) => {
      const { eventScript, ...core } = dealToStockImport(deal);
      return {
        ...core,
        status: index < newCount ? ("NEW" as const) : ("READY" as const),
        ...(eventScript !== null
          ? { eventScript: eventScript as unknown as Prisma.InputJsonValue }
          : {}),
      };
    }),
  });

  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
}

// Simulation dans un club (brique G2, spec §3.4/§4) : copie Deal
// complète dans la session visée — carte d'identité, calibrage,
// échéancier standard REGENERÉ par le moteur (source de vérité
// unique : rien d'échelonné ne vit dans le stock), script
// d'événements recopié non révélé. Garde R1 DOUBLE : le bouton est
// désactivé sur une NOUVELLE côté UI, et l'action serveur refuse
// aussi — pas d'édition, pas de simulation, aucun contournement.
// Une même ReadyDeal ne se simule pas deux fois dans le MÊME club
// (une copie par session ; les autres clubs restent libres).
export async function simulateReadyDealAction(
  readyDealId: string,
  sessionId: string
): Promise<void> {
  await requireAnimatorSessionId();

  const readyDeal = await prisma.readyDeal.findUnique({
    where: { id: readyDealId },
  });
  // Garde R1 : une NOUVELLE n'est jamais simulable.
  if (!readyDeal) {
    throw new Error("Affaire du stock introuvable.");
  }
  if (readyDeal.status !== "READY") {
    throw new Error(
      "Pas d'édition, pas de simulation : cette affaire est NOUVELLE, éditez-la et enregistrez-la d'abord."
    );
  }
  // R2/R3 : PRÊTE = données minimales valides. Une affaire éditée les
  // porte forcément (l'édition pop-up, G3, le garantira) ; on
  // revalide ici, la garde serveur ne fait confiance à personne.
  if (
    readyDeal.productType === null ||
    readyDeal.targetAmountCents === null ||
    readyDeal.durationMonths === null ||
    readyDeal.credibilityNote === null
  ) {
    throw new Error(
      "Données incomplètes : complétez le type, le montant, la durée et la note à l'édition avant de simuler."
    );
  }

  // Captures TYPÉES avant la closure : le rétrécissement TypeScript
  // (garde null ci-dessus) ne survit pas à l'intérieur du callback
  // withSessionLock, on fige donc les valeurs non nulles ici.
  const dealProductType = readyDeal.productType;
  const dealCredibilityNote = readyDeal.credibilityNote;
  const dealDurationMonths = readyDeal.durationMonths;

  const targetAmountCents = readyDeal.targetAmountCents;
  const expectedTriPercent = readyDeal.targetIrr ?? 0;
  const schedule = buildStandardSchedule({
    type: dealProductType,
    targetAmountCents,
    expectedTriPercent,
    durationMonths: dealDurationMonths,
  });
  if (schedule.length === 0) {
    throw new Error("Calibrage invalide : l'échéancier standard est vide.");
  }

  // Script d'événements sérialisé (spec §6.3) : revalidé au passage,
  // items invalides ignorés silencieusement (le stock d'essai peut
  // venir de l'import, jamais d'un éditeur malveillant).
  const parsedScript = eventScriptItemSchema
    .array()
    .max(3)
    .safeParse(readyDeal.eventScript ?? []);
  const events = parsedScript.success ? parsedScript.data : [];

  await withSessionLock(sessionId, async (tx) => {
    const clubSession = await tx.clubSession.findUnique({
      where: { id: sessionId },
      select: { id: true },
    });
    if (!clubSession) {
      throw new Error("Club introuvable.");
    }
    // Une copie par club : déjà simulée ici = refus.
    const already = await tx.deal.findFirst({
      where: { sessionId, readyDealId },
      select: { id: true },
    });
    if (already) {
      throw new Error("Cette affaire est déjà simulée dans ce club.");
    }
    // Même règle que l'ancien éditeur (createDealAction) : une
    // affaire d'apparition au jalon courant est immédiatement
    // OUVERTE, une apparition future reste PROGRAMMÉE.
    const openStep = await tx.sessionStep.findFirst({
      where: { sessionId, status: "OPEN" },
      orderBy: { step: "asc" },
    });
    const status =
      openStep !== null && readyDeal.appearAtStep <= openStep.step
        ? ("OPEN" as const)
        : ("PROGRAMMED" as const);

    const deal = await tx.deal.create({
      data: {
        sessionId,
        name: readyDeal.name,
        beneficiary: readyDeal.beneficiary ?? "",
        activityDescription: readyDeal.descriptionActivity ?? "",
        assetDescription: readyDeal.descriptionEquipment ?? "",
        type: dealProductType,
        isCoupDeCoeur: readyDeal.favourite,
        credibilityNote: dealCredibilityNote,
        riskProfile:
          readyDeal.riskLevel === "A" || readyDeal.riskLevel === "B" || readyDeal.riskLevel === "C"
            ? readyDeal.riskLevel
            : ("B" as const),
        targetAmountCents,
        partPerSubscriberCents: standardPartCents(targetAmountCents),
        expectedTriPercent,
        durationMonths: dealDurationMonths,
        appearAtStep: readyDeal.appearAtStep,
        status,
        // Traçabilité de la copie (spec §7) : quelle ReadyDeal, et
        // sa région (ciblage géographique du club).
        readyDealId,
        region: readyDeal.region,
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
}

// Région administrative du club (brique G2, spec §5, arbitrage
// D-G3) : saisie par l'animateur sur l'écran Affaires ; elle pilote
// le tri du stock (région du club d'abord), le badge doré et les
// filtres région. Pas de bump de révision : la région ne change
// aucune donnée du jeu côté joueur (D-G2 : stock invisible FO).
export async function setClubRegionAction(
  sessionId: string,
  formData: FormData
): Promise<void> {
  await requireAnimatorSessionId();

  const formRegion = formData.get("region");
  const trimmed =
    typeof formRegion === "string" ? formRegion.trim() : "";
  if (trimmed !== "" && !(ADMIN_REGIONS as readonly string[]).includes(trimmed)) {
    throw new Error("Région administrative inconnue.");
  }

  const clubSession = await prisma.clubSession.findUnique({
    where: { id: sessionId },
    select: { id: true },
  });
  if (!clubSession) {
    throw new Error("Club introuvable.");
  }

  await prisma.clubSession.update({
    where: { id: sessionId },
    data: { region: trimmed === "" ? null : trimmed },
  });

  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
}
