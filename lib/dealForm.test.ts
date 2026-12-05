// Tests du module pur du formulaire d'édition (brique G3, pop-up
// bloquante BO-10 v2) : validation des champs principaux, de la
// région administrative (spec §5) et du script d'événements E1-E3,
// plus les helpers de contexte (club + filtre région renvoyés dans
// les redirections). Tout est pur : aucune base de données.

import { describe, expect, it } from "vitest";

import {
  affairesHref,
  dealFormSchema,
  formContext,
  parseDealEvent,
  parseDealForm,
} from "./dealForm";

// Formulaire complet valide (valeurs de la maquette BO-10 v2 :
// PELISSON, crédit-bail 385 000 € HT, 60 mois).
function formValide(): FormData {
  const form = new FormData();
  form.set("name", "Scierie PELISSON — ligne d'écorçage");
  form.set("beneficiary", "Scierie PELISSON, Valence (26)");
  form.set("activityDescription", "Scierie familiale, 14 salariés.");
  form.set("assetDescription", "Écorceur rotatif + convoyeurs.");
  form.set("type", "CREDIT_BAIL");
  form.set("credibilityNote", "16");
  form.set("riskProfile", "A");
  form.set("amountEuros", "385000");
  form.set("expectedTriPercent", "11.8");
  form.set("durationMonths", "60");
  form.set("appearAtStep", "1");
  form.set("region", "Auvergne-Rhône-Alpes");
  form.set("isCoupDeCoeur", "on");
  form.set("ev1Anchor", "8");
  form.set("ev1Type", "SUCCES");
  form.set("ev1Label", "Mise en service nominale");
  form.set("ev1Transform", "INCREASE");
  form.set("ev1Param", "");
  form.set("ev2Anchor", "14");
  form.set("ev2Type", "RETARD");
  form.set("ev2Label", "Retard de livraison des convoyeurs AJP");
  form.set("ev2Transform", "DELAY");
  form.set("ev2Param", "2");
  // E3 laissé vide : aucun événement.
  form.set("ev3Anchor", "38");
  form.set("ev3Type", "");
  form.set("ev3Label", "");
  form.set("ev3Transform", "REDUCE");
  form.set("ev3Param", "20");
  return form;
}

describe("dealFormSchema (bornes de l'ancien éditeur, inchangées)", () => {
  it("accepte un calibrage complet", () => {
    const parsed = dealFormSchema.safeParse({
      name: "Coop Forez Bois Énergie",
      beneficiary: "Coop Forez, Forez (42)",
      activityDescription: "",
      assetDescription: "",
      type: "PRET_PARTICIPATIF",
      credibilityNote: 14,
      riskProfile: "B",
      amountEuros: 350000,
      expectedTriPercent: 6,
      durationMonths: 36,
      appearAtStep: 0,
    });
    expect(parsed.success).toBe(true);
  });

  it("refuse un nom trop court, une durée courte, une note hors /20", () => {
    expect(
      dealFormSchema.safeParse({
        name: "AB",
        beneficiary: "Bénéficiaire valide",
        activityDescription: "",
        assetDescription: "",
        type: "CAPITAL",
        credibilityNote: 14,
        riskProfile: "B",
        amountEuros: 500000,
        expectedTriPercent: 17,
        durationMonths: 60,
        appearAtStep: 0,
      }).success
    ).toBe(false);
    expect(
      dealFormSchema.safeParse({
        name: "Nom valide de l'affaire",
        beneficiary: "Bénéficiaire valide",
        activityDescription: "",
        assetDescription: "",
        type: "CAPITAL",
        credibilityNote: 21,
        riskProfile: "B",
        amountEuros: 500000,
        expectedTriPercent: 17,
        durationMonths: 60,
        appearAtStep: 0,
      }).success
    ).toBe(false);
    expect(
      dealFormSchema.safeParse({
        name: "Nom valide de l'affaire",
        beneficiary: "Bénéficiaire valide",
        activityDescription: "",
        assetDescription: "",
        type: "CAPITAL",
        credibilityNote: 14,
        riskProfile: "B",
        amountEuros: 500000,
        expectedTriPercent: 17,
        durationMonths: 6,
        appearAtStep: 0,
      }).success
    ).toBe(false);
  });
});

describe("parseDealForm (carte d'identité + calibrage + région + script)", () => {
  it("valide le formulaire complet et capture région, coup de cœur et script", () => {
    const parsed = parseDealForm(formValide());
    expect(parsed).not.toBeNull();
    expect(parsed?.input.name).toBe("Scierie PELISSON — ligne d'écorçage");
    expect(parsed?.input.type).toBe("CREDIT_BAIL");
    expect(parsed?.input.amountEuros).toBe(385000);
    expect(parsed?.input.appearAtStep).toBe(1);
    expect(parsed?.region).toBe("Auvergne-Rhône-Alpes");
    expect(parsed?.isCoupDeCoeur).toBe(true);
    // E1 (SUCCES, param vide → null) + E2 (RETARD, param 2) ; E3 vide ignoré.
    expect(parsed?.events.length).toBe(2);
    expect(parsed?.events[0]).toEqual({
      anchorMonth: 8,
      type: "SUCCES",
      label: "Mise en service nominale",
      transformation: "INCREASE",
      transformationParam: null,
    });
    expect(parsed?.events[1]?.transformationParam).toBe(2);
  });

  it("région vide = région inconnue (null), jamais une chaîne magique", () => {
    const form = formValide();
    form.set("region", "");
    expect(parseDealForm(form)?.region).toBeNull();
  });

  it("région inconnue = formulaire invalide (select contrôlé, spec §5)", () => {
    const form = formValide();
    form.set("region", "Région Inventée");
    expect(parseDealForm(form)).toBeNull();
  });

  it("montant manquant = invalide (la coercition de null donne 0)", () => {
    const form = formValide();
    form.delete("amountEuros");
    expect(parseDealForm(form)).toBeNull();
  });

  it("coup de cœur non coché = faux", () => {
    const form = formValide();
    form.delete("isCoupDeCoeur");
    expect(parseDealForm(form)?.isCoupDeCoeur).toBe(false);
  });

  it("un script entièrement vide ne bloque pas l'enregistrement", () => {
    const form = formValide();
    for (const index of [1, 2, 3]) {
      form.set(`ev${index}Type`, "");
      form.set(`ev${index}Label`, "");
    }
    const parsed = parseDealForm(form);
    expect(parsed).not.toBeNull();
    expect(parsed?.events).toEqual([]);
  });
});

describe("parseDealEvent", () => {
  it("ignore un événement sans libellé, même avec un type", () => {
    const form = formValide();
    expect(parseDealEvent(form, 3)).toBeNull();
  });

  it("refuse un type hors énumération", () => {
    const form = formValide();
    form.set("ev2Type", "MYSTÈRE");
    expect(parseDealEvent(form, 2)).toBeNull();
  });
});

describe("formContext / affairesHref (contexte club + filtre région)", () => {
  it("lit les champs cachés club et regionFilter", () => {
    const form = new FormData();
    form.set("club", "session-42");
    form.set("regionFilter", "club");
    expect(formContext(form)).toEqual({
      club: "session-42",
      region: "club",
    });
  });

  it("contexte absent = URL de la vue nue", () => {
    expect(formContext(new FormData())).toEqual({ club: "", region: "" });
    expect(affairesHref({ club: "", region: "" })).toBe(
      "/animation/affaires"
    );
  });

  it("préserve le club et le filtre région, « all » est le défaut omis", () => {
    expect(affairesHref({ club: "session-42", region: "all" })).toBe(
      "/animation/affaires?club=session-42"
    );
    expect(affairesHref({ club: "session-42", region: "club" })).toBe(
      "/animation/affaires?club=session-42&region=club"
    );
    expect(
      affairesHref({
        club: "session-42",
        region: "Provence-Alpes-Côte d'Azur",
      })
    ).toBe(
      "/animation/affaires?club=session-42&region=Provence-Alpes-C%C3%B4te+d%27Azur"
    );
  });
});
