import type { Deal, GameEvent, ScheduleEntry } from "@prisma/client";

import { prisma, withSessionLock } from "@/lib/db";
import { positionFlows, positionGainsCents } from "@/lib/engine/flows";
import type {
  EngineDeal,
  EngineEntry,
  EngineEvent,
  EngineFlow,
  EnginePhase,
} from "@/lib/engine/types";

// Orchestration du moteur sur la base (brique S5, spec §4.2 couche 3) :
// résolution par pas à la validation de l'étape par l'animateur
// (barrière niveau 2), puis résolution automatique jusqu'à l'horizon
// des 10 ans au dernier jalon (spec §3.2).
//
// Principe de rejeu (spec §4.2 : « l'état du jeu est recalculé depuis
// l'état précédent + les événements : reproductible, auditable,
// rejouable ») : à chaque validation, le journal de trésorerie est
// réécrit depuis l'origine de la session avec l'ensemble actuel des
// positions et des événements révélés. Les sessions sont petites
// (10-15 joueurs, ~14 affaires), le recalcul complet est trivial.

// Horizon de résolution automatique : 10 ans (120 mois simulés).
export const HORIZON_MONTHS = 120;

// Enveloppe de départ créditée à l'entrée dans une session (200 000,00 €).
export const INITIAL_CASH_CENTS = 20_000_000;

// Convertisseurs base -> moteur, partagés avec la passation d'ordre
// (brique S6 : récapitulatif FO-3 et ruban FO-2 calculés par le même
// moteur que le journal de trésorerie, spec §6.4).

export function toEngineDeal(
  deal: Pick<Deal, "id" | "targetAmountCents" | "partPerSubscriberCents" | "appearAtStep">
): EngineDeal {
  return {
    id: deal.id,
    targetAmountCents: deal.targetAmountCents,
    partPerSubscriberCents: deal.partPerSubscriberCents,
    appearAtStep: deal.appearAtStep,
  };
}

export function toEngineEntry(entry: ScheduleEntry): EngineEntry {
  return {
    monthIndex: entry.monthIndex,
    phase: entry.phase as EnginePhase,
    amountCents: entry.amountCents,
    label: entry.label,
  };
}

export function toEngineEvent(event: GameEvent): EngineEvent {
  return {
    anchorMonth: event.anchorMonth,
    transformation: event.transformation as EngineEvent["transformation"],
    transformationParam: event.transformationParam,
    type: event.type as string,
  };
}

export interface ResolutionResult {
  // Jalon validé.
  step: number;
  // Nombre d'écritures du journal (journal complet réécrit).
  transactions: number;
  // True si la validation porte la résolution jusqu'à l'horizon 10 ans.
  horizonReached: boolean;
}

// Valide et calcule l'étape courante de la session (barrière niveau 2 :
// seul l'appelant animateur décide, cf. app/animation). Écrit le journal
// de trésorerie de tous les joueurs de la session et met à jour les
// trésoreries ; atomique, rejouable à l'identique.
export async function resolveCurrentStep(
  sessionId: string
): Promise<ResolutionResult> {
  // Synchronisation multi-joueurs (03/12) : la validation verrouille
  // la session AVANT de relire l'état — une position prise par un
  // joueur pendant le calcul glisserait dans un journal déjà figé.
  // Sous le verrou, le rejeu lit un état immuable ; les joueurs qui
  // confirment une prise pendant la validation attendent sa fin puis
  // voient l'étape close (leur action s'annule proprement).
  return withSessionLock(sessionId, async (tx) => {
    const session = await tx.clubSession.findUnique({
      where: { id: sessionId },
      include: {
        sessionSteps: true,
        memberships: true,
        deals: {
          include: { scheduleEntries: true, events: true, positions: true },
        },
      },
    });
    if (!session) {
      throw new Error("Session introuvable.");
    }

    const openSteps = session.sessionSteps
      .filter((step) => step.status === "OPEN")
      .sort((a, b) => a.step - b.step);
    if (openSteps.length === 0) {
      throw new Error("Toutes les étapes de la session sont déjà validées.");
    }
    const target = openSteps[0];
    const step = target.step;

    const duration = session.stepDurationMonths;
    const lastStep = Math.max(...session.sessionSteps.map((s) => s.step));
    const horizonReached = step >= lastStep;
    // Fenêtre de calcul : la fenêtre du jalon validé [n × D, (n+1) × D[,
    // ou l'horizon complet des 10 ans pour le dernier jalon (résolution
    // automatique finale, spec §3.2).
    const throughMonth = horizonReached ? HORIZON_MONTHS : (step + 1) * duration;

    // --- Calcul pur : journal recalculé depuis l'origine, avec l'état
    // actuel des positions et des événements révélés ---
    interface PendingTransaction {
      membershipId: string;
      dealId: string;
      monthIndex: number;
      kind: "SUBSCRIPTION" | "FLOW";
      amountCents: number;
      label: string;
    }

    const transactions: PendingTransaction[] = [];
    const lostDealIds = new Set<string>();

    for (const deal of session.deals) {
      const engineDeal = toEngineDeal(deal);
      const entries = deal.scheduleEntries.map(toEngineEntry);
      const revealedEvents = deal.events
        .filter((event) => event.isRevealed)
        .map(toEngineEvent);

      // Affaire soldée par un événement déficitaire révélé (défaut du
      // bénéficiaire ou sinistre entraînant la clôture) : les positions
      // seront marquées perdues à l'horizon.
      const defaulted = revealedEvents.some(
        (event) =>
          event.transformation === "CLOSE" &&
          (event.type === "DEFAUT" || event.type === "SINISTRE")
      );
      if (defaulted) {
        lostDealIds.add(deal.id);
      }

      for (const position of deal.positions) {
        const flows: EngineFlow[] = positionFlows(
          engineDeal,
          entries,
          revealedEvents,
          duration,
          position.takenAtStep,
          // Règle S10a : quote-part réelle du joueur (souscription
          // correspondant au pourcentage choisi à la prise d'ordre).
          position.investedCents
        );
        for (const flow of flows) {
          if (flow.month >= throughMonth) continue;
          transactions.push({
            membershipId: position.membershipId,
            dealId: deal.id,
            monthIndex: flow.month,
            kind: flow.direction < 0 ? "SUBSCRIPTION" : "FLOW",
            amountCents: flow.direction * flow.amountCents,
            label: `${deal.name} — ${flow.label}`,
          });
        }
      }
    }

    // --- Application atomique : journal réécrit, trésoreries et
    // jalon — tout se joue dans la transaction du verrou de session,
    // la lecture de l'état et l'écriture ne peuvent plus être
    // entrelacées avec une prise de position ---
    await tx.cashTransaction.deleteMany({
      where: { membership: { sessionId: session.id } },
    });
    if (transactions.length > 0) {
      await tx.cashTransaction.createMany({ data: transactions });
    }
    for (const membership of session.memberships) {
      const net = transactions
        .filter((transaction) => transaction.membershipId === membership.id)
        .reduce((total, transaction) => total + transaction.amountCents, 0);
      await tx.membership.update({
        where: { id: membership.id },
        data: { cashCents: INITIAL_CASH_CENTS + net },
      });
    }
    await tx.sessionStep.update({
      where: { id: target.id },
      data: { status: "CLOSED", validatedAt: new Date() },
    });
    // Calendrier d'apparition (spec §3.3 / §4.2 : « le moteur exécute
    // la programmation de l'animateur ») : la validation du jalon n
    // ouvre le jalon n+1 — les affaires PROGRAMMED dont le jalon
    // d'apparition est atteint entrent au catalogue et deviennent
    // souscriptibles. Une affaire d'apparition n est ainsi OPEN pendant
    // tout le jalon n (bascule faite à la validation du jalon n-1).
    await tx.deal.updateMany({
      where: {
        sessionId: session.id,
        status: "PROGRAMMED",
        appearAtStep: { lte: step + 1 },
      },
      data: { status: "OPEN" },
    });
    if (horizonReached) {
      for (const deal of session.deals) {
        for (const position of deal.positions) {
          await tx.position.update({
            where: { id: position.id },
            data: { status: lostDealIds.has(deal.id) ? "LOST" : "CLOSED" },
          });
        }
      }
    }

    return { step, transactions: transactions.length, horizonReached };
  });
}

export interface ResetResult {
  positions: number;
  playerSteps: number;
  transactions: number;
  dealsReopened: number;
  eventsHidden: number;
}

// Réinitialisation de la simulation d'une session (cockpit animateur) :
// remet la partie à zéro pour rejouer une session de démonstration.
// Retour à l'état post-seed : jalons T0 → T4 réouverts, trésoreries à
// l'enveloppe de départ, positions et statuts de saisie effacés,
// journal vidé (il est de toute façon réécrit depuis l'origine à la
// première validation), affaires closes par remplissage rouvertes,
// événements scénarisés re-masqués (maîtrise du suspense), chrono
// arrêté. Les échéanciers et définitions d'affaires du seed ne sont
// pas touchés. Atomique.
export async function resetSimulation(sessionId: string): Promise<ResetResult> {
  // Synchronisation (03/12) : le reset est une mutation de la partie,
  // il passe sous le verrou de session — il ne peut pas s'entrelacer
  // avec une prise de position ou une validation d'étape.
  return withSessionLock(sessionId, async (tx) => {
    const positions = await tx.position.deleteMany({
      where: { membership: { sessionId } },
    });
    const playerSteps = await tx.playerStep.deleteMany({
      where: { membership: { sessionId } },
    });
    const transactions = await tx.cashTransaction.deleteMany({
      where: { membership: { sessionId } },
    });
    const dealsReopened = await tx.deal.updateMany({
      where: { sessionId, status: "CLOSED" },
      data: { status: "OPEN" },
    });
    // Passe S10k : le reset rejoue depuis T0 — les affaires à
    // apparition différée repassent PROGRAMMED (sinon une affaire
    // ouverte en cours de partie restait faussement au catalogue du
    // départ après un reset). Le moteur les rouvrira au bon jalon
    // (calendrier d'apparition, S7b).
    await tx.deal.updateMany({
      where: { sessionId, status: "OPEN", appearAtStep: { gt: 0 } },
      data: { status: "PROGRAMMED" },
    });
    const eventsHidden = await tx.gameEvent.updateMany({
      where: { deal: { sessionId } },
      data: { isRevealed: false },
    });
    await tx.sessionStep.updateMany({
      where: { sessionId },
      data: { status: "OPEN", validatedAt: null },
    });
    await tx.membership.updateMany({
      where: { sessionId },
      data: { cashCents: INITIAL_CASH_CENTS },
    });
    await tx.clubSession.update({
      where: { id: sessionId },
      // Passe S10p : marqueur de reset — les écrans joueurs qui
      // l'observent (ResetSentinel) renvoient chacun leur hôte au
      // catalogue, toutes pages confondues.
      data: { stepEndsAt: null, resetAt: new Date() },
    });

    return {
      positions: positions.count,
      playerSteps: playerSteps.count,
      transactions: transactions.count,
      dealsReopened: dealsReopened.count,
      eventsHidden: eventsHidden.count,
    };
  });
}

// Gains encaissés d'un joueur (RÈGLE DÉFINITIVE v6, retour Olivier
// 03/12, à ne plus changer) : chaque recette échue du timeline
// (loyer, avancement, dividende) compte EN GAIN EN ENTIER ; au
// premier encaissement de closing de la position (VR, SORTIE),
// seul le SURPLUS sur la souscription initiale compte (le
// capital restitué n'est pas un gain) ; à la fin de la partie,
// la souscription des positions jamais closes est déduite une
// fois (netting) pour tenir l'égalité valeur totale - 200 000 €
// = gains encaissés sur l'écran bilan ; jamais négatif (clamp
// >= 0 par position). Calculée depuis les flux moteur par
// position (positionGainsCents, la même fonction que tous les
// écrans : une seule source de vérité). Les définitions
// antérieures (net encaissé v5 du 03/12, brut intégral S10q,
// v4 min(mise, sorties)) sont OBSOLÈTES.
export async function gainsEncaissesCents(
  membershipId: string,
  currentStep: number | null,
  stepDurationMonths: number
): Promise<number> {
  const positions = await prisma.position.findMany({
    where: { membershipId },
    include: { deal: { include: { scheduleEntries: true, events: true } } },
  });

  // Présent simulé : début de la fenêtre de l'étape courante ; après
  // le dernier jalon, tout l'échéancier est échu.
  const nowMonth =
    currentStep === null ? HORIZON_MONTHS : currentStep * stepDurationMonths;

  let total = 0;
  for (const position of positions) {
    total += positionGainsCents(
      positionFlows(
        toEngineDeal(position.deal),
        position.deal.scheduleEntries.map(toEngineEntry),
        position.deal.events
          .filter((event) => event.isRevealed)
          .map(toEngineEvent),
        stepDurationMonths,
        position.takenAtStep,
        // Règle S10a : quote-part réelle du joueur.
        position.investedCents
      ),
      position.investedCents,
      nowMonth,
      // Fin de partie : netting des positions jamais closes.
      currentStep === null
    );
  }
  return total;
}

// Gains potentiels d'un joueur : flux futurs signés de ses positions
// actives vivantes, NETS du capital engagé (brique S7f) — les flux
// futurs d'une affaire rendent le capital (VR, sortie) en même temps
// que les gains, le compter brut le comptait deux fois (une fois via
// le capital engagé de la valeur totale, une fois ici). Une position
// active dont l'échéancier est échu ne rapporte plus rien. Les
// acomptes à venir restent des décaissements pris en compte dans les
// flux signés.
export async function gainsPotentielsCents(
  membershipId: string,
  currentStep: number | null,
  stepDurationMonths: number
): Promise<number> {
  const positions = await prisma.position.findMany({
    where: { membershipId, status: "ACTIVE" },
    include: { deal: { include: { scheduleEntries: true, events: true } } },
  });

  // Présent simulé : début de la fenêtre de l'étape courante ; après
  // le dernier jalon, tout est résolu et la valorisation est nulle.
  const nowMonth = currentStep === null ? HORIZON_MONTHS : currentStep * stepDurationMonths;

  let total = 0;
  for (const position of positions) {
    const entries = position.deal.scheduleEntries.map(toEngineEntry);
    const events = position.deal.events
      .filter((event) => event.isRevealed)
      .map(toEngineEvent);
    const flows = positionFlows(
      toEngineDeal(position.deal),
      entries,
      events,
      stepDurationMonths,
      position.takenAtStep,
      // Règle S10a : quote-part réelle du joueur.
      position.investedCents
    );
    let futureSigned = 0;
    let nonDebite = 0;
    let vivante = false;
    for (const flow of flows) {
      if (flow.month >= nowMonth) {
        vivante = true;
        futureSigned += flow.direction * flow.amountCents;
        if (flow.direction < 0) {
          nonDebite += flow.amountCents;
        }
      }
    }
    if (vivante) {
      const engage = position.investedCents - nonDebite;
      total += futureSigned - engage;
    }
  }
  return total;
}
