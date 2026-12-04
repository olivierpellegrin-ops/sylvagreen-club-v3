// Classement du club (maquette BO-12, spec §4.3 « classement
// projetable du club ») : trésorerie + gains potentiels nets du
// capital engagé (règle S7f, même définition que le portefeuille
// joueur et la vue Joueurs). Module pur, sans Prisma : les pages
// passent les memberships déjà chargés avec leurs positions et les
// affaires complètes (échéancier + événements).
//
// La « richesse projetée » d'un joueur à un jalon (pour la carte
// « Progression par étape ») réutilise portfolioBars du portefeuille
// (lib/engine/staircase.ts) : trésorerie + capital engagé + gains
// nets en fin de fenêtre du jalon. Le graphe du classement se
// régénère à chaque étape ; seuls les jalons validés sont réels.

import { positionFlows, positionGainsCents } from "@/lib/engine/flows";
import { portfolioBars } from "@/lib/engine/staircase";
import type { EngineEvent, EnginePhase } from "@/lib/engine/types";
import { HORIZON_MONTHS, INITIAL_CASH_CENTS } from "@/lib/simulation";

export interface RankingDeal {
  id: string;
  targetAmountCents: number;
  partPerSubscriberCents: number;
  appearAtStep: number;
  scheduleEntries: ReadonlyArray<{
    monthIndex: number;
    phase: string;
    amountCents: number;
    label: string | null;
  }>;
  events: ReadonlyArray<{
    anchorMonth: number;
    type: string;
    transformation: string;
    transformationParam: number | null;
    isRevealed: boolean;
  }>;
}

export interface RankingMembership {
  id: string;
  cashCents: number;
  user: { firstName: string; lastName: string; email: string | null };
  positions: ReadonlyArray<{
    deal: RankingDeal;
    investedCents: number;
    takenAtStep: number;
    status: string;
  }>;
}

export interface RankingRow {
  membershipId: string;
  fullName: string;
  email: string | null;
  cashCents: number;
  encaisseCents: number;
  potentielCents: number;
  // Trésorerie + gains potentiels nets : la valeur classée.
  valeurCents: number;
}

export interface StepSpread {
  // Jalon (0 = T0). Ne couvre que les jalons déjà validés.
  step: number;
  minCents: number;
  maxCents: number;
}

export function buildClubRanking(
  memberships: readonly RankingMembership[],
  duration: number,
  // Mois simulé courant : HORIZON_MONTHS si la partie est terminée.
  nowMonth: number,
  stepCount: number,
  lastValidatedStep: number | null
): { rows: RankingRow[]; spreads: StepSpread[] } {
  // Richesse projetée par joueur et par jalon (progression).
  const richesses: Map<string, number[]> = new Map();

  const rows: RankingRow[] = memberships.map((membership) => {
    let encaisse = 0;
    let potentiel = 0;
    const positionsInput: Array<{
      takenAtStep: number;
      flows: ReturnType<typeof positionFlows>;
    }> = [];

    for (const position of membership.positions) {
      const deal = position.deal;
      const engineDeal = {
        id: deal.id,
        targetAmountCents: deal.targetAmountCents,
        partPerSubscriberCents: deal.partPerSubscriberCents,
        appearAtStep: deal.appearAtStep,
      };
      const entries = deal.scheduleEntries.map((entry) => ({
        monthIndex: entry.monthIndex,
        phase: entry.phase as EnginePhase,
        amountCents: entry.amountCents,
        label: entry.label,
      }));
      const revealed = deal.events
        .filter((event) => event.isRevealed)
        .map((event) => ({
          anchorMonth: event.anchorMonth,
          transformation:
            event.transformation as EngineEvent["transformation"],
          transformationParam: event.transformationParam,
          type: event.type,
        }));

      const flows = positionFlows(
        engineDeal,
        entries,
        revealed,
        duration,
        position.takenAtStep,
        // Règle S10a : quote-part réelle du joueur.
        position.investedCents
      );
      positionsInput.push({ takenAtStep: position.takenAtStep, flows });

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
      // Gains encaissés (RÈGLE DÉFINITIVE v6, Olivier 03/12) :
      // recettes échues en entier, closing net de la souscription,
      // netting des positions jamais closes à la fin de partie
      // (positionGainsCents, jamais négatif).
encaisse += positionGainsCents(
        flows,
        position.investedCents,
        nowMonth,
        nowMonth >= HORIZON_MONTHS
      );
      // Gains potentiels NETS du capital engagé (règle S7f) sur les
      // positions actives vivantes uniquement.
      if (position.status === "ACTIVE" && vivante) {
        const engage = position.investedCents - nonDebite;
        potentiel += futureSigned - engage;
      }
    }

    // Progression par étape : richesse projetée du joueur à chaque
    // jalon validé (projection pour les jalons à venir, ignorés).
    const bars = portfolioBars({
      initialCashCents: INITIAL_CASH_CENTS,
      stepDurationMonths: duration,
      stepCount: Math.max(1, stepCount),
      lastValidatedStep,
      positions: positionsInput,
    });
    richesses.set(
      membership.id,
      bars.map(
        (bar) => bar.cashCents + bar.engagedCents + bar.potentialCents
      )
    );

    return {
      membershipId: membership.id,
      fullName: `${membership.user.lastName} ${membership.user.firstName}`,
      email: membership.user.email,
      cashCents: membership.cashCents,
      encaisseCents: encaisse,
      potentielCents: potentiel,
      valeurCents: membership.cashCents + potentiel,
    };
  });

  // Passe S10k (Olivier 01/12) : classement DÉCROISSANT — la plus
  // grosse trésorerie en tête, la plus basse en bas, partout (vue
  // Classement BO et écran projeté).
  rows.sort((a, b) => b.valeurCents - a.valeurCents);

  const spreads: StepSpread[] = [];
  const nbSteps = Math.max(1, stepCount);
  for (let step = 0; step < nbSteps; step += 1) {
    if (lastValidatedStep === null || step > lastValidatedStep) {
      continue;
    }
    let min: number | null = null;
    let max: number | null = null;
    for (const richesse of richesses.values()) {
      const value = richesse[step] ?? 0;
      min = min === null || value < min ? value : min;
      max = max === null || value > max ? value : max;
    }
    if (min !== null && max !== null) {
      spreads.push({ step, minCents: min, maxCents: max });
    }
  }

  return { rows, spreads };
}

// Utilitaire commun : le mois simulé courant d'une session, à partir
// du jalon ouvert (null si la partie est terminée = horizon 10 ans).
export function rankingNowMonth(
  currentStep: number | null,
  duration: number
): number {
  return currentStep === null ? HORIZON_MONTHS : currentStep * duration;
}
