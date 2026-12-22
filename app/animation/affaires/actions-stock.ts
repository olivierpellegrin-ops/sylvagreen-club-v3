"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { Prisma } from "@prisma/client";

import { requireAnimatorSessionId } from "@/lib/animSession";
import { prisma, withSessionLock } from "@/lib/db";
import { bumpRevision } from "@/lib/realtime";
import {
  ADMIN_REGIONS,
  dealToStockImport,
  eventScriptItemSchema,
  importNewCount,
  type EventScriptItem,
} from "@/lib/readyDeals";
import {
  buildSpvSchedule,
  buildStandardSchedule,
  standardPartCents,
} from "@/lib/engine/schedule";
import { affairesHref, formContext, parseDealForm } from "@/lib/dealForm";
import { canSimulateReadyDeal } from "@/lib/dealGuards";

// Actions du stock tampon (chantier affaires : G1 import d'essai, G2
// simulation, G3 pop-up d'édition BO-10 v2) :
//   - l'import copie les affaires du club courant vers le stock
//     (outil JETABLE en attendant le push Zoho du chantier 1) ;
//   - « Simuler dans ce club » crée la copie Deal dans la session du
//     club sélectionné (spec §3.4 : une même PRÊTE est simulable dans
//     plusieurs clubs, une copie indépendante par session ; la
//     ReadyDeal reste au stock, réutilisable) ;
//   - updateReadyDealAction sauvegarde la pop-up d'édition sur une
//     affaire du stock : l'enregistrement d'une NOUVELLE la fait
//     passer PRÊTE (verte, simulable) ;
//   - duplicateToStockAction (Dupliquer dans la pop-up) est LE mode
//     de création manuelle depuis l'arbitrage D-G4 (le bouton
//     « + Nouvelle affaire » a disparu) : la copie retombe TOUJOURS
//     dans le stock, en NOUVELLE, éditable dans la même pop-up.

// Brique C11 : la session à animer vient de l'environnement animateur
// (lib/animSession), plus du JWT joueur.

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

// URL de retour vers la vue Affaires avec le bandeau d'erreur
// (?erreur=<code>, mapping dans la page, même pattern que la vue
// Session). Retour recette 17/12 : simuler une affaire déjà
// simulée dans le club levait une exception depuis un <form>,
// d'où un Runtime Error Next.js en dev — une action serveur
// appelée depuis un form ne doit JAMAIS throw pour un refus
// utilisateur attendu, elle redirige avec le code d'erreur.
function hrefErreur(
  context: { club: string; region: string },
  code: string
): string {
  const base = affairesHref(context);
  return `${base}${base.includes("?") ? "&" : "?"}erreur=${code}`;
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
// Brique G3 : l'action est aussi appelée depuis le pied de la
// pop-up d'édition ; le contexte (club sélectionné + filtre
// région) voyagent en champs cachés et la redirection referme la
// pop-up sur la vue Affaires.
export async function simulateReadyDealAction(
  readyDealId: string,
  sessionId: string,
  formData: FormData
): Promise<void> {
  await requireAnimatorSessionId();
  // Contexte figé une seule fois : redirections d'erreur comme de
  // succès (club + filtre région préservés).
  const context = formContext(formData);

  const readyDeal = await prisma.readyDeal.findUnique({
    where: { id: readyDealId },
  });
  // Garde R1 : une NOUVELLE n'est jamais simulable.
  if (!readyDeal) {
    redirect(hrefErreur(context, "introuvable"));
  }
  if (!canSimulateReadyDeal(readyDeal.status)) {
    redirect(hrefErreur(context, "nouvelle"));
  }
  // R2/R3 : PRÊTE = données minimales valides. Une affaire éditée les
  // porte forcément (l'édition pop-up G3 le garantit) ; on
  // revalide ici, la garde serveur ne fait confiance à personne.
  if (
    readyDeal.productType === null ||
    readyDeal.targetAmountCents === null ||
    readyDeal.durationMonths === null ||
    readyDeal.credibilityNote === null
  ) {
    redirect(hrefErreur(context, "incomplete"));
  }

  // Captures TYPÉES avant la closure : le rétrécissement TypeScript
  // (garde null ci-dessus) ne survit pas à l'intérieur du callback
  // withSessionLock, on fige donc les valeurs non nulles ici.
  const dealProductType = readyDeal.productType;
  const dealCredibilityNote = readyDeal.credibilityNote;
  const dealDurationMonths = readyDeal.durationMonths;

  const targetAmountCents = readyDeal.targetAmountCents;
  const expectedTriPercent = readyDeal.targetIrr ?? 0;
  // Moteur SPV (v3.16.0, lot 2) : un CRÉDIT-BAIL chiffré (loyers
  // réels poussés par le BO v0.16.0) génère l'échéancier du modèle
  // métier réel V3 « marge canalisée » : le club ne touche que SA
  // part de la marge de taux entre le loyer client et le loyer
  // bancaire, son apport lui est restitué au closing. Sans loyers
  // (affaire non chiffrée, capital, participatif), repli sur le
  // profil illustratif historique.
  const pretBancaireCents =
    readyDeal.financedAmountCents !== null
      ? readyDeal.financedAmountCents -
        (readyDeal.contributionCents ?? targetAmountCents)
      : null;
  const spvSchedule =
    dealProductType === "CREDIT_BAIL"
      ? buildSpvSchedule({
          targetAmountCents,
          loyerClientCents: readyDeal.loyerClientCents,
          loyerBanqueCents: readyDeal.loyerBanqueCents,
          vrClientCents: readyDeal.vrCents,
          clubMarginPct: readyDeal.clubMarginPct,
          pretBancaireCents,
          durationMonths: dealDurationMonths,
        })
      : [];
  const schedule =
    spvSchedule.length > 0
      ? spvSchedule
      : buildStandardSchedule({
          type: dealProductType,
          targetAmountCents,
          expectedTriPercent,
          durationMonths: dealDurationMonths,
        });
  if (schedule.length === 0) {
    redirect(hrefErreur(context, "calibrage"));
  }

  // Script d'événements sérialisé (spec §6.3) : revalidé au passage,
  // items invalides ignorés silencieusement (le stock d'essai peut
  // venir de l'import, jamais d'un éditeur malveillant).
  const parsedScript = eventScriptItemSchema
    .array()
    .max(5)
    .safeParse(readyDeal.eventScript ?? []);
  const events = parsedScript.success ? parsedScript.data : [];

  await withSessionLock(sessionId, async (tx) => {
    const clubSession = await tx.clubSession.findUnique({
      where: { id: sessionId },
      select: { id: true, clubId: true },
    });
    if (!clubSession) {
      redirect(hrefErreur(context, "club"));
    }
    // R-AFF (22/12, verrou 2, arbitrage Olivier) : une session de
    // club ne simule QUE les affaires AFFECTÉES à son club par
    // l'administrateur (Console des clubs du BO Zoho, seul détenteur
    // du verrou 1 — ajouter une affectation la fait apparaître ici,
    // la retirer la fait disparaître). Les sessions SANS club
    // (démos d'origine, clubId null) gardent la simulation libre :
    // elles ne relèvent pas du découpage en clubs.
    if (clubSession.clubId !== null) {
      const affectation = await tx.clubAffaire.findFirst({
        where: {
          clubId: clubSession.clubId,
          affaireId: readyDealId,
          mode: "SIMULATION",
        },
        select: { id: true },
      });
      if (!affectation) {
        redirect(hrefErreur(context, "nonaffectee"));
      }
    }
    // Une copie par club : déjà simulée ici = refus.
    const already = await tx.deal.findFirst({
      where: { sessionId, readyDealId },
      select: { id: true },
    });
    if (already) {
      redirect(hrefErreur(context, "simulee"));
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
        // Brique 3 « Économie réelle » (FO-2) : le montage SPV réel
        // voyage avec la copie — nullable, l'affaire d'éditeur ou du
        // seed n'en porte pas et la fiche masque la section.
        spvCostCents: readyDeal.spvCostCents,
        spvFeesCents: readyDeal.spvFeesCents,
        financedAmountCents: readyDeal.financedAmountCents,
        contributionRatioPct: readyDeal.contributionRatioPct,
        contributionCents: readyDeal.contributionCents,
        clientContributionCents: readyDeal.clientContributionCents,
        clubRaiseCents: readyDeal.clubRaiseCents,
        clubRaisePct: readyDeal.clubRaisePct,
        equipmentAmountCents: readyDeal.equipmentAmountCents,
        // Moteur SPV (v3.16.0) : les loyers réels voyagent avec la
        // copie — la fiche FO-2 en tire la ventilation et le TRI réel.
        loyerClientCents: readyDeal.loyerClientCents,
        loyerBanqueCents: readyDeal.loyerBanqueCents,
        vrCents: readyDeal.vrCents,
        clubMarginPct: readyDeal.clubMarginPct,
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
  // Brique G3 : depuis la pop-up comme depuis une carte du stock,
  // la simulation referme l'écran sur la vue Affaires, contexte
  // (club + filtre région) préservé.
  redirect(affairesHref(context));
}

// Sauvegarde de la pop-up d'édition sur une affaire du STOCK
// (brique G3, spec §6.3 état 1 de la maquette) : la pop-up porte
// l'intégralité des données de l'ancienne page éditeur ; à
// l'enregistrement la fiche du stock est mise à jour et une
// NOUVELLE passe PRÊTE (verte, simulable). La garde R1 tient :
// une affaire PRÊTE ne redevient jamais NOUVELLE. L'échéancier
// n'est PAS stocké (R3) : buildStandardSchedule ne sert qu'à
// valider le calibrage saisi, la simulation le régénérera.
// Pas de bump de révision : le stock est invisible côté joueur
// (D-G2).
export async function updateReadyDealAction(
  readyDealId: string,
  formData: FormData
): Promise<void> {
  await requireAnimatorSessionId();
  const context = formContext(formData);

  const parsed = parseDealForm(formData);
  if (parsed === null) {
    redirect(
      `/animation/affaires?edit=ready:${readyDealId}&statut=invalide&${new URLSearchParams(
        context
      ).toString()}`
    );
  }
  const { input, region, isCoupDeCoeur, events } = parsed;

  // Calibrage moteur (retour Olivier 07/12) : le champ du formulaire
  // est le MONTANT SOUSCRIT en euros, identique au FO (acompte du
  // montage en crédit-bail) — conversion centimes ×100 pour tous
  // les types, plus aucune dérivation par type.
  const targetAmountCents = Math.round(input.amountEuros * 100);

  // Validation du calibrage par la source de vérité unique : un
  // échéancier vide = calibrage impossible, la fiche ne passe pas
  // PRÊTE avec des données qui ne simuleront jamais.
  const schedule = buildStandardSchedule({
    type: input.type,
    targetAmountCents,
    expectedTriPercent: input.expectedTriPercent,
    durationMonths: input.durationMonths,
  });
  if (schedule.length === 0) {
    redirect(
      `/animation/affaires?edit=ready:${readyDealId}&statut=invalide&${new URLSearchParams(
        context
      ).toString()}`
    );
  }

  const existing = await prisma.readyDeal.findUnique({
    where: { id: readyDealId },
    select: { id: true },
  });
  if (!existing) {
    throw new Error("Affaire du stock introuvable.");
  }

  // Champ Json Prisma (leçon G1) : les null IMBRIQUÉS passent au
  // runtime, le cast satisfait le type ; un script vidé devient
  // DbNull (SQL NULL), une clé omise laisserait l'ancien script.
  await prisma.readyDeal.update({
    where: { id: readyDealId },
    data: {
      name: input.name,
      beneficiary: input.beneficiary,
      descriptionActivity: input.activityDescription,
      descriptionEquipment: input.assetDescription,
      productType: input.type,
      credibilityNote: input.credibilityNote,
      riskLevel: input.riskProfile,
      favourite: isCoupDeCoeur,
      targetAmountCents,
      durationMonths: input.durationMonths,
      targetIrr: input.expectedTriPercent,
      appearAtStep: input.appearAtStep,
      region,
      eventScript:
        events.length > 0
          ? (events as unknown as Prisma.InputJsonValue)
          : Prisma.DbNull,
      // R2 : l'enregistrement d'une NOUVELLE la fait passer PRÊTE ;
      // une PRÊTE reste PRÊTE, jamais de retour en arrière.
      status: "READY",
      editedAt: new Date(),
    },
  });

  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
  redirect(affairesHref(context));
}

// Dupliquer (brique G3, arbitrage D-G4 : LA création manuelle) :
// la copie retombe dans le STOCK GLOBAL, en NOUVELLE — jamais
// directement dans un club. Depuis une affaire du stock ou une
// affaire simulée (y compris ENGAGÉE, lecture seule : Dupliquer
// reste la seule action disponible, maquette BO-10 v2 état 3), la
// copie porte carte d'identité, calibrage, région et script
// d'événements sérialisé ; zohoDealId null (elle ne vient pas de
// Zoho, l'idempotence R5 ne la concerne pas). La redirection
// ouvre la pop-up d'édition SUR LA COPIE : l'animateur l'ajuste,
// l'enregistre (elle passe PRÊTE) puis la simule dans le club de
// son choix.

// Champs copiés par Dupliquer : carte d'identité + calibrage de la
// source, sans zohoDealId (la copie ne vient pas de Zoho) et sans
// échéancier (R3 : il sera régénéré à la simulation).
interface DuplicateCore {
  name: string;
  beneficiary: string | null;
  region: string | null;
  descriptionActivity: string | null;
  descriptionEquipment: string | null;
  productType: "CREDIT_BAIL" | "CAPITAL" | "PRET_PARTICIPATIF" | null;
  credibilityNote: number | null;
  riskLevel: string | null;
  favourite: boolean;
  targetAmountCents: number | null;
  durationMonths: number | null;
  targetIrr: number | null;
  // Montage SPV réel (brique 3, FO-2) : la copie d'une affaire
  // chiffrée porte son montage ; nullable (affaire d'éditeur/seed).
  spvCostCents: number | null;
  spvFeesCents: number | null;
  financedAmountCents: number | null;
  contributionRatioPct: number | null;
  contributionCents: number | null;
  clientContributionCents: number | null;
  clubRaiseCents: number | null;
  clubRaisePct: number | null;
  equipmentAmountCents: number | null;
  // Moteur SPV (v3.16.0) : loyers réels du chiffrage, copiés comme le
  // reste du montage.
  loyerClientCents: number | null;
  loyerBanqueCents: number | null;
  vrCents: number | null;
  clubMarginPct: number | null;
  appearAtStep: number;
}

// Source « affaire du stock » : copie directe des champs, script
// sérialisé revalidé (un stock d'essai peut contenir n'importe
// quoi) — items invalides = copie sans script.
async function loadReadyDuplicate(
  sourceId: string
): Promise<{ core: DuplicateCore; eventScript: EventScriptItem[] | null }> {
  const readyDeal = await prisma.readyDeal.findUnique({
    where: { id: sourceId },
  });
  if (!readyDeal) {
    throw new Error("Affaire du stock introuvable.");
  }
  const parsedScript = eventScriptItemSchema
    .array()
    .max(5)
    .safeParse(readyDeal.eventScript ?? []);
  return {
    core: {
      name: readyDeal.name,
      beneficiary: readyDeal.beneficiary,
      region: readyDeal.region,
      descriptionActivity: readyDeal.descriptionActivity,
      descriptionEquipment: readyDeal.descriptionEquipment,
      productType: readyDeal.productType,
      credibilityNote: readyDeal.credibilityNote,
      riskLevel: readyDeal.riskLevel,
      favourite: readyDeal.favourite,
      targetAmountCents: readyDeal.targetAmountCents,
      durationMonths: readyDeal.durationMonths,
      targetIrr: readyDeal.targetIrr,
      spvCostCents: readyDeal.spvCostCents,
      spvFeesCents: readyDeal.spvFeesCents,
      financedAmountCents: readyDeal.financedAmountCents,
      contributionRatioPct: readyDeal.contributionRatioPct,
      contributionCents: readyDeal.contributionCents,
      clientContributionCents: readyDeal.clientContributionCents,
      clubRaiseCents: readyDeal.clubRaiseCents,
      clubRaisePct: readyDeal.clubRaisePct,
      equipmentAmountCents: readyDeal.equipmentAmountCents,
      loyerClientCents: readyDeal.loyerClientCents,
      loyerBanqueCents: readyDeal.loyerBanqueCents,
      vrCents: readyDeal.vrCents,
      clubMarginPct: readyDeal.clubMarginPct,
      appearAtStep: readyDeal.appearAtStep,
    },
    eventScript: parsedScript.success ? parsedScript.data : null,
  };
}

// Source « affaire simulée » : mappage catalogue → stock (G1),
// y compris le script reconstitué depuis les événements créés.
async function loadDealDuplicate(
  sourceId: string
): Promise<{ core: DuplicateCore; eventScript: EventScriptItem[] | null }> {
  const deal = await prisma.deal.findUnique({
    where: { id: sourceId },
    include: { events: true },
  });
  if (!deal) {
    throw new Error("Affaire simulée introuvable.");
  }
  const mapped = dealToStockImport(deal);
  return {
    core: {
      name: mapped.name,
      beneficiary: mapped.beneficiary,
      region: mapped.region,
      descriptionActivity: mapped.descriptionActivity,
      descriptionEquipment: mapped.descriptionEquipment,
      productType: mapped.productType,
      credibilityNote: mapped.credibilityNote,
      riskLevel: mapped.riskLevel,
      favourite: mapped.favourite,
      targetAmountCents: mapped.targetAmountCents,
      durationMonths: mapped.durationMonths,
      targetIrr: mapped.targetIrr,
      spvCostCents: mapped.spvCostCents,
      spvFeesCents: mapped.spvFeesCents,
      financedAmountCents: mapped.financedAmountCents,
      contributionRatioPct: mapped.contributionRatioPct,
      contributionCents: mapped.contributionCents,
      clientContributionCents: mapped.clientContributionCents,
      clubRaiseCents: mapped.clubRaiseCents,
      clubRaisePct: mapped.clubRaisePct,
      equipmentAmountCents: mapped.equipmentAmountCents,
      loyerClientCents: mapped.loyerClientCents,
      loyerBanqueCents: mapped.loyerBanqueCents,
      vrCents: mapped.vrCents,
      clubMarginPct: mapped.clubMarginPct,
      appearAtStep: mapped.appearAtStep,
    },
    eventScript: mapped.eventScript,
  };
}

export async function duplicateToStockAction(
  sourceKind: "ready" | "deal",
  sourceId: string,
  formData: FormData
): Promise<void> {
  await requireAnimatorSessionId();
  const context = formContext(formData);

  const { core, eventScript } =
    sourceKind === "ready"
      ? await loadReadyDuplicate(sourceId)
      : await loadDealDuplicate(sourceId);

  // Champ Json Prisma (leçon G1) : la clé est omise sans script,
  // les null imbriqués passent au runtime derrière le cast.
  const created = await prisma.readyDeal.create({
    data: {
      ...core,
      name: `${core.name} (copie)`,
      zohoDealId: null,
      status: "NEW",
      ...(eventScript !== null
        ? { eventScript: eventScript as unknown as Prisma.InputJsonValue }
        : {}),
    },
    select: { id: true },
  });

  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
  // La duplication enchaîne sur l'édition de la copie (NOUVELLE,
  // édition obligatoire avant simulation, garde R1).
  const params = new URLSearchParams(context);
  params.set("edit", `ready:${created.id}`);
  redirect(`/animation/affaires?${params.toString()}`);
}

// Retrait d'une affaire du stock global (retour Olivier 06/12) :
// les vieilles affaires concrétisées ou refusées doivent pouvoir
// sortir du mode actif. Garde : une affaire encore simulée quelque
// part ne se retire pas en silence — la pop-up de confirmation
// nomme les clubs concernés, et l'action serveur ne fait confiance
// à personne sans le drapeau « forcer ».
// Retrait forcé (retour Olivier 21/12) : une affaire du stock peut
// rester bloquée par des simulations vivant dans un AUTRE club
// (ex. vieilles copies de recette du club démo) — le panneau
// « simulées » du club courant n'en montrait rien, le retrait était
// impossible sans explication. Avec forcer=on, les copies sont
// supprimées CLUB PAR CLUB, sous le verrou de chaque session
// concernée, avec leurs positions, écritures de trésorerie,
// échéanciers et événements (même cascade que deleteDealAction) ;
// chaque session est bumpée pour avertir ses écrans. Sans forcer :
// stock global, pas de verrou ni de bump, invisible côté joueurs
// (D-G2).
export async function deleteReadyDealAction(
  readyDealId: string,
  formData: FormData
): Promise<void> {
  await requireAnimatorSessionId();
  const context = formContext(formData);
  const forcer = formData.get("forcer") === "on";

  const copies = await prisma.deal.findMany({
    where: { readyDealId },
    select: { id: true, sessionId: true },
  });
  if (copies.length > 0 && !forcer) {
    throw new Error(
      "Cette affaire du stock est encore simulée : supprimez d'abord ses simulations."
    );
  }

  if (forcer && copies.length > 0) {
    const sessionIds = [...new Set(copies.map((copy) => copy.sessionId))];
    for (const sessionId of sessionIds) {
      const ids = copies
        .filter((copy) => copy.sessionId === sessionId)
        .map((copy) => copy.id);
      await withSessionLock(sessionId, async (tx) => {
        await tx.cashTransaction.deleteMany({
          where: { dealId: { in: ids } },
        });
        await tx.position.deleteMany({ where: { dealId: { in: ids } } });
        await tx.gameEvent.deleteMany({ where: { dealId: { in: ids } } });
        await tx.scheduleEntry.deleteMany({
          where: { dealId: { in: ids } },
        });
        await tx.deal.deleteMany({ where: { id: { in: ids } } });
      });
      await bumpRevision(sessionId);
    }
  }

  // C1/C7 : les affectations club ↔ affaire (ClubAffaire) référencent
  // la ReadyDeal par VRAIE clé étrangère — sans ce nettoyage,
  // PostgreSQL refuse la suppression (contrainte
  // ClubAffaire_affaireId_fkey, bug 21/12) : l'affaire quitte le
  // stock, ses affectations n'ont plus de sens et partent avec elle.
  await prisma.clubAffaire.deleteMany({ where: { affaireId: readyDealId } });

  await prisma.readyDeal.deleteMany({ where: { id: readyDealId } });

  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
  redirect(affairesHref(context));
}
