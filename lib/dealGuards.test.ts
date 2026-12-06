// Tests de la machine d'états des affaires (brique G4, spec §4) :
// gardes R1 (pas d'édition, pas de simulation), R4 (engagée =
// lecture seule), clôture forcée et réouverture. Le scénario de fin
// de fichier déroule TOUTE la machine d'une affaire, du push Zoho à
// sa clôture. Tout est pur : aucune base de données.

import { describe, expect, it } from "vitest";

import {
  canForceCloseDeal,
  canReopenDeal,
  canSimulateReadyDeal,
  isDealEditable,
} from "./dealGuards";

describe("canSimulateReadyDeal (garde R1 : pas d'édition, pas de simulation)", () => {
  it("une NOUVELLE n'est jamais simulable", () => {
    expect(canSimulateReadyDeal("NEW")).toBe(false);
  });

  it("seule une PRÊTE est simulable", () => {
    expect(canSimulateReadyDeal("READY")).toBe(true);
  });

  it("un statut inconnu ou vide ne passe pas la garde", () => {
    expect(canSimulateReadyDeal("")).toBe(false);
    expect(canSimulateReadyDeal("ready")).toBe(false);
    expect(canSimulateReadyDeal("SIMULATED")).toBe(false);
  });
});

describe("isDealEditable (garde R4 : engagée = lecture seule)", () => {
  it("une affaire PROGRAMMÉE reste éditable (pas encore apparue)", () => {
    expect(isDealEditable("PROGRAMMED", 0, 0)).toBe(true);
    expect(isDealEditable("PROGRAMMED", 3, 7)).toBe(true);
  });

  it("une affaire OUVERTE sans position ni écriture reste éditable (retour 04/12)", () => {
    expect(isDealEditable("OPEN", 0, 0)).toBe(true);
  });

  it("dès qu'un joueur a souscrit ou qu'une écriture existe : lecture seule", () => {
    expect(isDealEditable("OPEN", 1, 0)).toBe(false);
    expect(isDealEditable("OPEN", 0, 1)).toBe(false);
    expect(isDealEditable("OPEN", 2, 5)).toBe(false);
  });

  it("une affaire close ou perdue ne se réédite jamais", () => {
    expect(isDealEditable("CLOSED", 0, 0)).toBe(false);
    expect(isDealEditable("LOST", 0, 0)).toBe(false);
    expect(isDealEditable("CLOSED", 3, 5)).toBe(false);
  });
});

describe("canForceCloseDeal (clôture forcée)", () => {
  it("seule une affaire OUVERTE se boucle", () => {
    expect(canForceCloseDeal("OPEN")).toBe(true);
    expect(canForceCloseDeal("PROGRAMMED")).toBe(false);
    expect(canForceCloseDeal("CLOSED")).toBe(false);
    expect(canForceCloseDeal("LOST")).toBe(false);
  });
});

describe("canReopenDeal (réouverture d'une clôture forcée)", () => {
  it("une affaire close sous 100 % se rouvre", () => {
    expect(canReopenDeal("CLOSED", 400_000, 1_000_000)).toBe(true);
  });

  it("une affaire close à 100 % ne se rouvre pas (règle du moteur)", () => {
    expect(canReopenDeal("CLOSED", 1_000_000, 1_000_000)).toBe(false);
    expect(canReopenDeal("CLOSED", 1_200_000, 1_000_000)).toBe(false);
  });

  it("seule une affaire close se rouvre", () => {
    expect(canReopenDeal("OPEN", 400_000, 1_000_000)).toBe(false);
    expect(canReopenDeal("PROGRAMMED", 0, 1_000_000)).toBe(false);
  });
});

describe("scénario complet : la machine d'états d'une affaire (spec §4)", () => {
  it("déroule du push Zoho à la clôture forcée, puis la réouverture", () => {
    // 1. Push Zoho (ou import d'essai) : l'affaire arrive NOUVELLE.
    //    R1 : pas d'édition, pas de simulation.
    let readyStatus = "NEW";
    expect(canSimulateReadyDeal(readyStatus)).toBe(false);

    // 2. Enregistrement depuis la pop-up d'édition (seul chemin,
    //    R2) : l'échéancier se génère, l'affaire devient PRÊTE.
    readyStatus = "READY";
    expect(canSimulateReadyDeal(readyStatus)).toBe(true);

    // 3. « Simuler dans ce club » : copie Deal créée, PROGRAMMÉE
    //    (aucun joueur n'a encore vu l'affaire). Elle reste
    //    éditable, l'animateur peut corriger le calibrage.
    let dealStatus = "PROGRAMMED";
    let positions = 0;
    let ecritures = 0;
    expect(isDealEditable(dealStatus, positions, ecritures)).toBe(true);

    // 4. L'affaire apparaît au catalogue (jalon validé) : OUVERTE.
    //    Toujours aucune souscription : éditable.
    dealStatus = "OPEN";
    expect(isDealEditable(dealStatus, positions, ecritures)).toBe(true);

    // 5. Deux joueurs souscrivent : R4 verrou, le journal fait foi.
    //    La clôture forcée reste possible.
    positions = 2;
    ecritures = 2;
    expect(isDealEditable(dealStatus, positions, ecritures)).toBe(false);
    expect(canForceCloseDeal(dealStatus)).toBe(true);

    // 6. L'animateur force la clôture à 40 % : plus de souscription,
    //    les positions gardent leurs droits. Sous 100 %, la place
    //    peut être remise en jeu.
    dealStatus = "CLOSED";
    const souscrit = 400_000;
    const cible = 1_000_000;
    expect(canForceCloseDeal(dealStatus)).toBe(false);
    expect(canReopenDeal(dealStatus, souscrit, cible)).toBe(true);

    // 7. Réouverture : les joueurs peuvent à nouveau compléter.
    dealStatus = "OPEN";
    expect(canReopenDeal(dealStatus, souscrit, cible)).toBe(false);
    expect(canForceCloseDeal(dealStatus)).toBe(true);

    // 8. La ReadyDeal d'origine, elle, est restée PRÊTE au stock :
    //    réutilisable dans un autre club (une copie par session).
    expect(canSimulateReadyDeal(readyStatus)).toBe(true);
  });
});
