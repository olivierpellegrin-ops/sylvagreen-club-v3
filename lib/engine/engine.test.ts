import { describe, expect, it } from "vitest";

import { flowsInWindow, positionFlows, subscriberShareCents } from "./flows";
import { applyEvents } from "./transform";
import type { EngineDeal, EngineEntry } from "./types";

// Tests d'équivalence du moteur (brique S5, spec §4.2 : « tests
// d'équivalence sur les références Lesbats/BGI », réflexe simulateur
// industriel). Le moteur est pur : les fixtures reproduisent le
// calibrage du seed de démonstration. NB : les loyers du seed restent
// illustratifs ; le calibrage exact au modèle interne Lesbats
// (organisme ~3 %, client 4-4,5 %, marge partagée 50/50) sera posé
// avec les chiffres du montage Lesbats.

const D = 18; // pas de simulation par défaut du schéma (18 mois)

function creditBailEntries(): EngineEntry[] {
  const entries: EngineEntry[] = [];
  // Acomptes de fabrication 30/20/20/20/10 % d'un acompte de 72 000 €.
  const acomptes = [2_160_000, 1_440_000, 1_440_000, 1_440_000, 720_000];
  acomptes.forEach((amountCents, index) => {
    entries.push({
      monthIndex: index,
      phase: "ACOMPTE",
      label: `Acompte de fabrication (${[30, 20, 20, 20, 10][index]} %)`,
      amountCents,
    });
  });
  // Loyers d'avancement sur encours débloqué (mois 5 à 9).
  for (let month = 5; month < 10; month += 1) {
    entries.push({
      monthIndex: month,
      phase: "AVANCEMENT",
      label: "Loyer d'avancement sur encours débloqué",
      amountCents: 100_000,
    });
  }
  // 60 loyers pleins (mois 10 à 69).
  for (let month = 10; month < 70; month += 1) {
    entries.push({
      monthIndex: month,
      phase: "LOYER",
      label: "Loyer plein",
      amountCents: 265_700,
    });
  }
  // Option de cession (VR ≈ 1 % de la mise).
  entries.push({
    monthIndex: 70,
    phase: "VR",
    label: "Option de cession (VR ≈ 1 % de la mise)",
    amountCents: 144_000,
  });
  return entries;
}

// Lesbats (crédit-bail, seed de démonstration) : acompte 72 000 €,
// part d'un souscripteur 7 200 € (10 %), présente dès T0.
const lesbats: EngineDeal = {
  id: "lesbats",
  targetAmountCents: 7_200_000,
  partPerSubscriberCents: 720_000,
  appearAtStep: 0,
};

// BGI (capital, seed de démonstration) : levée 500 000 €, part d'un
// souscripteur 50 000 €, sortie au TRI annoncé au mois 84.
const bgi: EngineDeal = {
  id: "bgi",
  targetAmountCents: 50_000_000,
  partPerSubscriberCents: 5_000_000,
  appearAtStep: 0,
};

const bgiEntries: EngineEntry[] = [
  {
    monthIndex: 0,
    phase: "ACOMPTE",
    label: "Souscription de capital",
    amountCents: 50_000_000,
  },
  {
    monthIndex: 84,
    phase: "SORTIE",
    label: "Sortie de la participation au TRI annoncé (17 %)",
    amountCents: 141_310_000,
  },
];

function sum(flows: { amountCents: number; direction: number }[]): number {
  return flows.reduce((total, flow) => total + flow.direction * flow.amountCents, 0);
}

describe("part de souscripteur", () => {
  it("vaut 10 % de chaque échéance Lesbats (arrondi exact en centimes)", () => {
    expect(subscriberShareCents(2_160_000, lesbats)).toBe(216_000);
    expect(subscriberShareCents(265_700, lesbats)).toBe(26_570);
    expect(subscriberShareCents(144_000, lesbats)).toBe(14_400);
  });

  it("vaut 10 % de la levée et de la sortie BGI", () => {
    expect(subscriberShareCents(50_000_000, bgi)).toBe(5_000_000);
    expect(subscriberShareCents(141_310_000, bgi)).toBe(14_131_000);
  });

  it("arrondit au centime le plus proche", () => {
    expect(subscriberShareCents(100, { targetAmountCents: 300, partPerSubscriberCents: 100 })).toBe(33);
  });

  it("reste à zéro si le calibrage de l'affaire est invalide", () => {
    expect(subscriberShareCents(500, { targetAmountCents: 0, partPerSubscriberCents: 100 })).toBe(0);
    expect(subscriberShareCents(500, { targetAmountCents: 100, partPerSubscriberCents: 0 })).toBe(0);
  });
});

describe("Règle S10a : part en pourcentage de l'affaire", () => {
  const base = positionFlows(lesbats, creditBailEntries(), [], D, 0);

  it("double tous les flux pour une part de 20 % (shareCents = 2 parts)", () => {
    // Une part = 10 % de l'affaire (720 000 cents de souscription).
    const doubled = positionFlows(
      lesbats,
      creditBailEntries(),
      [],
      D,
      0,
      1_440_000
    );
    expect(doubled).toHaveLength(base.length);
    const baseSum = base.reduce((sum, f) => sum + f.amountCents * f.direction, 0);
    const doubledSum = doubled.reduce((sum, f) => sum + f.amountCents * f.direction, 0);
    expect(doubledSum).toBe(2 * baseSum);
  });

  it("une part de 100 % emporte l'affaire entière (souscription = acompte complet)", () => {
    const full = positionFlows(
      lesbats,
      creditBailEntries(),
      [],
      D,
      0,
      7_200_000
    );
    const acomptes = full.filter((flow) => flow.phase === "ACOMPTE");
    expect(acomptes.reduce((sum, f) => sum + f.amountCents, 0)).toBe(7_200_000);
  });

  it("retombe sur la part fixe de l'affaire quand shareCents est omis", () => {
    const omitted = positionFlows(lesbats, creditBailEntries(), [], D, 0);
    expect(omitted).toEqual(base);
  });
});

describe("Lesbats nominal (référence crédit-bail)", () => {
  const flows = positionFlows(lesbats, creditBailEntries(), [], D, 0);

  it("produit les 71 échéances du montage, du mois 0 au mois 70", () => {
    expect(flows).toHaveLength(71);
    expect(flows[0].month).toBe(0);
    expect(flows[flows.length - 1].month).toBe(70);
  });

  it("décaisse l'acompte du joueur : 7 200,00 € étalés sur 5 mois", () => {
    const acomptes = flows.filter((flow) => flow.phase === "ACOMPTE");
    expect(acomptes).toHaveLength(5);
    expect(sum(acomptes)).toBe(-720_000);
    expect(acomptes.every((flow) => flow.direction === -1)).toBe(true);
  });

  it("encaisse avancement, loyers pleins et VR pour 9 386,00 € net", () => {
    const encaissements = flows.filter((flow) => flow.direction === 1);
    // 5 × 10,00 € d'avancement + 60 × 265,70 € de loyers + 144,00 € de VR
    expect(sum(encaissements.filter((f) => f.phase === "AVANCEMENT"))).toBe(50_000);
    expect(sum(encaissements.filter((f) => f.phase === "LOYER"))).toBe(1_594_200);
    expect(sum(encaissements.filter((f) => f.phase === "VR"))).toBe(14_400);
    expect(sum(flows)).toBe(938_600);
  });

  it("fenêtre T0 [0, 18[ : acomptes, avancement et les 8 premiers loyers (18 échéances)", () => {
    const window0 = flowsInWindow(flows, 0, D);
    // Fabrication ≈ 10 mois (5 acomptes + 5 avancement), puis loyers
    // dès le mois 10 : T0 encaisse déjà 8 loyers.
    expect(window0).toHaveLength(18);
    expect(window0.filter((flow) => flow.phase === "ACOMPTE")).toHaveLength(5);
    expect(window0.filter((flow) => flow.phase === "AVANCEMENT")).toHaveLength(5);
    expect(window0.filter((flow) => flow.phase === "LOYER")).toHaveLength(8);
    expect(sum(window0)).toBe(-720_000 + 50_000 + 8 * 26_570);
    const window1 = flowsInWindow(flows, D, 2 * D);
    expect(window1.every((flow) => flow.phase === "LOYER")).toBe(true);
    expect(window1).toHaveLength(D);
  });

  it("respecte les bornes de fenêtre (mois 18 dans T1, pas dans T0)", () => {
    expect(flowsInWindow(flows, 0, D).some((flow) => flow.month === 18)).toBe(false);
    expect(flowsInWindow(flows, D, 2 * D).some((flow) => flow.month === 18)).toBe(true);
  });
});

describe("garde de prise de position", () => {
  // Passe S10l : la souscription d'un entrant tardif reste due —
  // les acomptes échus avant son entrée sont rebookés au mois
  // d'entrée ; seuls les encaissements échus sont perdus.
  it("un joueur entré à T1 paie ses acomptes à son entrée et ne touche pas les encaissements échus", () => {
    const flows = positionFlows(lesbats, creditBailEntries(), [], D, 1);
    const acomptes = flows.filter((flow) => flow.phase === "ACOMPTE");
    expect(acomptes.length).toBe(5);
    for (const flow of acomptes) {
      expect(flow.month).toBe(18);
      expect(flow.direction).toBe(-1);
    }
    expect(flows.some((flow) => flow.phase === "AVANCEMENT")).toBe(false);
    const loyers = flows.filter((flow) => flow.phase === "LOYER");
    expect(loyers.length).toBeGreaterThan(0);
    for (const flow of loyers) {
      expect(flow.month).toBeGreaterThanOrEqual(18);
    }
  });
});

describe("BGI (référence capital)", () => {
  const flows = positionFlows(bgi, bgiEntries, [], D, 0);

  it("débite la souscription au mois 0 et verse la sortie au mois 84", () => {
    expect(flows).toHaveLength(2);
    expect(flows[0]).toMatchObject({ month: 0, direction: -1, amountCents: 5_000_000 });
    expect(flows[1]).toMatchObject({ month: 84, direction: 1, amountCents: 14_131_000 });
  });

  it("sort un gain net de 91 310,00 € par souscripteur sur la partie", () => {
    expect(sum(flows)).toBe(9_131_000);
  });

  it("place la sortie dans la fenêtre du jalon T4 [72, 90[", () => {
    expect(flowsInWindow(flows, 4 * D, 5 * D)).toHaveLength(1);
    expect(flowsInWindow(flows, 0, 4 * D)).toHaveLength(1);
  });
});

describe("événements = transformations d'échéancier (couche 2)", () => {
  const entries = creditBailEntries();

  it("DELAY 2 mois (retard Lesbats, ancre 8) : rien avant l'ancre, tout décalé après", () => {
    const transformed = applyEvents(entries, [
      { anchorMonth: 8, transformation: "DELAY", transformationParam: 2 },
    ]);
    expect(transformed).toHaveLength(entries.length);
    expect(transformed.some((entry) => entry.monthIndex === 8 || entry.monthIndex === 9)).toBe(false);
    expect(transformed.some((entry) => entry.monthIndex === 72 && entry.phase === "VR")).toBe(true);
    // Les acomptes (mois 0-4) et l'avancement des mois 5-7 ne bougent pas.
    expect(transformed.filter((entry) => entry.monthIndex <= 7)).toHaveLength(8);
  });

  it("SUSPEND 3 mois (ancre 10) : les loyers suspendus passent la fenêtre, la suite est inchangée", () => {
    const transformed = applyEvents(entries, [
      { anchorMonth: 10, transformation: "SUSPEND", transformationParam: 3 },
    ]);
    expect(transformed.some((entry) => entry.monthIndex === 10)).toBe(false);
    expect(transformed.some((entry) => entry.monthIndex === 11)).toBe(false);
    expect(transformed.some((entry) => entry.monthIndex === 12)).toBe(false);
    // Au mois 13 : le loyer d'origine ET le loyer suspendu reporté du mois 10.
    expect(transformed.filter((entry) => entry.monthIndex === 13 && entry.phase === "LOYER")).toHaveLength(2);
    expect(transformed.some((entry) => entry.monthIndex === 70 && entry.phase === "VR")).toBe(true);
    expect(transformed).toHaveLength(entries.length);
  });

  it("REDUCE 20 % (ancre 60) : les montants baissent après l'ancre, pas avant", () => {
    const transformed = applyEvents(entries, [
      { anchorMonth: 60, transformation: "REDUCE", transformationParam: 20 },
    ]);
    const loyer55 = transformed.find((entry) => entry.monthIndex === 55);
    const loyer60 = transformed.find((entry) => entry.monthIndex === 60);
    expect(loyer55?.amountCents).toBe(265_700);
    expect(loyer60?.amountCents).toBe(212_560);
    expect(transformed.find((entry) => entry.monthIndex === 70)?.amountCents).toBe(115_200);
  });

  it("INCREASE 10 % (ancre 30) : les montants montent après l'ancre", () => {
    const transformed = applyEvents(entries, [
      { anchorMonth: 30, transformation: "INCREASE", transformationParam: 10 },
    ]);
    expect(transformed.find((entry) => entry.monthIndex === 29)?.amountCents).toBe(265_700);
    expect(transformed.find((entry) => entry.monthIndex === 30)?.amountCents).toBe(292_270);
  });

  it("CLOSE (ancre 30) : l'échéancier est tronqué, plus rien n'est versé après", () => {
    const transformed = applyEvents(entries, [
      { anchorMonth: 30, transformation: "CLOSE", transformationParam: null },
    ]);
    expect(transformed).toHaveLength(30);
    expect(transformed[transformed.length - 1].monthIndex).toBe(29);
    expect(transformed.some((entry) => entry.phase === "VR")).toBe(false);
  });

  it("cumule plusieurs transformations dans l'ordre des ancres", () => {
    const transformed = applyEvents(entries, [
      { anchorMonth: 8, transformation: "DELAY", transformationParam: 2 },
      { anchorMonth: 30, transformation: "REDUCE", transformationParam: 50 },
    ]);
    // VR décalée en 72 puis réduite de moitié.
    expect(transformed.find((entry) => entry.monthIndex === 72)?.amountCents).toBe(72_000);
    // Le loyer du mois 12 (décalé) a échappé à la réduction ancrée à 30.
    expect(transformed.find((entry) => entry.monthIndex === 12 && entry.phase === "LOYER")?.amountCents).toBe(265_700);
    expect(transformed.find((entry) => entry.monthIndex === 32 && entry.phase === "LOYER")?.amountCents).toBe(132_850);
  });
});

describe("complément d'une étape ultérieure (passe S10n : trace du journal)", () => {
  // Retour d'Olivier (01/12) : « tu as compté deux fois 40 000 » dans
  // une complétion — la trace du journal ne doit JAMAIS débiter plus
  // que la souscription totale de la position. Le journal étant
  // réécrit depuis l'origine à chaque validation (lib/simulation.ts)
  // avec la souscription FINALE de la position, l'acompte d'origine
  // et le complément ne font qu'un : le joueur a versé l'acompte
  // d'origine au jalon de prise, puis le complément au jalon courant,
  // et le journal totalise exactement la souscription finale.
  const journalSubscription = (
    flows: ReturnType<typeof positionFlows>
  ): number =>
    flows
      .filter((flow) => flow.direction < 0)
      .reduce((total, flow) => total + flow.amountCents, 0);

  it("une position BGI complétée à un jalon ultérieur n'est débitée qu'une seule fois", () => {
    // Prise d'origine : 40 % de la levée BGI (200 000 €).
    const originShare = 20_000_000; // 40 % de la levée
    const originFlows = positionFlows(bgi, bgiEntries, [], D, 0, originShare);
    expect(journalSubscription(originFlows)).toBe(originShare);
    expect(originFlows.filter((flow) => flow.direction < 0)).toHaveLength(1);

    // Complément au jalon T2 : la position monte à 100 % — le joueur
    // ne paie que le complément (60 % de la levée), jamais un second
    // abonnement complet.
    const fullShare = 50_000_000; // 100 % de la levée
    const finalFlows = positionFlows(bgi, bgiEntries, [], D, 0, fullShare);
    expect(journalSubscription(finalFlows)).toBe(fullShare);
    // Une seule écriture de souscription (mois 0) : le complément ne
    // crée pas de seconde écriture débitrice.
    const debits = finalFlows.filter((flow) => flow.direction < 0);
    expect(debits).toHaveLength(1);
    expect(debits[0].month).toBe(0);
    // Identité du journal : acompte d'origine + complément versé =
    // souscription finale du journal, pas le double.
    const complement = fullShare - originShare;
    expect(originShare + complement).toBe(journalSubscription(finalFlows));
  });

  it("une position crédit-bail d'un jalon antérieur complétée garde ses acomptes rebookés à l'entrée, sans doublon", () => {
    // Entrée tardive à T1 sur Lesbats (acomptes échus rebookés au
    // mois 18, moteur S10l), puis complément à T3.
    const originShare = 1_440_000; // 20 % de l'acompte
    const originFlows = positionFlows(lesbats, creditBailEntries(), [], D, 1, originShare);
    expect(journalSubscription(originFlows)).toBe(originShare);
    for (const flow of originFlows.filter((f) => f.phase === "ACOMPTE")) {
      expect(flow.month).toBe(18);
    }

    // Complément à T3 : la position double (40 %) — le journal est
    // réécrit depuis l'origine avec le jalon de prise d'origine
    // conservé : les acomptes restent rebookés au mois 18 et le
    // total débité vaut exactement la nouvelle souscription.
    const finalShare = 2_880_000; // 40 % de l'acompte
    const finalFlows = positionFlows(lesbats, creditBailEntries(), [], D, 1, finalShare);
    expect(journalSubscription(finalFlows)).toBe(finalShare);
    const acomptes = finalFlows.filter((f) => f.phase === "ACOMPTE");
    expect(acomptes).toHaveLength(5);
    for (const flow of acomptes) {
      expect(flow.month).toBe(18);
      expect(flow.direction).toBe(-1);
    }
  });
});
