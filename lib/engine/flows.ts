import type {
  EngineDeal,
  EngineEntry,
  EngineEvent,
  EngineFlow,
} from "./types";

import { applyEvents } from "./transform";

// Part d'un souscripteur dans une échéance : la quote-part de l'affaire
// portée par le joueur (10 % de l'acompte en crédit-bail, part de la
// levée en capital), en centimes arrondis.
export function subscriberShareCents(
  amountCents: number,
  deal: Pick<EngineDeal, "targetAmountCents" | "partPerSubscriberCents">
): number {
  if (deal.targetAmountCents <= 0 || deal.partPerSubscriberCents <= 0) {
    return 0;
  }
  return Math.round(
    (amountCents * deal.partPerSubscriberCents) / deal.targetAmountCents
  );
}

// Flux de trésorerie d'un souscripteur sur une affaire (couche 1 + 2) :
// l'échéancier est d'abord transformé par les événements révélés, puis
// chaque échéance est convertie en part de souscripteur, signée par
// phase (ACOMPTE = décaissement, le reste = encaissement) et positionnée
// sur l'axe de temps de la session : origine de l'affaire = apparition
// au catalogue × pas de simulation.
//
// Règle S10a (01/12, Olivier) : le joueur choisit sa part de l'affaire
// par tranches de 10 % (10 % → 100 %). `shareCents` = souscription du
// joueur pour ce pourcentage ; par défaut (omis), il vaut la part
// historique de l'affaire (une tranche de 10 %), ce qui préserve les
// calculs d'une part fixe (moteur, tests, seed).
//
// Garde de prise de position : une échéance échue avant que le joueur
// n'entre sur l'affaire (jalon de la fenêtre < takenAtStep) n'est pas
// due par ce joueur.
export function positionFlows(
  deal: EngineDeal,
  entries: readonly EngineEntry[],
  events: readonly EngineEvent[],
  stepDurationMonths: number,
  takenAtStep: number,
  shareCents?: number
): EngineFlow[] {
  if (stepDurationMonths <= 0) {
    return [];
  }

  // Quote-part du joueur : souscription choisie (S10a) ou part fixe
  // de l'affaire par défaut.
  const share =
    shareCents !== undefined && shareCents > 0
      ? shareCents
      : deal.partPerSubscriberCents;

  const origin = deal.appearAtStep * stepDurationMonths;
  const transformed = applyEvents(entries, events);
  const flows: EngineFlow[] = [];

  for (const entry of transformed) {
    const month = origin + entry.monthIndex;
    if (month < 0) continue;

    const flowStep = Math.floor(month / stepDurationMonths);

    // Passe S10l (Olivier 01/12) : un joueur peut revenir à une étape
    // ultérieure FINIR une affaire non close — sa souscription reste
    // DUE. Les acomptes échus avant son entrée sont donc rebookés au
    // mois de son entrée (il paie sa part quand il entre) ; seuls les
    // ENCAISSEMENTS échus avant l'entrée restent perdus (avancement,
    // premiers loyers : ils ne lui appartiennent pas).
    if (flowStep < takenAtStep) {
      if (entry.phase !== "ACOMPTE") continue;
      const entryMonth = takenAtStep * stepDurationMonths;
      flows.push({
        month: entryMonth,
        phase: entry.phase,
        amountCents:
          deal.targetAmountCents <= 0
            ? 0
            : Math.round((entry.amountCents * share) / deal.targetAmountCents),
        direction: -1,
        label: entry.label ?? entry.phase,
      });
      continue;
    }

    flows.push({
      month,
      phase: entry.phase,
      amountCents:
        deal.targetAmountCents <= 0
          ? 0
          : Math.round((entry.amountCents * share) / deal.targetAmountCents),
      direction: entry.phase === "ACOMPTE" ? -1 : 1,
      label: entry.label ?? entry.phase,
    });
  }

  return flows;
}

// Flux tombant dans une fenêtre de simulation [fromMonth, toMonth[ :
// la fenêtre du jalon n, avec un pas D, est [n × D, (n + 1) × D[.
export function flowsInWindow(
  flows: readonly EngineFlow[],
  fromMonth: number,
  toMonth: number
): EngineFlow[] {
  return flows.filter(
    (flow) => flow.month >= fromMonth && flow.month < toMonth
  );
}

// Gains encaissés d'une position au présent simulé (RÈGLE
// DÉFINITIVE v6, retour Olivier 03/12, à ne plus changer) : les
// recettes échues du timeline (loyers, avancements, dividendes)
// comptent EN GAIN EN ENTIER. L'acompte de souscription versé
// n'est jamais déduit en cours de partie : le KPI n'affiche
// donc jamais de gains négatifs parce qu'une mise n'est pas
// encore rentabilisée (l'ancienne règle v5, net encaissé =
// recettes - acomptes, affichait des gains négatifs en cours de
// partie : OBSOLÈTE). Au PREMIER encaissement de closing de la
// position (VR ou SORTIE), seul le SURPLUS sur la souscription
// initiale compte : le capital restitué n'est pas un gain. À la
// fin de la partie (endOfGame), la souscription des positions
// jamais closes est déduite une fois (netting) : l'égalité
// valeur totale - 200 000 € = gains encaissés est garantie sur
// l'écran bilan. Jamais négatif (clamp >= 0 par position).
export function positionGainsCents(
  flows: readonly EngineFlow[],
  investedCents: number,
  nowMonth: number,
  endOfGame: boolean
): number {
  let gains = 0;
  let netted = false;
  for (const flow of flows) {
    if (flow.month >= nowMonth) {
      continue;
    }
    // Acomptes de souscription : jamais des gains.
    if (flow.direction < 0) {
      continue;
    }
    // Premier closing échu (VR, SORTIE) : seul le surplus sur la
    // souscription initiale est un gain, le capital restitué n'en
    // est pas un. Le netting n'a lieu qu'ici, une seule fois.
    if (!netted && (flow.phase === "VR" || flow.phase === "SORTIE")) {
      gains += flow.amountCents - investedCents;
      netted = true;
      continue;
    }
    // Loyers, avancements, dividendes échus : EN ENTIER.
    gains += flow.amountCents;
  }
  // Fin de partie, position jamais close : la souscription est
  // déduite une fois pour tenir l'égalité valeur totale -
  // enveloppe de départ = gains encaissés (écran bilan).
  if (endOfGame && !netted) {
    gains -= investedCents;
  }
  // Jamais négatif : une position qui n'a rien rapporté n'affiche
  // pas de gain négatif (KPI de gains, pas de trésorerie).
  return Math.max(0, gains);
}
