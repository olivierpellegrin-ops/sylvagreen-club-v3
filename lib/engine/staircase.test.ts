import { describe, expect, it } from "vitest";

import { portfolioBars } from "./staircase";
import type { EngineFlow } from "./types";

// Tests des barres de valeur du portefeuille (briques S7 → S7f,
// spec §4.1) : le module est pur, les fixtures reprennent la
// convention du moteur (mois absolus, ACOMPTE = décaissement, flux
// signés par direction). Trois séries par jalon : trésorerie
// (enveloppe + flux passés), positions (acomptes versés dans les
// affaires vivantes), gains potentiels NETS du capital engagé
// (flux futurs signés moins le capital versé). Garde S7f : la
// richesse projetée — trésorerie + engagé + gains nets — ne chute
// JAMAIS quand une affaire se termine (le capital revient dans les
// flux, il ne s'évapore pas).

const D = 18; // pas de simulation par défaut du schéma (18 mois)
const INITIAL = 20_000_000; // enveloppe de départ : 200 000,00 €

function flow(
  month: number,
  amountCents: number,
  direction: -1 | 1
): EngineFlow {
  return {
    month,
    phase: direction < 0 ? "ACOMPTE" : "LOYER",
    amountCents,
    direction,
    label: direction < 0 ? "Acompte de fabrication" : "Loyer",
  };
}

describe("portfolioBars", () => {
  it("sans position ni jalon validé : trésorerie plate à l'enveloppe, tout projeté", () => {
    const bars = portfolioBars({
      initialCashCents: INITIAL,
      stepDurationMonths: D,
      stepCount: 5,
      lastValidatedStep: null,
      positions: [],
    });
    expect(bars).toHaveLength(5);
    for (const bar of bars) {
      expect(bar.cashCents).toBe(INITIAL);
      expect(bar.engagedCents).toBe(0);
      expect(bar.potentialCents).toBe(0);
      expect(bar.projected).toBe(true);
      expect(bar.newPositions).toBe(0);
      expect(bar.month).toBe((bar.step + 1) * D);
    }
  });

  it("sépare trésorerie, capital engagé et gains nets, richesse constante de bout en bout", () => {
    // Position prise à T0 : acompte 72 000 € dans la fenêtre T0, puis
    // 6 000 € de loyers versés dans les fenêtres suivantes (affaire
    // globalement perdante : la richesse doit le dire, sans chute
    // fantôme à la fin de l'affaire).
    const flows = [
      flow(0, 7_200_000, -1),
      flow(3, 600_000, 1),
      flow(D + 2, 600_000, 1),
      flow(2 * D + 5, 600_000, 1),
      flow(4 * D + 1, 600_000, 1),
    ];
    const bars = portfolioBars({
      initialCashCents: INITIAL,
      stepDurationMonths: D,
      stepCount: 5,
      lastValidatedStep: 1,
      positions: [{ takenAtStep: 0, flows }],
    });

    // Fin T0 : acompte débité de la trésorerie, un loyer encaissé,
    // le capital engagé, et les gains nets (flux restants − capital).
    expect(bars[0].cashCents).toBe(INITIAL - 7_200_000 + 600_000);
    expect(bars[0].engagedCents).toBe(7_200_000);
    expect(bars[0].potentialCents).toBe(3 * 600_000 - 7_200_000);
    // Fin T1 : un loyer de plus versé — la trésorerie croît à chaque
    // encaissement, les gains futurs ne sont pas pré-comptés.
    expect(bars[1].cashCents).toBe(INITIAL - 7_200_000 + 2 * 600_000);
    expect(bars[1].engagedCents).toBe(7_200_000);
    expect(bars[1].potentialCents).toBe(2 * 600_000 - 7_200_000);
    // Fin T4 : tout l'échéancier est échu — plus de capital engagé
    // ni de gains nets, la richesse est intégralement en trésorerie.
    expect(bars[4].cashCents).toBe(INITIAL - 7_200_000 + 4 * 600_000);
    expect(bars[4].engagedCents).toBe(0);
    expect(bars[4].potentialCents).toBe(0);
    // Garde S7f : la richesse projetée est IDENTIQUE de T0 à T4 —
    // ni le passage des loyers, ni la fin de l'affaire ne la font
    // bouger (aucun capital ne s'évapore).
    for (const bar of bars) {
      expect(
        bar.cashCents + bar.engagedCents + bar.potentialCents
      ).toBe(INITIAL - 7_200_000 + 4 * 600_000);
    }
    // Marqueur de souscription posé sur T0 uniquement.
    expect(bars[0].newPositions).toBe(1);
    expect(bars[1].newPositions).toBe(0);
    // T0 et T1 validés : réels ; au-delà : projetés.
    expect(bars[0].projected).toBe(false);
    expect(bars[1].projected).toBe(false);
    expect(bars[2].projected).toBe(true);
  });

  it("une position prise plus tard ne pèse pas sur les jalons antérieurs", () => {
    const flows = [flow(2 * D, 5_000_000, -1), flow(3 * D, 8_000_000, 1)];
    const bars = portfolioBars({
      initialCashCents: INITIAL,
      stepDurationMonths: D,
      stepCount: 5,
      lastValidatedStep: 4,
      positions: [{ takenAtStep: 2, flows }],
    });
    // Fin T1 : la position n'existe pas encore.
    expect(bars[1].cashCents).toBe(INITIAL);
    expect(bars[1].engagedCents).toBe(0);
    expect(bars[1].newPositions).toBe(0);
    // Fin T2 : la souscription débite la trésorerie et gonfle le
    // capital engagé ; le flux de sortie (8 M) dépasse la mise
    // (5 M) : le gain net vaut la différence.
    expect(bars[2].cashCents).toBe(INITIAL - 5_000_000);
    expect(bars[2].engagedCents).toBe(5_000_000);
    expect(bars[2].potentialCents).toBe(8_000_000 - 5_000_000);
    expect(bars[2].newPositions).toBe(1);
    // Fin T3 : la sortie est encaissée, l'affaire est morte — plus
    // de capital engagé ni de gains nets, et la richesse de T2 est
    // préservée à l'identique (garde S7f).
    expect(bars[3].cashCents).toBe(INITIAL - 5_000_000 + 8_000_000);
    expect(bars[3].engagedCents).toBe(0);
    expect(bars[3].potentialCents).toBe(0);
    expect(
      bars[2].cashCents + bars[2].engagedCents + bars[2].potentialCents
    ).toBe(bars[3].cashCents);
  });

  it("une affaire tronquée par un CLOSE révèle sa perte au fil de l'eau, sans chute fantôme", () => {
    // Acomptes versés à T0, puis l'échéancier est tronqué : un seul
    // loyer au-delà de la fenêtre T0, plus rien ensuite.
    const flows = [
      flow(0, 5_000_000, -1),
      flow(5, 1_000_000, -1),
      flow(D + 1, 600_000, 1),
    ];
    const bars = portfolioBars({
      initialCashCents: INITIAL,
      stepDurationMonths: D,
      stepCount: 5,
      lastValidatedStep: 4,
      positions: [{ takenAtStep: 0, flows }],
    });
    // Fin T0 : affaire vivante (un loyer reste), capital engagé, et
    // gains nets négatifs (la mise 6 M dépasse ce qui reste à perce-
    // voir) : le moteur reste exact, le rendu borne à zéro.
    expect(bars[0].cashCents).toBe(INITIAL - 6_000_000);
    expect(bars[0].engagedCents).toBe(6_000_000);
    expect(bars[0].potentialCents).toBe(600_000 - 6_000_000);
    // Fin T1 : dernier loyer encaissé, affaire morte — le capital
    // n'est plus engagé, la perte est installée en trésorerie.
    expect(bars[1].cashCents).toBe(INITIAL - 6_000_000 + 600_000);
    expect(bars[1].engagedCents).toBe(0);
    expect(bars[1].potentialCents).toBe(0);
    // Garde S7f : la richesse de T0 (projection) égale celle de T1
    // (réalisée) — le loyer s'est simplement déplacé des flux nets
    // vers la trésorerie.
    expect(
      bars[0].cashCents + bars[0].engagedCents + bars[0].potentialCents
    ).toBe(bars[1].cashCents);
  });

  it("l'entrée sur une affaire rentable ajoute son profit attendu à la richesse", () => {
    const flows = [flow(2 * D, 5_000_000, -1), flow(3 * D + 6, 9_000_000, 1)];
    const bars = portfolioBars({
      initialCashCents: INITIAL,
      stepDurationMonths: D,
      stepCount: 5,
      lastValidatedStep: 4,
      positions: [{ takenAtStep: 2, flows }],
    });
    // Fin T1 : pas encore pris, richesse = enveloppe.
    expect(bars[1].cashCents + bars[1].engagedCents + bars[1].potentialCents)
      .toBe(INITIAL);
    // Fin T2 : affaire prise, sa richesse projetée augmente du
    // profit attendu de l'affaire (9 M − 5 M).
    expect(
      bars[2].cashCents + bars[2].engagedCents + bars[2].potentialCents
    ).toBe(INITIAL + 4_000_000);
  });

  it("dernier jalon validé : aucune barre projetée (fin de partie)", () => {
    const bars = portfolioBars({
      initialCashCents: INITIAL,
      stepDurationMonths: D,
      stepCount: 5,
      lastValidatedStep: 4,
      positions: [],
    });
    expect(bars.every((bar) => !bar.projected)).toBe(true);
  });
});
