import type { EngineEntry, EngineEvent, EngineFlow, EnginePhase } from "./types";

import { applyEvents } from "./transform";

// Aides de projection de la brique S6 (passation d'ordre) : pures,
// sans Prisma ni Next, elles alimentent l'écran d'ordre FO-3
// (récapitulatif avant confirmation), la fiche affaire FO-2 (ruban de
// temps) et le panier. Les valeurs affichées au joueur viennent du
// même moteur que le journal de trésorerie (spec §6.4 : cohérence des
// chiffres par construction).

// Récapitulatif d'un ensemble de flux de souscripteur (quote-part
// d'une affaire) : décaissements de souscription, encaissements
// projetés, gain net, sortie projetée.
export interface ProjectionSummary {
  // Total des décaissements du joueur (phase ACOMPTE = souscription :
  // acomptes de fabrication en crédit-bail, souscription de la levée
  // en prise de capital).
  subscriptionCents: number;
  // Total des encaissements projetés (avancement, loyers, VR,
  // sorties, dividendes).
  encaissementsCents: number;
  // Gain net projeté : encaissements − décaissements.
  gainCents: number;
  // Mois absolu du dernier flux (sortie projetée), null si aucun flux.
  lastFlowMonth: number | null;
}

export function summarizeFlows(
  flows: readonly EngineFlow[]
): ProjectionSummary {
  let subscriptionCents = 0;
  let encaissementsCents = 0;
  let lastFlowMonth: number | null = null;

  for (const flow of flows) {
    if (flow.direction < 0) {
      subscriptionCents += flow.amountCents;
    } else {
      encaissementsCents += flow.amountCents;
    }
    if (lastFlowMonth === null || flow.month > lastFlowMonth) {
      lastFlowMonth = flow.month;
    }
  }

  return {
    subscriptionCents,
    encaissementsCents,
    gainCents: encaissementsCents - subscriptionCents,
    lastFlowMonth,
  };
}

// Segment du ruban de temps de la fiche affaire (FO-2) : une phase de
// l'échéancier transformé, proportionnelle à sa durée.
export interface TimelineSegment {
  phase: EnginePhase;
  // Premier mois du segment (inclus), en mois relatifs à l'origine de
  // l'affaire.
  startMonth: number;
  // Dernier mois du segment (exclu).
  endMonth: number;
  // Part du segment dans la durée totale, en pourcentage (minimum 4
  // pour rester lisible).
  sharePercent: number;
  // Nombre d'échéances du segment (ex. 60 loyers).
  entryCount: number;
  amountCents: number;
}

// Ruban de temps d'une affaire : l'échéancier transformé par les
// événements RÉVÉLÉS uniquement (maîtrise du suspense : un aléa non
// révélé ne décale rien à l'écran), regroupé par phase dans l'ordre
// chronologique.
export function timelineSegments(
  entries: readonly EngineEntry[],
  events: readonly EngineEvent[]
): TimelineSegment[] {
  const transformed = applyEvents(entries, events);
  if (transformed.length === 0) {
    return [];
  }

  const phaseOrder: EnginePhase[] = [];
  const byPhase = new Map<EnginePhase, EngineEntry[]>();
  for (const entry of transformed) {
    const list = byPhase.get(entry.phase);
    if (list) {
      list.push(entry);
    } else {
      byPhase.set(entry.phase, [entry]);
      phaseOrder.push(entry.phase);
    }
  }

  const lastMonth = transformed.reduce(
    (max, entry) => Math.max(max, entry.monthIndex),
    0
  );
  const totalMonths = lastMonth + 1;

  return phaseOrder.map((phase) => {
    const list = byPhase.get(phase) ?? [];
    const startMonth = list.reduce(
      (min, entry) => Math.min(min, entry.monthIndex),
      Number.MAX_SAFE_INTEGER
    );
    const lastSegmentMonth = list.reduce(
      (max, entry) => Math.max(max, entry.monthIndex),
      0
    );
    const span = Math.max(1, lastSegmentMonth - startMonth + 1);
    return {
      phase,
      startMonth,
      endMonth: lastSegmentMonth + 1,
      sharePercent: Math.max(4, Math.round((span / totalMonths) * 100)),
      entryCount: list.length,
      amountCents: list.reduce((total, entry) => total + entry.amountCents, 0),
    };
  });
}

// Nombre de parts offertes par une affaire : montant souscrit divisé
// par la part d'un souscripteur (10 souscripteurs = acompte à 100 %,
// affaire close, spec §3.3).
export function maxSubscribers(
  targetAmountCents: number,
  partPerSubscriberCents: number
): number {
  if (partPerSubscriberCents <= 0) {
    return 1;
  }
  return Math.max(1, Math.round(targetAmountCents / partPerSubscriberCents));
}
