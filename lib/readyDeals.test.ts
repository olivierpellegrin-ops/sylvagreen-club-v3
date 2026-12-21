// Tests du module pur du stock tampon (brique G1, spec §8 contrat
// d'entrée + §3 import d'essai ; brique G2, spec §5 tri et filtres
// région) : validation du push, mappage vers les champs ReadyDeal,
// mappage d'import, règle des NOUVELLES, tri région du club puis
// note décroissante, chips de filtres région.
// Tout est pur : aucune base de données nécessaire.

import { describe, expect, it } from "vitest";

import {
  ADMIN_REGIONS,
  dealToStockImport,
  filterReadyDeals,
  gamePushSchema,
  importNewCount,
  mapGamePushToReadyDeal,
  regionChips,
  sortReadyDeals,
  type ImportSourceDeal,
} from "./readyDeals";

// Payload d'exemple de la spec §8 (contrat GamePushLog).
const PUSH_EXEMPLE = {
  zohoDealId: "zoho-4215531",
  name: "Scierie PELISSON — ligne d'écorçage",
  beneficiary: "Scierie PELISSON, Valence (26)",
  region: "Auvergne-Rhône-Alpes",
  credibilityNote: 16,
  descriptionActivity: "Scierie familiale, 14 salariés, CA 4,1 M€",
  descriptionEquipment: "Écorceur rotatif + convoyeurs, livraison 8 mois",
  productType: "CREDIT_BAIL",
  targetAmountCents: 38500000,
  durationMonths: 60,
  targetIrr: null,
};

describe("gamePushSchema (contrat d'entrée, spec §8)", () => {
  it("accepte le payload d'exemple de la spec", () => {
    const parsed = gamePushSchema.safeParse(PUSH_EXEMPLE);
    expect(parsed.success).toBe(true);
  });

  it("accepte un payload minimal : seuls zohoDealId et name sont requis", () => {
    const parsed = gamePushSchema.safeParse({
      zohoDealId: "zoho-1",
      name: "Affaire minimale",
    });
    expect(parsed.success).toBe(true);
  });

  it("ignore les clés inconnues (le contrat du chantier 1 peut évoluer)", () => {
    const parsed = gamePushSchema.safeParse({
      ...PUSH_EXEMPLE,
      champFuturInconnu: "peu importe",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(
        Object.hasOwn(parsed.data as object, "champFuturInconnu")
      ).toBe(false);
    }
  });

  it("refuse un zohoDealId vide (idempotence impossible sinon)", () => {
    const parsed = gamePushSchema.safeParse({ ...PUSH_EXEMPLE, zohoDealId: "" });
    expect(parsed.success).toBe(false);
  });

  it("refuse un nom trop court", () => {
    const parsed = gamePushSchema.safeParse({ ...PUSH_EXEMPLE, name: "A" });
    expect(parsed.success).toBe(false);
  });

  it("refuse un type de produit inconnu", () => {
    const parsed = gamePushSchema.safeParse({
      ...PUSH_EXEMPLE,
      productType: "OSP",
    });
    expect(parsed.success).toBe(false);
  });

  it("refuse une note de crédibilité hors /20", () => {
    const parsed = gamePushSchema.safeParse({
      ...PUSH_EXEMPLE,
      credibilityNote: 25,
    });
    expect(parsed.success).toBe(false);
  });

  it("accepte un script d'événements E1-E3 complet", () => {
    const parsed = gamePushSchema.safeParse({
      ...PUSH_EXEMPLE,
      eventScript: [
        {
          anchorMonth: 18,
          type: "RETARD",
          label: "Retard de livraison de la ligne",
          transformation: "DELAY",
          transformationParam: 3,
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it("refuse plus de cinq événements dans le script", () => {
    const event = {
      anchorMonth: 12,
      type: "RETARD",
      label: "Retard d'échéance",
      transformation: "DELAY",
      transformationParam: 2,
    };
    const parsed = gamePushSchema.safeParse({
      ...PUSH_EXEMPLE,
      eventScript: [
        event,
        event,
        event,
        event,
        event,
        event,
      ],
    });
    expect(parsed.success).toBe(false);
  });

  it("valide la maille départementale C2 : code INSEE à 2 caractères", () => {
    for (const departement of ["19", "01", "95", "2A", "2B"]) {
      const parsed = gamePushSchema.safeParse({
        zohoDealId: "zoho-geo",
        name: "Affaire géolocalisée",
        departement,
        ville: "Tulle",
        gps: "45.26,1.77",
      });
      expect(parsed.success).toBe(true);
    }
    for (const departement of ["9", "201", "2C", "XX", ""]) {
      const parsed = gamePushSchema.safeParse({
        zohoDealId: "zoho-geo",
        name: "Affaire géolocalisée",
        departement,
      });
      expect(parsed.success).toBe(false);
    }
  });

  it("transport la maille départementale C2 vers le stock", () => {
    const data = mapGamePushToReadyDeal(
      gamePushSchema.parse({
        zohoDealId: "zoho-geo",
        name: "Scierie Lesbats — ligne écorçage",
        region: "Nouvelle-Aquitaine",
        departement: "87",
        ville: "Limoges",
        gps: "45.83,1.26",
      })
    );
    expect(data.departement).toBe("87");
    expect(data.ville).toBe("Limoges");
    expect(data.gps).toBe("45.83,1.26");
  });
});

describe("mapGamePushToReadyDeal (mappage push → stock)", () => {
  it("copie tous les champs du payload d'exemple", () => {
    const data = mapGamePushToReadyDeal(gamePushSchema.parse(PUSH_EXEMPLE));
    expect(data).toEqual({
      zohoDealId: "zoho-4215531",
      name: "Scierie PELISSON — ligne d'écorçage",
      beneficiary: "Scierie PELISSON, Valence (26)",
      region: "Auvergne-Rhône-Alpes",
      departement: null,
      ville: null,
      gps: null,
      descriptionActivity: "Scierie familiale, 14 salariés, CA 4,1 M€",
      descriptionEquipment: "Écorceur rotatif + convoyeurs, livraison 8 mois",
      productType: "CREDIT_BAIL",
      credibilityNote: 16,
      riskLevel: null,
      favourite: false,
      targetAmountCents: 38500000,
      durationMonths: 60,
      targetIrr: null,
      spvCostCents: null,
      spvFeesCents: null,
      financedAmountCents: null,
      contributionRatioPct: null,
      contributionCents: null,
      clientContributionCents: null,
      clubRaiseCents: null,
      clubRaisePct: null,
      equipmentAmountCents: null,
      loyerClientCents: null,
      loyerBanqueCents: null,
      vrCents: null,
      clubMarginPct: null,
      appearAtStep: 0,
      status: "NEW",
      eventScript: null,
    });
  });

  it("pose une affaire NOUVELLE, même sur un push complet (R2)", () => {
    const data = mapGamePushToReadyDeal(gamePushSchema.parse(PUSH_EXEMPLE));
    expect(data.status).toBe("NEW");
  });

  it("remplit les champs absents par null et les défauts (R3)", () => {
    const data = mapGamePushToReadyDeal(
      gamePushSchema.parse({ zohoDealId: "zoho-1", name: "Affaire minimale" })
    );
    expect(data.beneficiary).toBeNull();
    expect(data.region).toBeNull();
    expect(data.departement).toBeNull();
    expect(data.ville).toBeNull();
    expect(data.gps).toBeNull();
    expect(data.productType).toBeNull();
    expect(data.credibilityNote).toBeNull();
    expect(data.riskLevel).toBeNull();
    expect(data.favourite).toBe(false);
    expect(data.targetAmountCents).toBeNull();
    expect(data.durationMonths).toBeNull();
    expect(data.targetIrr).toBeNull();
    expect(data.spvCostCents).toBeNull();
    expect(data.spvFeesCents).toBeNull();
    expect(data.financedAmountCents).toBeNull();
    expect(data.contributionRatioPct).toBeNull();
    expect(data.contributionCents).toBeNull();
    expect(data.clientContributionCents).toBeNull();
    expect(data.clubRaiseCents).toBeNull();
    expect(data.equipmentAmountCents).toBeNull();
    expect(data.clubRaisePct).toBeNull();
    expect(data.loyerClientCents).toBeNull();
    expect(data.loyerBanqueCents).toBeNull();
    expect(data.vrCents).toBeNull();
    expect(data.clubMarginPct).toBeNull();
    expect(data.appearAtStep).toBe(0);
    expect(data.eventScript).toBeNull();
    expect(data.status).toBe("NEW");
  });
});

// Montage SPV (économie réelle, barème Optim. acté 18/12) : le BO Zoho
// pousse coûts, frais refacturés, montant financé, ratio, apport dont
// l'apport CLIENT (premier investisseur du club), collecte club.
const PUSH_SPV = {
  zohoDealId: "zoho-spv-1",
  name: "BGI-001 — ligne granulés",
  spvCostCents: 845000,
  spvFeesCents: 1014000,
  financedAmountCents: 49014000,
  contributionRatioPct: 30,
  contributionCents: 14704200,
  clientContributionCents: 0,
  clubRaiseCents: 14704200,
  clubRaisePct: 30,
  // FO-3 (D4/D5 actés) : prix de l'équipement HT ; le BO envoie
  // targetAmountCents = APPORT du montage (l'acompte de simulation
  // devient l'apport réel, les parts = 10 % de l'apport).
  equipmentAmountCents: 48000000,
  targetAmountCents: 14704200,
  // Moteur SPV v3.16.0 (lot 2) : loyers réels du chiffrage —
  // loyer client 12 495,00 €, loyer bancaire 8 328,00 €, VR client
  // 1 % du financé, part club 50 (partage 50/50 Lesbats).
  loyerClientCents: 1249500,
  loyerBanqueCents: 832800,
  vrCents: 490140,
  clubMarginPct: 50,
};

describe("gamePushSchema — montage SPV", () => {
  it("accepte et transporte les 8 champs du montage SPV", () => {
    const data = mapGamePushToReadyDeal(gamePushSchema.parse(PUSH_SPV));
    expect(data.spvCostCents).toBe(845000);
    expect(data.spvFeesCents).toBe(1014000);
    expect(data.financedAmountCents).toBe(49014000);
    expect(data.contributionRatioPct).toBe(30);
    expect(data.contributionCents).toBe(14704200);
    expect(data.clientContributionCents).toBe(0);
    expect(data.clubRaiseCents).toBe(14704200);
    expect(data.clubRaisePct).toBe(30);
    expect(data.equipmentAmountCents).toBe(48000000);
    expect(data.targetAmountCents).toBe(14704200);
    expect(data.loyerClientCents).toBe(1249500);
    expect(data.loyerBanqueCents).toBe(832800);
    expect(data.vrCents).toBe(490140);
    expect(data.clubMarginPct).toBe(50);
  });

  it("refuse des loyers négatifs ou une part club hors bornes", () => {
    expect(
      gamePushSchema.safeParse({ ...PUSH_SPV, loyerClientCents: -1 }).success
    ).toBe(false);
    expect(
      gamePushSchema.safeParse({ ...PUSH_SPV, clubMarginPct: 101 }).success
    ).toBe(false);
    expect(
      gamePushSchema.safeParse({ ...PUSH_SPV, clubMarginPct: -5 }).success
    ).toBe(false);
  });

  it("accepte un apport client et une collecte club à 0 (cas courant)", () => {
    const parsed = gamePushSchema.safeParse({
      ...PUSH_SPV,
      clientContributionCents: 0,
      clubRaiseCents: 0,
      clubRaisePct: 0,
    });
    expect(parsed.success).toBe(true);
  });

  it("refuse un montage SPV incohérent (valeurs négatives ou hors bornes)", () => {
    expect(
      gamePushSchema.safeParse({ ...PUSH_SPV, spvCostCents: -1 }).success
    ).toBe(false);
    expect(
      gamePushSchema.safeParse({ ...PUSH_SPV, contributionRatioPct: 101 }).success
    ).toBe(false);
    expect(
      gamePushSchema.safeParse({ ...PUSH_SPV, clubRaisePct: -0.5 }).success
    ).toBe(false);
  });
});

// Affaire du catalogue servant de source à l'import d'essai.
const DEAL_SOURCE: ImportSourceDeal = {
  name: "Scierie Lesbats — sécheur continu",
  beneficiary: "Scierie Lesbats, Coutras (33)",
  region: null,
  activityDescription: "Scierie familiale, 3 générations.",
  assetDescription: "Sécheur continu haute température.",
  type: "CREDIT_BAIL",
  credibilityNote: 17,
  riskProfile: "B",
  isCoupDeCoeur: true,
  targetAmountCents: 9000000,
  durationMonths: 84,
  expectedTriPercent: 11.8,
  appearAtStep: 0,
  spvCostCents: null,
  spvFeesCents: null,
  financedAmountCents: null,
  contributionRatioPct: null,
  contributionCents: null,
  clientContributionCents: null,
  clubRaiseCents: null,
  clubRaisePct: null,
  equipmentAmountCents: null,
  loyerClientCents: null,
  loyerBanqueCents: null,
  vrCents: null,
  clubMarginPct: null,
  events: [
    {
      anchorMonth: 24,
      type: "RETARD",
      label: "Retard de mise en service",
      transformation: "DELAY",
      transformationParam: 3,
    },
  ],
};

describe("dealToStockImport (mappage catalogue → stock, spec §3)", () => {
  it("copie la carte d'identité, le calibrage et le script sérialisé", () => {
    const data = dealToStockImport(DEAL_SOURCE);
    expect(data).toEqual({
      zohoDealId: null,
      name: "Scierie Lesbats — sécheur continu",
      beneficiary: "Scierie Lesbats, Coutras (33)",
      region: null,
      descriptionActivity: "Scierie familiale, 3 générations.",
      descriptionEquipment: "Sécheur continu haute température.",
      productType: "CREDIT_BAIL",
      credibilityNote: 17,
      riskLevel: "B",
      favourite: true,
      targetAmountCents: 9000000,
      durationMonths: 84,
      targetIrr: 11.8,
      spvCostCents: null,
      spvFeesCents: null,
      financedAmountCents: null,
      contributionRatioPct: null,
      contributionCents: null,
      clientContributionCents: null,
      clubRaiseCents: null,
      clubRaisePct: null,
      equipmentAmountCents: null,
      loyerClientCents: null,
      loyerBanqueCents: null,
      vrCents: null,
      clubMarginPct: null,
      appearAtStep: 0,
      eventScript: [
        {
          anchorMonth: 24,
          type: "RETARD",
          label: "Retard de mise en service",
          transformation: "DELAY",
          transformationParam: 3,
        },
      ],
    });
  });

  it("pose eventScript null pour une affaire sans événement", () => {
    const data = dealToStockImport({ ...DEAL_SOURCE, events: [] });
    expect(data.eventScript).toBeNull();
  });

  it("ne porte jamais de zohoDealId (l'import d'essai ne vient pas de Zoho)", () => {
    const data = dealToStockImport(DEAL_SOURCE);
    expect(data.zohoDealId).toBeNull();
  });

  it("copie le montage SPV réel quand la source le porte (brique 3, FO-2)", () => {
    const data = dealToStockImport({
      ...DEAL_SOURCE,
      spvCostCents: 845000,
      spvFeesCents: 1014000,
      financedAmountCents: 49014000,
      contributionRatioPct: 30,
      contributionCents: 14704200,
      clientContributionCents: 0,
      clubRaiseCents: 14704200,
      clubRaisePct: 30,
    });
    expect(data.spvCostCents).toBe(845000);
    expect(data.spvFeesCents).toBe(1014000);
    expect(data.financedAmountCents).toBe(49014000);
    expect(data.contributionRatioPct).toBe(30);
    expect(data.contributionCents).toBe(14704200);
    expect(data.clientContributionCents).toBe(0);
    expect(data.clubRaiseCents).toBe(14704200);
    expect(data.clubRaisePct).toBe(30);
  });

  it("copie les loyers réels du moteur SPV vers le stock (v3.16.0)", () => {
    const data = dealToStockImport({
      ...DEAL_SOURCE,
      loyerClientCents: 1249500,
      loyerBanqueCents: 832800,
      vrCents: 490140,
      clubMarginPct: 50,
    });
    expect(data.loyerClientCents).toBe(1249500);
    expect(data.loyerBanqueCents).toBe(832800);
    expect(data.vrCents).toBe(490140);
    expect(data.clubMarginPct).toBe(50);
  });
});

describe("importNewCount (règle des NOUVELLES, spec §3)", () => {
  it("laisse 2 NOUVELLES dès que 3 affaires sont importées", () => {
    expect(importNewCount(3)).toBe(2);
    expect(importNewCount(10)).toBe(2);
    expect(importNewCount(20)).toBe(2);
  });

  it("laisse 1 NOUVELLE sur 2, 0 en dessous (il faut une PRÊTE)", () => {
    expect(importNewCount(2)).toBe(1);
    expect(importNewCount(1)).toBe(0);
    expect(importNewCount(0)).toBe(0);
  });

  it("refuse un total absurde", () => {
    expect(() => importNewCount(-1)).toThrow();
    expect(() => importNewCount(2.5)).toThrow();
  });
});

describe("ADMIN_REGIONS (arbitrage D-G3 : régions administratives)", () => {
  it("liste les 13 régions de métropole", () => {
    expect(ADMIN_REGIONS.length).toBe(13);
    expect(ADMIN_REGIONS).toContain("Auvergne-Rhône-Alpes");
    expect(ADMIN_REGIONS).toContain("Nouvelle-Aquitaine");
    expect(ADMIN_REGIONS).toContain("Provence-Alpes-Côte d'Azur");
  });
});

// Brique G2 : tri et filtres région du stock (spec §5).
const STOCK = [
  { id: "a", name: "BGI", region: "Bourgogne-Franche-Comté", credibilityNote: 13 },
  { id: "b", name: "Lesbats", region: "Nouvelle-Aquitaine", credibilityNote: 18 },
  { id: "c", name: "PELISSON", region: "Auvergne-Rhône-Alpes", credibilityNote: 16 },
  { id: "d", name: "DUPUY", region: null, credibilityNote: 15 },
  { id: "e", name: "VOGEL", region: "Auvergne-Rhône-Alpes", credibilityNote: 15 },
  { id: "f", name: "Sans note", region: "Auvergne-Rhône-Alpes", credibilityNote: null },
];

describe("sortReadyDeals (région du club d'abord, puis note décroissante)", () => {
  it("met les affaires de la région du club en tête, par note décroissante", () => {
    const sorted = sortReadyDeals(STOCK, "Auvergne-Rhône-Alpes").map((d) => d.id);
    // AURA d'abord (16, puis 15, puis la sans-note), le reste par
    // note décroissante ensuite (18, 15, 13).
    expect(sorted).toEqual(["c", "e", "f", "b", "d", "a"]);
  });

  it("sans région de club, trie par note décroissante puis nom", () => {
    const sorted = sortReadyDeals(STOCK, null).map((d) => d.id);
    expect(sorted).toEqual(["b", "c", "d", "e", "a", "f"]);
  });

  it("ne mute pas la liste d'entrée", () => {
    const input = [STOCK[0]];
    sortReadyDeals(input, "Bourgogne-Franche-Comté");
    expect(input.length).toBe(1);
  });
});

describe("regionChips (filtres région, maquette BO-9 v2)", () => {
  it("construit Toutes + chip doré région du club + régions présentes + Autres", () => {
    const chips = regionChips(STOCK, "Auvergne-Rhône-Alpes");
    expect(chips.map((chip) => chip.key)).toEqual([
      "all",
      "club",
      "Auvergne-Rhône-Alpes",
      "Bourgogne-Franche-Comté",
      "Nouvelle-Aquitaine",
      "others",
    ]);
    expect(chips.find((chip) => chip.key === "club")?.gold).toBe(true);
    expect(chips.find((chip) => chip.key === "all")?.count).toBe(6);
    expect(chips.find((chip) => chip.key === "club")?.count).toBe(3);
    expect(chips.find((chip) => chip.key === "others")?.count).toBe(1);
  });

  it("sans région de club, pas de chip doré", () => {
    const chips = regionChips(STOCK, null);
    expect(chips.some((chip) => chip.gold)).toBe(false);
    expect(chips.map((chip) => chip.key)).not.toContain("club");
  });

  it("sans affaire à région inconnue, pas de chip Autres", () => {
    const chips = regionChips(
      STOCK.filter((deal) => deal.region !== null),
      null
    );
    expect(chips.map((chip) => chip.key)).not.toContain("others");
  });
});

describe("filterReadyDeals", () => {
  it("filtrer par région du club ne garde que les affaires de cette région", () => {
    const kept = filterReadyDeals(STOCK, "club", "Auvergne-Rhône-Alpes").map((d) => d.id);
    expect(kept).toEqual(["c", "e", "f"]);
  });

  it("Autres garde les affaires sans région", () => {
    const kept = filterReadyDeals(STOCK, "others", null).map((d) => d.id);
    expect(kept).toEqual(["d"]);
  });

  it("un filtre de région exact ne garde que cette région", () => {
    const kept = filterReadyDeals(STOCK, "Nouvelle-Aquitaine", null).map((d) => d.id);
    expect(kept).toEqual(["b"]);
  });

  it("chip région du club sans région définie : tout le stock", () => {
    expect(filterReadyDeals(STOCK, "club", null).length).toBe(6);
  });
});
