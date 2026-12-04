import { describe, expect, it } from "vitest";

import {
  maxSubscribers,
  summarizeFlows,
  timelineSegments,
} from "./projection";
import type { EngineEntry, EngineEvent, EngineFlow } from "./types";

// Tests de la brique S6 (passation d'ordre) : les valeurs affichées à
// l'écran d'ordre FO-3 et au ruban FO-2 viennent des mêmes fonctions
// que la fiche et le panier — cohérence des chiffres (spec §6.4).

// Échéancier de crédit-bail au calibrage du seed (Lesbats) :
// 5 acomptes 30/20/20/20/10, 5 loyers d'avancement, 60 loyers
// pleins, VR au mois 70.
function lesbatsEntries(): EngineEntry[] {
  const entries: EngineEntry[] = [
    { monthIndex: 0, phase: "ACOMPTE", amountCents: 2_160_000 },
    { monthIndex: 1, phase: "ACOMPTE", amountCents: 1_440_000 },
    { monthIndex: 2, phase: "ACOMPTE", amountCents: 1_440_000 },
    { monthIndex: 3, phase: "ACOMPTE", amountCents: 1_440_000 },
    { monthIndex: 4, phase: "ACOMPTE", amountCents: 720_000 },
  ];
  for (let month = 5; month < 10; month++) {
    entries.push({ monthIndex: month, phase: "AVANCEMENT", amountCents: 100_000 });
  }
  for (let month = 10; month < 70; month++) {
    entries.push({ monthIndex: month, phase: "LOYER", amountCents: 265_700 });
  }
  entries.push({ monthIndex: 70, phase: "VR", amountCents: 144_000 });
  return entries;
}

// Flux de souscripteur d'une part de 10 % de l'acompte (7 200 €),
// pris à l'étape T0 : chaque acompte décaissé, chaque encaissement
// au dixième, en mois absolus (origine de l'affaire à T0).
function lesbatsFlows(): EngineFlow[] {
  const flows: EngineFlow[] = [
    { month: 0, phase: "ACOMPTE", amountCents: 216_000, direction: -1, label: "acompte 30" },
    { month: 1, phase: "ACOMPTE", amountCents: 144_000, direction: -1, label: "acompte 20" },
    { month: 2, phase: "ACOMPTE", amountCents: 144_000, direction: -1, label: "acompte 20" },
    { month: 3, phase: "ACOMPTE", amountCents: 144_000, direction: -1, label: "acompte 20" },
    { month: 4, phase: "ACOMPTE", amountCents: 72_000, direction: -1, label: "acompte 10" },
  ];
  for (let month = 5; month < 10; month++) {
    flows.push({
      month,
      phase: "AVANCEMENT",
      amountCents: 10_000,
      direction: 1,
      label: "avancement",
    });
  }
  for (let month = 10; month < 70; month++) {
    flows.push({
      month,
      phase: "LOYER",
      amountCents: 26_570,
      direction: 1,
      label: "loyer",
    });
  }
  flows.push({ month: 70, phase: "VR", amountCents: 14_400, direction: 1, label: "VR" });
  return flows;
}

describe("summarizeFlows", () => {
  it("résume une part de crédit-bail : souscriptions, encaissements, gain, sortie", () => {
    const summary = summarizeFlows(lesbatsFlows());

    expect(summary.subscriptionCents).toBe(720_000);
    // 5 avancements + 60 loyers + VR.
    expect(summary.encaissementsCents).toBe(
      5 * 10_000 + 60 * 26_570 + 14_400
    );
    expect(summary.gainCents).toBe(
      5 * 10_000 + 60 * 26_570 + 14_400 - 720_000
    );
    expect(summary.lastFlowMonth).toBe(70);
  });

  it("renvoie un récapitulatif vide sans flux", () => {
    const summary = summarizeFlows([]);

    expect(summary.subscriptionCents).toBe(0);
    expect(summary.encaissementsCents).toBe(0);
    expect(summary.gainCents).toBe(0);
    expect(summary.lastFlowMonth).toBeNull();
  });

  it("distingue décaissements et encaissements dans le désordre", () => {
    const summary = summarizeFlows([
      { month: 12, phase: "LOYER", amountCents: 10_000, direction: 1, label: "loyer" },
      { month: 0, phase: "ACOMPTE", amountCents: 30_000, direction: -1, label: "acompte" },
      { month: 40, phase: "VR", amountCents: 5_000, direction: 1, label: "VR" },
    ]);

    expect(summary.subscriptionCents).toBe(30_000);
    expect(summary.encaissementsCents).toBe(15_000);
    expect(summary.gainCents).toBe(-15_000);
    expect(summary.lastFlowMonth).toBe(40);
  });
});

describe("timelineSegments", () => {
  it("regarpe l'échéancier par phase dans l'ordre chronologique", () => {
    const segments = timelineSegments(lesbatsEntries(), []);

    expect(segments.map((segment) => segment.phase)).toEqual([
      "ACOMPTE",
      "AVANCEMENT",
      "LOYER",
      "VR",
    ]);
    expect(segments[0].startMonth).toBe(0);
    expect(segments[0].endMonth).toBe(5);
    expect(segments[0].entryCount).toBe(5);
    expect(segments[2].entryCount).toBe(60);
    expect(segments[3].startMonth).toBe(70);
  });

  it("applique uniquement les événements qu'on lui passe (le filtrage des événements révélés appartient à l'appelant)", () => {
    const delayed: EngineEvent[] = [
      {
        anchorMonth: 8,
        transformation: "DELAY",
        transformationParam: 2,
        type: "RETARD",
      },
    ];

    const shifted = timelineSegments(lesbatsEntries(), delayed);
    expect(shifted.find((segment) => segment.phase === "LOYER")?.startMonth).toBe(12);
    expect(shifted.find((segment) => segment.phase === "VR")?.startMonth).toBe(72);

    // Sans événement : le ruban affiche l'échéancier contractuel intact
    // (les aléas non révélés ne décalent rien à l'écran).
    const intact = timelineSegments(lesbatsEntries(), []);
    expect(intact.find((segment) => segment.phase === "LOYER")?.startMonth).toBe(10);
    expect(intact.find((segment) => segment.phase === "VR")?.startMonth).toBe(70);
  });

  it("renvoie une timeline vide pour une affaire sans échéancier", () => {
    expect(timelineSegments([], [])).toEqual([]);
  });
});

describe("maxSubscribers", () => {
  it("calcule le nombre de parts de l'acompte et de la levée", () => {
    // Lesbats : acompte de 72 000 €, part de 10 % = 7 200 €.
    expect(maxSubscribers(7_200_000, 720_000)).toBe(10);
    // BGI : levée de 500 000 €, part de 50 000 €.
    expect(maxSubscribers(50_000_000, 5_000_000)).toBe(10);
  });

  it("défend les calibrages dégénérés", () => {
    expect(maxSubscribers(7_200_000, 0)).toBe(1);
    expect(maxSubscribers(0, 720_000)).toBe(1);
  });
});
