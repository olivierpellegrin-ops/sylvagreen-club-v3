import type { Deal, GameEvent, Position, Prisma, ScheduleEntry } from "@prisma/client";

import { prisma, withSessionLock } from "@/lib/db";
import { positionFlows } from "@/lib/engine/flows";
import {
  summarizeFlows,
  type ProjectionSummary,
} from "@/lib/engine/projection";
import type { EngineFlow } from "@/lib/engine/types";
import {
  toEngineDeal,
  toEngineEntry,
  toEngineEvent,
} from "@/lib/simulation";

// Tolérance d'arrondi sur la souscription : le cumul des positions
// existantes dérive de quelques centimes (arrondis d'échéancier par
// tranche), ce qui pouvait griser/refuser la DERNIÈRE tranche d'une
// affaire à 90 %+ alors qu'il reste « 10 % » à prendre (correctif
// 03/12, bug fin de souscription).
export const SUBSCRIPTION_EPSILON_CENTS = 100;

// Complétude d'une affaire PAR REMPLISSAGE (correctif 03/12, retour
// d'Olivier) : elle se juge sur le CUMUL des souscriptions, à
// l'epsilon d'arrondi près — PAS sur le seul statut. Les projections
// du moteur arrondissent chaque souscription en centimes : une
// affaire remplie peut totaliser quelques centimes SOUS la cible et
// rester au statut OPEN alors qu'elle s'affiche à 100 % et qu'aucune
// tranche ne passe plus. Cumul + epsilon >= cible = complète :
// grisée au catalogue, plus souscriptible, ajustable par les
// porteurs de positions (la baisse rouvre l'affaire).
export const estComplete = (
  souscritTotalCents: number,
  targetAmountCents: number
) => souscritTotalCents + SUBSCRIPTION_EPSILON_CENTS >= targetAmountCents;

// Passation d'ordre (brique S6, spec §3.3 et §4.1) : prise et retrait
// de position, panier de l'étape, barrière niveau 1 (statut de saisie
// du joueur). Toute valeur affichée au joueur est calculée par le
// même moteur que le journal de trésorerie (positionFlows, événements
// révélés) : cohérence des chiffres par construction (spec §6.4).

// Projection d'une prise de position sur une affaire à un jalon :
// flux du joueur et récapitulatif, sur l'échéancier transformé par
// les événements RÉVÉLÉS (les aléas non révélés ne changent pas la
// projection affichée : maîtrise du suspense).
export function dealProjection(
  deal: Pick<
    Deal,
    "id" | "targetAmountCents" | "partPerSubscriberCents" | "appearAtStep"
  >,
  entries: readonly ScheduleEntry[],
  events: readonly GameEvent[],
  stepDurationMonths: number,
  takenAtStep: number,
  // Règle S10a : quote-part du joueur (souscription correspondant au
  // pourcentage choisi). Omise = part fixe historique de l'affaire.
  shareCents?: number
): { flows: EngineFlow[]; summary: ProjectionSummary } {
  const engineEntries = entries.map(toEngineEntry);
  const engineEvents = events
    .filter((event) => event.isRevealed)
    .map(toEngineEvent);
  const flows = positionFlows(
    toEngineDeal(deal),
    engineEntries,
    engineEvents,
    stepDurationMonths,
    takenAtStep,
    shareCents
  );
  return { flows, summary: summarizeFlows(flows) };
}

// Jalon ouvert d'une session : premier jalon OPEN trié (un jalon en
// calcul COMPUTING est figé : plus aucune saisie n'est possible).
export function openStepOf(
  sessionSteps: ReadonlyArray<{ step: number; status: string }>
): number | null {
  const open = sessionSteps
    .filter((step) => step.status === "OPEN")
    .sort((a, b) => a.step - b.step);
  return open.length > 0 ? open[0].step : null;
}

// Statut du jalon courant de la session (null = partie terminée).
export function stepStatusOf(
  sessionSteps: ReadonlyArray<{ step: number; status: string }>,
  currentStep: number | null
): string | null {
  if (currentStep === null) return null;
  return (
    sessionSteps.find((step) => step.step === currentStep)?.status ?? null
  );
}

// Trésorerie provisoire du joueur : la trésorerie en base reflète le
// dernier calcul de l'animateur ; les souscriptions DUES mais pas
// encore débitées par le journal (acomptes à venir, positions de
// l'étape courante, complément posé sur une affaire d'une étape
// précédente — passe S10l) ne sont pas encore dans le journal. On
// soustrait donc, pour TOUTES ses positions, la part encore ouverte :
// investedCents − déjà débité (journal, kind SUBSCRIPTION, montants
// signés négatifs). C'est l'enveloppe encore engageable, sans trou :
// un joueur ne peut pas engager deux fois le même argent en
// attendant la validation du jalon.
export async function provisionalAvailableCents(
  membershipId: string,
  cashCents: number,
  // Client à utiliser : par défaut le client global (lectures
  // d'affichage) ; sous un verrou de session, takePosition passe son
  // client de transaction pour lire le même instantané que la
  // souscription qu'il valide.
  db: Prisma.TransactionClient = prisma
): Promise<number> {
  const taken = await db.position.findMany({
    where: { membershipId },
    select: { dealId: true, investedCents: true },
  });
  if (taken.length === 0) {
    return cashCents;
  }
  const debited = await db.cashTransaction.groupBy({
    by: ["dealId"],
    where: {
      membershipId,
      kind: "SUBSCRIPTION",
      dealId: { in: taken.map((position) => position.dealId) },
    },
    _sum: { amountCents: true },
  });
  const debitedMap = new Map(
    // Journal signé : les souscriptions sont négatives, la part
    // réellement versée est la valeur opposée.
    debited.map((row) => [row.dealId, -(row._sum.amountCents ?? 0)])
  );
  return (
    cashCents -
    taken.reduce(
      (total, position) =>
        total +
        Math.max(
          0,
          position.investedCents - (debitedMap.get(position.dealId) ?? 0)
        ),
      0
    )
  );
}

// Souscription déjà débitée par le journal pour une position (part
// verse lors des validations d'étapes passées, passe S10l). Les
// montants SUBSCRIPTION du journal sont signés négatifs : on
// retourne la valeur positive effectivement versée.
export async function debitedSubscriptionCents(
  membershipId: string,
  dealId: string,
  // Même paramètre client que provisionalAvailableCents : appelée
  // hors verrou par l'écran d'ordre, sous le verrou par takePosition.
  db: Prisma.TransactionClient = prisma
): Promise<number> {
  const aggregate = await db.cashTransaction.aggregate({
    where: { membershipId, dealId, kind: "SUBSCRIPTION" },
    _sum: { amountCents: true },
  });
  return -(aggregate._sum.amountCents ?? 0);
}

// Début de la fenêtre du jalon courant (passe S10n) : horodatage de
// la validation du jalon précédent (SessionStep.validatedAt), ou
// création de la session pour le jalon de départ. Il date les
// COMPLÉMENTS posés sur des positions d'un jalon antérieur : une
// position ancienne dont la mise à jour (Position.updatedAt) est
// postérieure à ce repère a été complétée pendant le jalon courant.
export function stepStartedAtOf(
  session: {
    createdAt: Date;
    sessionSteps: ReadonlyArray<{ step: number; validatedAt: Date | null }>;
  },
  currentStep: number
): Date {
  if (currentStep <= 0) {
    return session.createdAt;
  }
  const previous = session.sessionSteps.find(
    (step) => step.step === currentStep - 1
  );
  return previous?.validatedAt ?? session.createdAt;
}

// Compteur du panier du jalon courant (passe S10n, retour d'Olivier :
// « si tu as mis 10 % dans une complétion d'une affaire, tu as
// rajouté 10 % dans un panier ») : les positions prises au jalon
// courant PLUS les positions d'un jalon antérieur COMPLÉTÉES
// pendant ce jalon. Sans le complément, un joueur qui ne fait que
// compléter une affaire validait zéro position, ce qui n'est pas
// juste : le bouton « Valider mes positions » doit compter son
// complément. Un complément est détecté par l'horodatage de mise à
// jour de la position depuis le début de la fenêtre du jalon
// (updatedAt, sans migration).
export async function panierCountOf(
  membershipId: string,
  currentStep: number,
  since: Date
): Promise<number> {
  const [nouvelles, complements] = await Promise.all([
    prisma.position.count({
      where: { membershipId, takenAtStep: currentStep },
    }),
    prisma.position.count({
      where: {
        membershipId,
        takenAtStep: { lt: currentStep },
        updatedAt: { gte: since },
      },
    }),
  ]);
  return nouvelles + complements;
}

// Positions d'un jalon antérieur complétées pendant le jalon courant
// (lignes « complément » du panier du catalogue), avec leur affaire
// incluse (nom et type pour l'affichage).
export async function panierComplementsOf(
  membershipId: string,
  currentStep: number,
  since: Date
): Promise<(Position & { deal: Deal })[]> {
  return prisma.position.findMany({
    where: {
      membershipId,
      takenAtStep: { lt: currentStep },
      updatedAt: { gte: since },
    },
    include: { deal: true },
    orderBy: { updatedAt: "asc" },
  });
}

// Sémantique du jeton de saisie (règle de jeu fixée avec Olivier,
// 30/11) : « Valider mes positions » remet le jeton à l'animateur
// (« je suis prêt, tu peux attendre les autres ») — la saisie du
// joueur est VERROUILLÉE. Tant que le statut est CONFIRMED (ou PASSED
// après un « Je passe »), aucune prise ni aucun retrait de position
// n'est possible : le joueur doit d'abord reprendre son jeton via
// « Éditer mes positions » (ou « Reprendre mes positions »), ce qui le
// remet en saisie (PENDING) ; il devra re-valider pour rendre à
// nouveau le jeton. La barrière du club n'attend donc que des joueurs
// qui se sont déclarés prêts sur leur dernier panier.

// Reprend le jeton de saisie du joueur sur un jalon : repasse le
// statut en PENDING (l'horodatage de la dernière confirmation est
// conservé comme historique — la reconfirmation le remplacera).
async function unlockPlayerStep(
  // Client de transaction : appelée sous le verrou de session par
  // unlockCurrentStep, le statut du jeton change au même instantané
  // que la relecture du jalon ouvert.
  tx: Prisma.TransactionClient,
  membershipId: string,
  step: number
): Promise<void> {
  await tx.playerStep.upsert({
    where: { membershipId_step: { membershipId, step } },
    create: { membershipId, step, status: "PENDING" },
    update: { status: "PENDING" },
  });
}

// Statut de saisie du joueur sur le jalon courant : PENDING/null =
// saisie ouverte ; CONFIRMED/PASSED = jeton remis à l'animateur,
// saisie verrouillée.
export type SaisieStatus = "PENDING" | "CONFIRMED" | "PASSED" | null;

export function saisieOuverte(status: SaisieStatus): boolean {
  return status === null || status === "PENDING";
}

// Confirme les positions du joueur sur le jalon courant (bouton
// « Valider mes positions » de la barrière niveau 1) : remet le jeton
// à l'animateur. Les positions du panier reçoivent l'horodatage de
// reconfirmation quand le joueur confirme après avoir repris son
// jeton (il avait déjà validé une fois sur ce jalon).
export async function confirmPlayerStep(
  membershipId: string
): Promise<boolean> {
  // Synchronisation multi-joueurs (03/12) : le sessionId est immuable,
  // sa lecture reste hors verrou ; la confirmation relit le jalon ouvert SOUS le verrou — une confirmation qui arrive pendant la validation de l'animateur attend sa fin, voit l'étape close et s'annule proprement (jamais de jeton posé sur un jalon en cours de calcul).
  const anchor = await prisma.membership.findUnique({
    where: { id: membershipId },
    select: { sessionId: true },
  });
  if (!anchor) return false;
  return withSessionLock(anchor.sessionId, async (tx) => {
    const membership = await tx.membership.findUnique({
      where: { id: membershipId },
      include: { session: { include: { sessionSteps: true } } },
    });
    if (!membership) return false;

    const currentStep = openStepOf(membership.session.sessionSteps);
    if (currentStep === null) return false;

    const existing = await tx.playerStep.findUnique({
      where: { membershipId_step: { membershipId, step: currentStep } },
    });
    const now = new Date();
    await tx.playerStep.upsert({
      where: { membershipId_step: { membershipId, step: currentStep } },
      create: { membershipId, step: currentStep, status: "CONFIRMED", confirmedAt: now },
      update: { status: "CONFIRMED", confirmedAt: now },
    });
    if (existing !== null && existing.confirmedAt !== null) {
      await tx.position.updateMany({
        where: { membershipId, takenAtStep: currentStep },
        data: { reconfirmedAt: now },
      });
    }
    return true;

  });
}

// Déclare « Je passe cette étape » (action secondaire du bouton
// unique, spec §3.3) : le joueur n'investit pas au jalon courant, la
// barrière du club l'attend comme une confirmation (jeton remis).
export async function passPlayerStep(membershipId: string): Promise<boolean> {
  // Synchronisation multi-joueurs (03/12) : le sessionId est immuable,
  // sa lecture reste hors verrou ; « Je passe » sous le verrou — le statut est posé sur le jalon réellement ouvert au moment du clic.
  const anchor = await prisma.membership.findUnique({
    where: { id: membershipId },
    select: { sessionId: true },
  });
  if (!anchor) return false;
  return withSessionLock(anchor.sessionId, async (tx) => {
    const membership = await tx.membership.findUnique({
      where: { id: membershipId },
      include: { session: { include: { sessionSteps: true } } },
    });
    if (!membership) return false;

    const currentStep = openStepOf(membership.session.sessionSteps);
    if (currentStep === null) return false;

    // Passe S10s (Olivier 02/12) : « Je passe » est une action légitime
    // et VALIDÉE dans la pause — l'heure du clic est conservée
    // (confirmedAt) pour que l'écran projeté garde le joueur à sa
    // place réelle dans l'ordre de validation, avec son timing
    // (« je passe à 14:32 »), au lieu de le reléguer en fin de rang.
    await tx.playerStep.upsert({
      where: { membershipId_step: { membershipId, step: currentStep } },
      create: {
        membershipId,
        step: currentStep,
        status: "PASSED",
        confirmedAt: new Date(),
      },
      update: { status: "PASSED", confirmedAt: new Date() },
    });
    return true;

  });
}

// Reprend le jeton de saisie sur le jalon courant : bouton
// « Éditer mes positions » (une fois confirmé) ou « Reprendre mes
// positions » (après un « Je passe »). Le joueur redevient « en
// saisie » : la barrière l'attend de nouveau jusqu'à sa prochaine
// validation.
export async function unlockCurrentStep(membershipId: string): Promise<boolean> {
  // Synchronisation multi-joueurs (03/12) : le sessionId est immuable,
  // sa lecture reste hors verrou ; le jeton est repris sur le jalon réellement ouvert au moment du clic.
  const anchor = await prisma.membership.findUnique({
    where: { id: membershipId },
    select: { sessionId: true },
  });
  if (!anchor) return false;
  return withSessionLock(anchor.sessionId, async (tx) => {
    const membership = await tx.membership.findUnique({
      where: { id: membershipId },
      include: { session: { include: { sessionSteps: true } } },
    });
    if (!membership) return false;

    const currentStep = openStepOf(membership.session.sessionSteps);
    if (currentStep === null) return false;

    await unlockPlayerStep(tx, membershipId, currentStep);
    return true;

  });
}

export type TakePositionErrorCode =
  | "etape-fermee"
  | "jeton"
  | "affaire-inconnue"
  | "programmee"
  | "pas-apparue"
  | "croit-seulement"
  | "part-invalide"
  | "prise-ailleurs"
  | "deja-prise"
  | "cloturee"
  | "acomptes-echus"
  | "tresorerie"
  | "souscription-acquise";

export type TakePositionResult =
  | { ok: true }
  | {
      ok: false;
      reason: string;
      // Code de refus transporté jusqu'à la fiche affaire (?refus=…) :
      // au lieu de l'ancienne redirection muette, le joueur voit le
      // bandeau explicite (« Trop tard… », trésorerie, jeton…).
      code: TakePositionErrorCode;
      // Uniquement pour le code « prise-ailleurs » : pourcentage
      // encore à souscrire sur l'affaire au moment du refus, sinon
      // null.
      remainingPct: number | null;
    };

function takeFail(
  code: TakePositionErrorCode,
  reason: string,
  remainingPct: number | null = null
): TakePositionResult {
  return { ok: false, reason, code, remainingPct };
}

// Prise de position (écran FO-3) : une seule part par joueur et par
// affaire, ticket déterminé par l'affaire (spec §3.3). L'engagement
// enregistré est la souscription calculée par le moteur pour la part
// choisie (S10a) sur le calendrier réel de la position : prise neuve
// au jalon courant (acomptes échus rebookés au mois d'entrée, moteur
// S10l), édition de la part au jalon courant, ou COMPLÉMENT d'une
// position d'un jalon antérieur pour finir une affaire encore ouverte
// — le joueur ne paie alors que ce qu'il n'a pas déjà versé.
export async function takePosition(
  membershipId: string,
  dealId: string,
  // Règle S10a (01/12, Olivier) : part de l'affaire choisie par le
  // joueur, en pourcentage par tranches de 10 (10 → 100 %).
  percentage: number
): Promise<TakePositionResult> {
  // Synchronisation multi-joueurs (03/12) : le sessionId est immuable,
  // sa lecture reste hors verrou ; tout l'état décisionnel est ensuite relu sous le
  // verrou — cumul des souscriptions, statut de l'affaire, jalon ouvert,
  // trésorerie. Un joueur passe facilement plusieurs minutes sur la
  // fiche puis sur le choix de son pourcentage : si un autre joueur
  // prend la place entre-temps, c'est ICI, au clic sur « Confirmer »,
  // que le refus tombe, avec son code pour le bandeau « Trop tard… »
  // de la fiche réaffichée en état frais.
  const anchor = await prisma.membership.findUnique({
    where: { id: membershipId },
    select: { sessionId: true },
  });
  if (!anchor) {
    return takeFail("affaire-inconnue", "Adhésion introuvable.");
  }
  return withSessionLock(anchor.sessionId, async (tx) => {
    const membership = await tx.membership.findUnique({
      where: { id: membershipId },
      include: { session: { include: { sessionSteps: true } } },
    });
    if (!membership) {
      return takeFail("affaire-inconnue", "Adhésion introuvable.");
    }

    const currentStep = openStepOf(membership.session.sessionSteps);
    if (currentStep === null) {
      return takeFail("etape-fermee", "Aucune étape ouverte : la saisie est fermée.");
    }

    // Jeton de saisie : positions validées ou étape passée = saisie
    // verrouillée, le joueur doit reprendre son jeton via
    // « Éditer mes positions » avant de saisir un nouvel ordre.
    const playerStep = await tx.playerStep.findUnique({
      where: { membershipId_step: { membershipId, step: currentStep } },
    });
    if (playerStep !== null && !saisieOuverte(playerStep.status)) {
      return takeFail("jeton", "Vos positions sont validées pour cette étape : utilisez « Éditer mes positions » avant de saisir un nouvel ordre.");
    }

    const deal = await tx.deal.findUnique({
      where: { id: dealId },
      include: { scheduleEntries: true, events: true, positions: true },
    });
    if (!deal || deal.sessionId !== membership.sessionId) {
      return takeFail("affaire-inconnue", "Affaire inconnue dans cette session.");
    }
    if (deal.status === "PROGRAMMED") {
      return takeFail("programmee", "Cette affaire apparaît au catalogue à une étape ultérieure.");
    }
    // Passe S10l (Olivier 01/12) : tant que l'animateur n'a pas clos
    // l'affaire (clôture forcée back-office) et qu'elle n'est pas
    // complète, un joueur peut REVENIR À TOUTE ÉTAPE finir une affaire
    // déjà entamée, ou en prendre une nouvelle part.
    // - position de l'étape COURANTE : modifiable à la hausse ou à la
    //   baisse (S10g), même si l'affaire est close à 100 % : la baisse
    //   la rouvre (l'étape n'est pas validée, rien n'est figé) ;
    // - position d'une étape PRÉCÉDENTE : engagée, seul un
    //   COMPLÉMENT (augmentation) est possible pour finir l'affaire ;
    // - affaire clôturée de force par l'animateur : plus aucune
    //   souscription, les positions existantes gardent leurs droits.
    const ownPosition =
      deal.positions.find((position) => position.membershipId === membershipId) ??
      null;
    const editing = ownPosition !== null && ownPosition.takenAtStep === currentStep;
    const finishing = ownPosition !== null && ownPosition.takenAtStep < currentStep;
    if (editing) {
      if (deal.status !== "OPEN" && deal.status !== "CLOSED") {
        return takeFail("cloturee", "Cette position n'est plus modifiable.");
      }
      // Affaire CLÔTURÉE DE FORCE par l'animateur (fermée sous 100 %) :
      // plus aucune modification, les positions gardent leurs droits.
      // Close à 100 % par remplissage : l'édition reste possible
      // (l'étape n'est pas validée, une baisse rouvre l'affaire).
      const souscritAvant = deal.positions.reduce(
        (sum, position) => sum + position.investedCents,
        0
      );
      if (
        deal.status === "CLOSED" &&
        !estComplete(souscritAvant, deal.targetAmountCents)
      ) {
        return takeFail("cloturee", "Cette affaire a été clôturée par l'animateur : votre position garde ses droits, elle n'est plus modifiable.");
      }
    } else if (finishing) {
      // Correctif 03/12 (retour d'Olivier) : une affaire CLOSE PAR
      // REMPLISSAGE à 100 % reste AJUSTABLE par le joueur qui vient de
      // la compléter, tant que l'étape n'est pas validée — sinon il est
      // coincé des deux côtés (plus de croissance possible car close,
      // plus de baisse possible car « engagée »). La baisse rouvre
      // l'affaire ; la cohérence historique est garantie par la
      // réécriture du journal depuis l'origine à chaque validation.
      // Une clôture FORCÉE par l'animateur (sous 100 %) reste
      // verrouillée : les positions gardent leurs droits.
      const souscritAvant = deal.positions.reduce(
        (sum, position) => sum + position.investedCents,
        0
      );
      const fermeeParRemplissage =
        deal.status === "CLOSED" &&
        estComplete(souscritAvant, deal.targetAmountCents);
      if (deal.status !== "OPEN" && !fermeeParRemplissage) {
        return takeFail("cloturee", "Cette affaire est clôturée : les positions existantes gardent leurs droits, plus aucune souscription n'est possible.");
      }
    } else if (deal.status !== "OPEN") {
      return takeFail("cloturee", "Cette affaire n'est plus souscriptible.");
    }
    // Règle 03/12 (Olivier, retour « ajuster à 0 % ») : une affaire
    // close PAR REMPLISSAGE reste ajustable par le joueur qui détient
    // une position engagée, mais SEULE la part non encore validée au
    // journal (le complément posé à l'étape courante) est ajustable,
    // jusqu'à 0 % inclus. La souscription déjà validée est ACQUISE
    // (contrat signé, acomptes versés) : elle ne peut jamais être
    // réduite — un ajustement à 0 % fait retomber la position
    // exactement sur cette part acquise.
    const fermeeParRemplissageIci = estComplete(
      deal.positions.reduce(
        (sum, position) => sum + position.investedCents,
        0
      ),
      deal.targetAmountCents
    );
    const ajustement = finishing && fermeeParRemplissageIci;
    if (deal.appearAtStep > currentStep) {
      return takeFail("pas-apparue", "Cette affaire n'est pas encore apparue au catalogue.");
    }
    // La règle « ne peut que croître » s'applique sur une affaire
    // OUVERTE NON ENCORE COMPLÉTÉE : sur une affaire close par
    // remplissage (statut CLOSED ou complétée mais pas encore
    // re-statuée), le joueur peut au contraire redescendre
    // (correctifs 03/12 puis 04/12 : une affaire ouverte déjà
    // complète se règle en AJUSTEMENT, sans contrainte croît-seulement).
    if (finishing && deal.status === "OPEN" && !ajustement) {
      const ownPct =
        deal.targetAmountCents > 0
          ? Math.round((ownPosition!.investedCents / deal.targetAmountCents) * 100)
          : 0;
      if (percentage <= ownPct) {
        return takeFail("croit-seulement", "Position engagée à une étape précédente : elle ne peut que croître — augmentez votre part pour finir l'affaire.");
      }
    }
    // Cumul des souscriptions (S10a) : l'affaire se ferme quand le
    // montant cible est atteint à 100 %. En édition, la part du joueur
    // elle-même est retirée du cumul : il peut monter ou descendre
    // tant que la place des AUTRES joueurs n'est pas empiétée.
    // 0 % n'est valide qu'en AJUSTEMENT d'une affaire close par
    // remplissage : il libère tout le complément non validé et fait
    // retomber la position sur sa souscription déjà validée.
    const validPercentage =
      Number.isInteger(percentage) &&
      percentage % 10 === 0 &&
      ((percentage >= 10 && percentage <= 100) ||
        (percentage === 0 && ajustement));
    if (!validPercentage) {
      return takeFail("part-invalide", "Part invalide : choisissez un pourcentage de l'affaire par tranches de 10 %.");
    }
    const souscritCents = deal.positions.reduce(
      (sum, position) => sum + position.investedCents,
      0
    );
    const othersCents = souscritCents - (ownPosition?.investedCents ?? 0);
    // Souscription déjà validée au journal pour cette position : la
    // part ACQUISE, intouchable. C'est aussi le plancher d'un
    // ajustement à 0 % — la position retombe exactement sur ce qui a
    // été signé et versé aux validations précédentes.
    const debited = ownPosition
      ? await debitedSubscriptionCents(membershipId, deal.id, tx)
      : 0;
    // Correctif 04/12 (retour Olivier) : en AJUSTEMENT, le pourcentage
    // soumis est la part du COMPLÉMENT non validé à conserver, PAS la
    // part totale de l'affaire. La souscription visée est donc la
    // souscription ACQUISE (débitée au journal, intouchable) PLUS ce
    // complément. L'ancien calcul prenait le pourcentage pour la part
    // totale : au re-clic sur la tranche de 10 % fraîchement libérée
    // (après un passage à 0 %), le moteur croyait à une baisse sous
    // la souscription acquise et refusait à tort « souscription-acquise ».
    const trancheCents = Math.round(
      (deal.targetAmountCents * percentage) / 100
    );
    const shareCents = ajustement ? debited + trancheCents : trancheCents;
    const remainingCents = deal.targetAmountCents - othersCents;
    if (shareCents > remainingCents + SUBSCRIPTION_EPSILON_CENTS) {
      const remainingPct = Math.max(
        0,
        Math.floor((remainingCents * 10) / deal.targetAmountCents) * 10
      );
          // TROP TARD (synchronisation multi-joueurs, 03/12) : la place vient
    // d'être prise par un autre joueur pendant que celui-ci étudiait
    // la fiche et choisissait son pourcentage. La confirmation est
    // refusée avec le code « prise-ailleurs », la fiche est réaffichée
    // en état frais avec le bandeau « Trop tard… » et le pourcentage
    // restant — jamais de sur-souscription silencieuse.
    return takeFail(
      "prise-ailleurs",
      `Affaire déjà souscrite : il ne reste que ${remainingPct} % à prendre.`,
      remainingPct
    );
    }

    // Projection sur le calendrier RÉEL de la position : une finition
    // d'affaire d'une étape précédente reste ancrée à son jalon de
    // prise d'origine (historique intact : acomptes versés, loyers
    // reçus) ; seule une prise neuve projette depuis le jalon courant
    // (avec rebooking des acomptes échus, moteur S10l).
    const projectionStep = finishing ? ownPosition!.takenAtStep : currentStep;
    const { summary } = dealProjection(
      deal,
      deal.scheduleEntries,
      deal.events,
      membership.session.stepDurationMonths,
      projectionStep,
      shareCents
    );
    if (summary.subscriptionCents <= 0) {
      return takeFail("acomptes-echus", "Les acomptes de cette affaire sont déjà engagés : elle n'est plus souscriptible.");
    }
    // Garde « souscription acquise » (règle 03/12) : impossible de
    // descendre sous ce qui a déjà été validé au journal — un acompte
    // versé à une étape précédente est un contrat signé, il ne se
    // dissout pas.
    if (
      ownPosition !== null &&
      summary.subscriptionCents < debited - SUBSCRIPTION_EPSILON_CENTS
    ) {
      return takeFail(
        "souscription-acquise",
        "Votre souscription déjà validée sur cette affaire est acquise : vous ne pouvez pas la réduire, seul votre complément non validé est ajustable."
      );
    }

    // Trésorerie provisoire : le joueur ne paie que ce qu'il n'a pas
    // déjà débité. En édition comme en finition d'affaire, la part
    // encore OUVERTE de sa position actuelle (engagée mais non
    // débitée) est rendue avant de vérifier l'enveloppe : le complément
    // seul s'ajoute (BGI à 80 % : le joueur qui complète ne paie que
    // les 20 % manquants, pas un second abonnement complet).
    const returnedCents = ownPosition
      ? Math.max(0, ownPosition.investedCents - debited)
      : 0;
    const available =
      (await provisionalAvailableCents(membershipId, membership.cashCents, tx)) +
      returnedCents;
    if (available < summary.subscriptionCents - debited) {
      return takeFail("tresorerie", "Trésorerie insuffisante pour cette position.");
    }

    if (ownPosition !== null) {
      // Le jalon de prise d'origine est conservé : l'historique de la
      // position (acomptes déjà versés, encaissements déjà reçus) reste
      // exact — seul le montant engagé change.
      await tx.position.update({
        where: { id: ownPosition.id },
        data: { investedCents: summary.subscriptionCents },
      });
    } else {
      try {
        await tx.position.create({
          data: {
            dealId: deal.id,
            membershipId,
            investedCents: summary.subscriptionCents,
            takenAtStep: currentStep,
            confirmedAt: new Date(),
          },
        });
      } catch {
        // Violation de l'unicité (deux ordres simultanés sur la même
        // affaire) : la position existe déjà.
        return takeFail("deja-prise", "Vous avez déjà pris position sur cette affaire.");
      }
    }

    // Cumul des souscriptions (S10a) : l'affaire se ferme quand le
    // montant cible est atteint à 100 % — acompte complet, affaire
    // close, grisée au catalogue. En édition, un pourcentage baissé
    // peut rouvrir une affaire que le joueur avait lui-même complétée.
    const newTotalCents = othersCents + summary.subscriptionCents;
    if (estComplete(newTotalCents, deal.targetAmountCents)) {
      await tx.deal.update({
        where: { id: deal.id },
        data: { status: "CLOSED" },
      });
    } else {
      // Sous le montant cible : l'affaire est (re)ouverte — idempotent
      // quand elle était déjà OPEN, nécessaire si le joueur venait de
      // baisser un pourcentage qui avait complété l'affaire.
      await tx.deal.update({
        where: { id: deal.id },
        data: { status: "OPEN" },
      });
    }

    return { ok: true };

  });
}

// Retrait d'une position du panier : uniquement au jalon où elle a
// été prise, tant que l'étape est ouverte. Au-delà, la position est
// engagée dans le calcul du club (gel à la validation animateur).
export async function removePosition(
  membershipId: string,
  dealId: string
): Promise<boolean> {
  // Synchronisation multi-joueurs (03/12) : le sessionId est immuable,
  // sa lecture reste hors verrou ; le retrait et la réouverture éventuelle de l'affaire (place remise en jeu) forment une seule décision atomique, relue sous verrou.
  const anchor = await prisma.membership.findUnique({
    where: { id: membershipId },
    select: { sessionId: true },
  });
  if (!anchor) return false;
  return withSessionLock(anchor.sessionId, async (tx) => {
    const membership = await tx.membership.findUnique({
      where: { id: membershipId },
      include: { session: { include: { sessionSteps: true } } },
    });
    if (!membership) return false;

    const currentStep = openStepOf(membership.session.sessionSteps);
    if (currentStep === null) return false;

    // Jeton de saisie : le retrait n'est possible qu'en saisie ouverte.
    // Positions validées ou étape passée = jeton rendu à l'animateur,
    // le joueur doit le reprendre via « Éditer mes positions ».
    const playerStep = await tx.playerStep.findUnique({
      where: { membershipId_step: { membershipId, step: currentStep } },
    });
    if (playerStep !== null && !saisieOuverte(playerStep.status)) {
      return false;
    }

    const position = await tx.position.findUnique({
      where: { dealId_membershipId: { dealId, membershipId } },
      include: { deal: { include: { positions: true } } },
    });
    if (!position) return false;
    if (position.takenAtStep !== currentStep) return false;

    // Affaire clôturée DE FORCE par l'animateur (fermée sous 100 %) :
    // aucune part ne peut en sortir, les positions gardent leurs
    // droits (passe S10l). Une close à 100 % par remplissage reste
    // retirable : le retrait rouvre l'affaire (règle du jeu).
    const souscritAvant = position.deal.positions.reduce(
      (sum, position) => sum + position.investedCents,
      0
    );
    if (
      position.deal.status === "CLOSED" &&
      !estComplete(souscritAvant, position.deal.targetAmountCents)
    ) {
      return false;
    }

    await tx.position.delete({ where: { id: position.id } });

    // Si l'affaire avait été fermée par le remplissage complet, la part
    // libérée la rend à nouveau souscriptible (S10a : le cumul en euros
    // repasse sous le montant cible).
    const souscritCents = position.deal.positions.reduce(
      (sum, position) => sum + position.investedCents,
      0
    ) - position.investedCents;
    if (
      position.deal.status === "CLOSED" &&
      !estComplete(souscritCents, position.deal.targetAmountCents)
    ) {
      await tx.deal.update({
        where: { id: position.deal.id },
        data: { status: "OPEN" },
      });
    }

    return true;

  });
}
