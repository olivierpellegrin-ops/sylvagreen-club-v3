// Tests de la règle des gains encaissés (RÈGLE DÉFINITIVE v6,
// retour Olivier 03/12) : chaque recette échue du timeline
// (loyer, avancement, dividende) compte EN GAIN EN ENTIER ; au
// premier closing (VR, SORTIE), seul le surplus sur la
// souscription initiale compte ; à la fin de la partie, la
// souscription des positions jamais closes est déduite une fois
// (netting) ; jamais négatif (clamp >= 0 par position).
// Invariant de fin de partie : valeur totale - 200 000 € =
// gains encaissés (écran bilan).

import { describe, expect, it } from "vitest";

import type { EngineFlow } from "./types";
import { positionGainsCents } from "./flows";

const flow = (
  month: number,
  phase: EngineFlow["phase"],
  cents: number,
  direction: -1 | 1 = 1
): EngineFlow => ({
  month,
  phase,
  amountCents: cents,
  direction,
  label: phase,
});

describe("positionGainsCents : règle gains encaissés v6 (recettes en entier, closing net)", () => {
  it("compte les loyers échus EN ENTIER en cours de partie, jamais négatif", () => {
    const flows = [
      flow(0, "ACOMPTE", 1_440_000, -1),
      flow(12, "LOYER", 40_000),
      flow(13, "LOYER", 40_000),
      flow(14, "LOYER", 40_000),
      flow(20, "LOYER", 40_000),
    ];
    // Au présent simulé 15 : 3 loyers échus en entier (le loyer
    // du mois 20 est à venir). L'acompte versé n'est PAS déduit
    // en cours de partie : l'ancienne règle v5 (net encaissé)
    // affichait ici -132 000 € de gains négatifs : OBSOLÈTE.
    expect(positionGainsCents(flows, 1_440_000, 15, false)).toBe(120_000);
  });

  it("aucune recette échue = zéro gain, jamais négatif", () => {
    const flows = [
      flow(0, "ACOMPTE", 1_440_000, -1),
      flow(20, "LOYER", 40_000),
    ];
    expect(positionGainsCents(flows, 1_440_000, 15, false)).toBe(0);
  });

  it("dividendes échus : comptés en entier comme les loyers", () => {
    const flows = [
      flow(0, "ACOMPTE", 10_000_000, -1),
      flow(12, "DIVIDENDE", 600_000),
      flow(24, "DIVIDENDE", 600_000),
    ];
    expect(positionGainsCents(flows, 10_000_000, 36, false)).toBe(1_200_000);
  });

  it("sortie de participation : seul le surplus sur la souscription est un gain", () => {
    // BGI : 100 000 € souscrits, sortie de 282 620 € à l'horizon.
    const flows = [
      flow(36, "ACOMPTE", 10_000_000, -1),
      flow(84, "SORTIE", 28_262_000),
    ];
    expect(positionGainsCents(flows, 10_000_000, 120, true)).toBe(18_262_000);
  });

  it("une sortie supérieure à la mise laisse son surplus en gain", () => {
    const flows = [flow(0, "ACOMPTE", 500_000, -1), flow(60, "SORTIE", 900_000)];
    expect(positionGainsCents(flows, 500_000, 120, true)).toBe(400_000);
  });

  it("crédit-bail Lesbats : loyers en entier, VR nette de la souscription", () => {
    // Lesbats (20 % d'un écorceur) : 14 400 € d'acomptes versés,
    // 32 884 € de loyers perçus, VR 288 € à l'horizon. v6 :
    // 32 884 € + (288 € - 14 400 €) = 18 772 € de gains.
    const flows = [
      flow(0, "ACOMPTE", 1_440_000, -1),
      flow(10, "LOYER", 3_288_400),
      flow(70, "VR", 28_800),
    ];
    expect(positionGainsCents(flows, 1_440_000, 120, true)).toBe(1_877_200);
  });

  it("fin de partie : netting de la souscription des positions jamais closes", () => {
    // Position sans closing (VR, SORTIE) à l'horizon : les loyers
    // comptent en entier, la souscription est déduite une fois.
    const flows = [
      flow(0, "ACOMPTE", 1_440_000, -1),
      flow(70, "LOYER", 3_288_400),
    ];
    expect(positionGainsCents(flows, 1_440_000, 120, true)).toBe(1_848_400);
  });

  it("invariant de fin de partie : valeur totale - 200 000 € = gains encaissés", () => {
    // Fin de partie : le cumul des gains de toutes les positions
    // doit redonner exactement la trésorerie moins les 200 000 €
    // de départ (contrôle Olivier sur l'écran bilan).
    const positions = [
      {
        investedCents: 1_440_000,
        flows: [
          flow(0, "ACOMPTE", 1_440_000, -1),
          flow(70, "LOYER", 3_288_400),
          flow(84, "VR", 28_800),
        ],
      },
      {
        investedCents: 10_000_000,
        flows: [
          flow(36, "ACOMPTE", 10_000_000, -1),
          flow(84, "SORTIE", 28_262_000),
        ],
      },
      {
        investedCents: 1_440_000,
        flows: [
          flow(0, "ACOMPTE", 1_440_000, -1),
          flow(70, "LOYER", 3_288_400),
        ],
      },
    ];
    const gains = positions.reduce(
      (total, position) =>
        total +
        positionGainsCents(position.flows, position.investedCents, 120, true),
      0
    );
    const tresorerie = 20_000_000 + gains;
    expect(gains).toBe(
      3_288_400 + 28_800 - 1_440_000 +
        28_262_000 - 10_000_000 +
        3_288_400 - 1_440_000
    );
    expect(tresorerie - 20_000_000).toBe(gains);
  });
});
