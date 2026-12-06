// Tests de la décomposition de la note de crédibilité /20 (brique
// G3.2, retour Olivier 06/12) : le tableau des critères doit
// retomber EXACTEMENT sur la note de l'affaire, respecter le barème
// par critère, et être déterministe (même affaire + même note =
// même tableau, sans stockage). Tout est pur : aucune base de
// données.

import { describe, expect, it } from "vitest";

import {
  NOTATION_CRITERES,
  NOTATION_TOTAL,
  notationTable,
} from "./notation";

const GRAINES = [
  "cltabc123def456",
  "cltzzz999yyyxxx",
  "ready-deal-07",
  "affaire-depart-01",
  "seed-vide-test",
];

describe("NOTATION_CRITERES", () => {
  it("le barème total fait 20 points", () => {
    expect(NOTATION_TOTAL).toBe(20);
    expect(
      NOTATION_CRITERES.reduce((sum, critere) => sum + critere.max, 0)
    ).toBe(20);
  });

  it("les barèmes par critère sont strictement positifs", () => {
    for (const critere of NOTATION_CRITERES) {
      expect(critere.max).toBeGreaterThan(0);
      expect(critere.label.length).toBeGreaterThan(3);
    }
  });
});

describe("notationTable", () => {
  it("le total retombe exactement sur la note, pour toutes les notes 0 → 20", () => {
    for (const graine of GRAINES) {
      for (let note = 0; note <= 20; note++) {
        const points = notationTable(graine, note);
        expect(points.reduce((sum, point) => sum + point, 0)).toBe(note);
      }
    }
  });

  it("chaque critère respecte son barème [0, max]", () => {
    for (const graine of GRAINES) {
      for (let note = 0; note <= 20; note++) {
        const points = notationTable(graine, note);
        expect(points.length).toBe(NOTATION_CRITERES.length);
        points.forEach((point, index) => {
          expect(point).toBeGreaterThanOrEqual(0);
          expect(point).toBeLessThanOrEqual(NOTATION_CRITERES[index].max);
        });
      }
    }
  });

  it("note 20 = tous les critères au maximum, note 0 = tout à zéro", () => {
    for (const graine of GRAINES) {
      expect(notationTable(graine, 20)).toEqual(
        NOTATION_CRITERES.map((critere) => critere.max)
      );
      expect(notationTable(graine, 0)).toEqual(
        NOTATION_CRITERES.map(() => 0)
      );
    }
  });

  it("déterministe : même graine + même note = même tableau", () => {
    for (const graine of GRAINES) {
      for (const note of [0, 3, 8, 13, 16, 19, 20]) {
        expect(notationTable(graine, note)).toEqual(
          notationTable(graine, note)
        );
      }
    }
  });

  it("la note est bornée au barème et arrondie à l'entier", () => {
    for (const graine of GRAINES) {
      expect(
        notationTable(graine, 27).reduce((sum, point) => sum + point, 0)
      ).toBe(20);
      expect(
        notationTable(graine, -5).reduce((sum, point) => sum + point, 0)
      ).toBe(0);
      // 17,6 → 18 ; 17,4 → 17 (Math.round).
      expect(
        notationTable(graine, 17.6).reduce((sum, point) => sum + point, 0)
      ).toBe(18);
      expect(
        notationTable(graine, 17.4).reduce((sum, point) => sum + point, 0)
      ).toBe(17);
    }
  });

  it("des graines différentes produisent des décompositions variées", () => {
    const decompositions = new Set(
      GRAINES.map((graine) =>
        JSON.stringify(notationTable(graine, 10))
      )
    );
    // Avec cinq graines et une note médiane, au moins deux tables
    // différentes : la décomposition n'est pas figée par la note.
    expect(decompositions.size).toBeGreaterThan(1);
  });
});
