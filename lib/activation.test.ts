import { describe, expect, it } from "vitest";

import {
  CODE_6_RE,
  deciderActivation,
  normaliserCodeActivation,
  type MembreExistant,
} from "./activation";

// Brique C10 — tests de la règle R-CLB-13 (éligibilité d'activation
// par code) et de la normalisation de saisie. Module pur : aucun
// accès base nécessaire.

const JOUEUR_19 = { id: "j1", email: "joueur19@example.fr", codeDept: "19" };
const JOUEUR_SANS_DEPT = {
  id: "j2",
  email: "joueur24@example.fr",
  codeDept: null,
};
const CLUB_19 = { id: "c1", codeDept: "19", nom: "Club SylvaGreen Corrèze" };
const CLUB_24 = { id: "c2", codeDept: "24", nom: "Club SylvaGreen Dordogne" };

function membre(statut: MembreExistant["statut"], principal: boolean): MembreExistant {
  return { statut, principal };
}

describe("normaliserCodeActivation", () => {
  it("trim et passe en majuscules", () => {
    expect(normaliserCodeActivation("  ab12cd ")).toBe("AB12CD");
  });

  it("retourne une chaîne vide sur null ou undefined", () => {
    expect(normaliserCodeActivation(null)).toBe("");
    expect(normaliserCodeActivation(undefined)).toBe("");
  });
});

describe("CODE_6_RE", () => {
  it("accepte 6 alphanumériques majuscules", () => {
    expect(CODE_6_RE.test("AB12CD")).toBe(true);
  });

  it("refuse les formats invalides", () => {
    expect(CODE_6_RE.test("AB12C")).toBe(false); // trop court
    expect(CODE_6_RE.test("AB12CDE")).toBe(false); // trop long
    expect(CODE_6_RE.test("AB12-D")).toBe(false); // tiret
  });
});

describe("deciderActivation — R-CLB-13", () => {
  it("club de son département : MEMBRE principal", () => {
    const r = deciderActivation(JOUEUR_19, CLUB_19, null);
    expect(r.resultat).toBe("MEMBRE");
    if (r.resultat === "MEMBRE") expect(r.principal).toBe(true);
  });

  it("club hors département sans invitation : REFUSE avec motif explicite", () => {
    const r = deciderActivation(JOUEUR_19, CLUB_24, null);
    expect(r.resultat).toBe("REFUSE");
    if (r.resultat === "REFUSE") expect(r.motif).toContain("hors de votre département");
  });

  it("département non renseigné : REFUSE avec consigne", () => {
    const r = deciderActivation(JOUEUR_SANS_DEPT, CLUB_19, null);
    expect(r.resultat).toBe("REFUSE");
    if (r.resultat === "REFUSE") expect(r.motif).toContain("département n'est pas renseigné");
  });

  it("membre INVITE : le code confirme, MEMBRE non principal", () => {
    const r = deciderActivation(JOUEUR_19, CLUB_24, membre("INVITE", false));
    expect(r.resultat).toBe("MEMBRE");
    if (r.resultat === "MEMBRE") expect(r.principal).toBe(false);
  });

  it("déjà ACTIF : idempotent, sans effet", () => {
    const r = deciderActivation(JOUEUR_19, CLUB_19, membre("ACTIF", true));
    expect(r.resultat).toBe("MEMBRE");
    if (r.resultat === "MEMBRE") expect(r.principal).toBe(true);
  });

  it("membre BLOQUE : REFUSE, seul SylvaGreen réactive (R-CLB-14)", () => {
    const r = deciderActivation(JOUEUR_19, CLUB_19, membre("BLOQUE", true));
    expect(r.resultat).toBe("REFUSE");
    if (r.resultat === "REFUSE") expect(r.motif).toContain("bloqué");
  });

  it("membre SORTI : REFUSE", () => {
    const r = deciderActivation(JOUEUR_19, CLUB_19, membre("SORTI", true));
    expect(r.resultat).toBe("REFUSE");
  });
});
