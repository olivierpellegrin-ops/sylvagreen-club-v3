// Tests du générateur d'échéancier standard de l'éditeur
// d'affaires (BO-10) : profil crédit-bail calibré sur la
// démonstration Lesbats, sortie capitalisée (capital), échéances
// mensuelles au total linéaire (prêt participatif, retour Olivier
// 04/12), part de souscripteur à 10 %.

import { describe, expect, it } from "vitest";

import {
  buildStandardSchedule,
  standardPartCents,
} from "./schedule";

const LESBATS_TARGET_CENTS = 7_200_000; // 72 000 € d'acompte de montage
const LESBATS_DURATION = 70;

describe("buildStandardSchedule — crédit-bail", () => {
  const entries = buildStandardSchedule({
    type: "CREDIT_BAIL",
    targetAmountCents: LESBATS_TARGET_CENTS,
    expectedTriPercent: 11.8,
    durationMonths: LESBATS_DURATION,
  });

  it("couvre acomptes, avancement, loyers pleins et option de cession", () => {
    expect(entries).toHaveLength(5 + 5 + 60 + 1);
    expect(entries.filter((e) => e.phase === "ACOMPTE")).toHaveLength(5);
    expect(entries.filter((e) => e.phase === "AVANCEMENT")).toHaveLength(5);
    expect(entries.filter((e) => e.phase === "LOYER")).toHaveLength(60);
    const vr = entries.filter((e) => e.phase === "VR");
    expect(vr).toHaveLength(1);
    expect(vr[0].monthIndex).toBe(LESBATS_DURATION);
  });

  it("répartit les acomptes 30/20/20/20/10 et les loyers au prorata", () => {
    const acomptes = entries.filter((e) => e.phase === "ACOMPTE");
    const parts = [0.3, 0.2, 0.2, 0.2, 0.1];
    acomptes.forEach((entry, index) => {
      expect(entry.amountCents).toBe(
        Math.round(LESBATS_TARGET_CENTS * parts[index])
      );
    });
    const loyers = entries.filter((e) => e.phase === "LOYER");
    const loyer = loyers[0].amountCents;
    expect(loyer).toBe(
      Math.round((LESBATS_TARGET_CENTS * 2.2) / 60)
    );
    // Le loyer plein reste proche du calibrage de démonstration
    // (2 657 €/mois pour un acompte de 72 000 €).
    expect(loyer).toBeGreaterThan(250_000);
    expect(loyer).toBeLessThan(280_000);
  });

  it("ne génère jamais deux échéances au même mois pour une phase", () => {
    const seen = new Set(entries.map((e) => `${e.monthIndex}|${e.phase}`));
    expect(seen.size).toBe(entries.length);
  });
});

describe("buildStandardSchedule — capital et participatif", () => {
  it("capital : souscription au mois 0, sortie capitalisée au TRI visé", () => {
    const entries = buildStandardSchedule({
      type: "CAPITAL",
      targetAmountCents: 50_000_000,
      expectedTriPercent: 17,
      durationMonths: 84,
    });
    expect(entries).toHaveLength(2);
    expect(entries[0].phase).toBe("ACOMPTE");
    expect(entries[0].amountCents).toBe(50_000_000);
    expect(entries[1].phase).toBe("SORTIE");
    expect(entries[1].monthIndex).toBe(84);
    expect(entries[1].amountCents).toBe(
      Math.round(50_000_000 * Math.pow(1.17, 7))
    );
    expect(entries[1].amountCents).toBeGreaterThan(50_000_000);
  });

  it("participatif : échéances mensuelles M1 → échéance, rémunération linéaire cumulée", () => {
    const entries = buildStandardSchedule({
      type: "PRET_PARTICIPATIF",
      targetAmountCents: 10_000_000,
      expectedTriPercent: 8,
      durationMonths: 36,
    });
    // Souscription M0 + une échéance par mois, du mois 1 au mois 36.
    expect(entries).toHaveLength(37);
    expect(entries[0].phase).toBe("ACOMPTE");
    expect(entries[0].amountCents).toBe(10_000_000);
    const echeances = entries.filter((e) => e.phase === "LOYER");
    expect(echeances).toHaveLength(36);
    expect(echeances[0].monthIndex).toBe(1);
    expect(echeances[35].monthIndex).toBe(36);
    // Le cumul remboursé retombe EXACTEMENT sur la rémunération
    // linéaire (10 M€ × (1 + 8 % × 3 ans) = 12,4 M€) : la dernière
    // échéance absorbe l'arrondi.
    const total = echeances.reduce((sum, e) => sum + e.amountCents, 0);
    expect(total).toBe(Math.round(10_000_000 * 1.24));
    // Échéances quasi constantes (10 M€ × 1,24 / 36 ≈ 344 444 c).
    echeances.slice(0, -1).forEach((e) => {
      expect(e.amountCents).toBeGreaterThan(340_000);
      expect(e.amountCents).toBeLessThan(350_000);
    });
  });
});

describe("buildStandardSchedule — gardes", () => {
  it("refuse un montant nul ou négatif et une durée trop courte", () => {
    expect(
      buildStandardSchedule({
        type: "CREDIT_BAIL",
        targetAmountCents: 0,
        expectedTriPercent: 11.8,
        durationMonths: 70,
      })
    ).toEqual([]);
    expect(
      buildStandardSchedule({
        type: "CAPITAL",
        targetAmountCents: 1000,
        expectedTriPercent: 10,
        durationMonths: 6,
      })
    ).toEqual([]);
  });
});

describe("standardPartCents", () => {
  it("vaut 10 % du montant souscrit (clôture à 10 souscripteurs)", () => {
    expect(standardPartCents(7_200_000)).toBe(720_000);
    expect(standardPartCents(50_000_000)).toBe(5_000_000);
  });
});
