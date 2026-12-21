// Tests du générateur d'échéancier standard de l'éditeur
// d'affaires (BO-10) : profil crédit-bail calibré sur la
// démonstration Lesbats, sortie capitalisée (capital), échéances
// mensuelles au total linéaire (prêt participatif, retour Olivier
// 04/12), part de souscripteur à 10 %.

import { describe, expect, it } from "vitest";

import {
  buildSpvSchedule,
  buildStandardSchedule,
  realIrrPercent,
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

// =====================================================================
// Moteur SPV v3.16.0 (lot 2 « contrat loyers ») : échéancier V3 « marge
// canalisée » et TRI annuel réel. Chiffrage de référence LES-001 (CRM,
// montage SPV club 30/70) : équipement 642 703 € HT, financé
// 654 015,22 €, apport 196 204,57 € (base de souscription), prêt
// bancaire 457 810,65 €, 60 mois, loyer client 5,5 % = 12 492,45 €,
// loyer bancaire 3,5 % = 8 328,37 €, VR 1 %, part club 50 (50/50).
// =====================================================================

const LES001 = {
  targetAmountCents: 19_620_457, // apport 196 204,57 €
  loyerClientCents: 1_249_245, // 12 492,45 €
  loyerBanqueCents: 832_837, // 8 328,37 €
  vrClientCents: 654_015, // 1 % du financé
  clubMarginPct: 50,
  pretBancaireCents: 45_781_065, // 457 810,65 €
  durationMonths: 60,
};

describe("buildSpvSchedule — échéancier V3 « marge canalisée »", () => {
  const entries = buildSpvSchedule(LES001);

  it("acompte unique au mois 0, 60 marges mensuelles, closing au mois 60", () => {
    expect(entries).toHaveLength(1 + 60 + 1);
    const acomptes = entries.filter((e) => e.phase === "ACOMPTE");
    expect(acomptes).toHaveLength(1);
    expect(acomptes[0].monthIndex).toBe(0);
    expect(acomptes[0].amountCents).toBe(LES001.targetAmountCents);
    const marges = entries.filter((e) => e.phase === "LOYER");
    expect(marges).toHaveLength(60);
    expect(marges[0].monthIndex).toBe(1);
    expect(marges[59].monthIndex).toBe(60);
    const vr = entries.filter((e) => e.phase === "VR");
    expect(vr).toHaveLength(1);
    expect(vr[0].monthIndex).toBe(60);
  });

  it("marge nette mensuelle du club = (loyerC − loyerB − apport/durée) × 50 % ≈ 447,00 €", () => {
    const marge = entries.find((e) => e.phase === "LOYER")!.amountCents;
    expect(marge).toBe(
      Math.round(
        ((LES001.loyerClientCents -
          LES001.loyerBanqueCents -
          LES001.targetAmountCents / LES001.durationMonths) *
          50) /
          100
      )
    );
    expect(marge).toBe(44_700); // 447,00 €/mois, calibrage Lesbats
  });

  it("closing = apport restitué en entier + part club du surplus d'option (VR 1 % du prêt)", () => {
    const vr = entries.find((e) => e.phase === "VR")!;
    const vrBanque = Math.round(LES001.pretBancaireCents * 0.01); // 4 578,11 €
    const surplus = Math.round(
      ((LES001.vrClientCents - vrBanque) * LES001.clubMarginPct!) / 100
    );
    expect(vr.amountCents).toBe(LES001.targetAmountCents + surplus);
    expect(vr.amountCents).toBe(19_718_559); // 197 185,59 €
  });

  it("le gain TOTAL du club vaut la marge nette du montage, pas les loyers bruts (anti-equity)", () => {
    const marges = entries.filter((e) => e.phase === "LOYER");
    const vr = entries.find((e) => e.phase === "VR")!;
    const totalEncaisse =
      marges.reduce((sum, e) => sum + e.amountCents, 0) + vr.amountCents;
    // Encaissé − souscrit = marge nette club ≈ 27 801 € sur l'affaire
    // (60 × 447,00 € + 981,02 € de surplus d'option), à opposer aux
    // ~158 000 € de loyers bruts du modèle equity.
    expect(totalEncaisse - LES001.targetAmountCents).toBe(2_780_102);
  });

  it("quote-part d'un joueur à 10 % : 44,70 €/mois, closing 1 971 856 c (moteur positionFlows)", () => {
    // Le moteur verse mécaniquement entrée × part / target : la marge
    // mensuelle d'un souscripteur à 10 % de l'apport ≈ 44,70 €.
    const marge = entries.find((e) => e.phase === "LOYER")!.amountCents;
    const part = Math.round(LES001.targetAmountCents / 10);
    const quote = Math.round((marge * part) / LES001.targetAmountCents);
    expect(quote).toBe(4_470); // 44,70 €/mois
    const vr = entries.find((e) => e.phase === "VR")!;
    const quoteVr = Math.round((vr.amountCents * part) / LES001.targetAmountCents);
    expect(quoteVr).toBe(1_971_856); // 19 718,56 €
  });

  it("génère le TRI réel 50/50 du pilote : ~2,9 %/an (et non ~11,8 % equity)", () => {
    const tri = realIrrPercent(entries, LES001.targetAmountCents);
    expect(tri).not.toBeNull();
    expect(tri!).toBeGreaterThan(2.5);
    expect(tri!).toBeLessThan(3.2);
  });

  it("refuse un chiffrage sans loyers (repli profil illustratif)", () => {
    expect(
      buildSpvSchedule({ ...LES001, loyerClientCents: null })
    ).toEqual([]);
    expect(
      buildSpvSchedule({ ...LES001, loyerBanqueCents: null })
    ).toEqual([]);
    expect(
      buildSpvSchedule({ ...LES001, durationMonths: 6 })
    ).toEqual([]);
    // Loyer bancaire supérieur au loyer client : montage absurde.
    expect(
      buildSpvSchedule({
        ...LES001,
        loyerBanqueCents: LES001.loyerClientCents + 1,
      })
    ).toEqual([]);
  });
});

describe("realIrrPercent — TRI annuel réel sur les flux", () => {
  it("retombe sur le TRI visé d'une sortie capitalisée (capital)", () => {
    const entries = buildStandardSchedule({
      type: "CAPITAL",
      targetAmountCents: 50_000_000,
      expectedTriPercent: 17,
      durationMonths: 84,
    });
    const tri = realIrrPercent(entries, 50_000_000);
    expect(tri).not.toBeNull();
    expect(tri!).toBeCloseTo(17, 1);
  });

  it("null sur un échéancier vide, TRI négatif sur une affaire perdante", () => {
    expect(realIrrPercent([], 7_200_000)).toBeNull();
    expect(realIrrPercent([], 0)).toBeNull();
    // Perdante TOTALE (aucun encaissement après la mise) : la VAN ne
    // change jamais de signe → pas de TRI.
    const toutPerdu = [
      { monthIndex: 0, phase: "ACOMPTE" as const, amountCents: 100_000 },
      { monthIndex: 12, phase: "SORTIE" as const, amountCents: 0 },
    ];
    expect(realIrrPercent(toutPerdu, 100_000)).toBeNull();
    // Récupération PARTIELLE (50 % de la mise) : un TRI existe, très
    // négatif — c'est bien un TRI, pas un silence.
    const demiPerdue = [
      { monthIndex: 0, phase: "ACOMPTE" as const, amountCents: 100_000 },
      { monthIndex: 12, phase: "SORTIE" as const, amountCents: 50_000 },
    ];
    const tri = realIrrPercent(demiPerdue, 100_000);
    expect(tri).not.toBeNull();
    expect(tri!).toBeLessThan(0);
  });
});
