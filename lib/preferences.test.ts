import { describe, expect, it } from "vitest";

import {
  DEFAULT_USER_PREFERENCES,
  parsePreferences,
  togglePreference,
} from "./preferences";

describe("parsePreferences (brique S8)", () => {
  it("rend les défauts sur une valeur absente ou mal formée", () => {
    expect(parsePreferences(null)).toEqual(DEFAULT_USER_PREFERENCES);
    expect(parsePreferences(undefined)).toEqual(DEFAULT_USER_PREFERENCES);
    expect(parsePreferences("noise")).toEqual(DEFAULT_USER_PREFERENCES);
    expect(parsePreferences({ orderEmails: "oui" })).toEqual(
      DEFAULT_USER_PREFERENCES
    );
  });

  it("lit des préférences valides telles quelles", () => {
    const prefs = {
      orderEmails: false,
      stepReports: true,
      screenReminders: false,
    };
    expect(parsePreferences(prefs)).toEqual(prefs);
  });
});

describe("togglePreference (brique S8)", () => {
  it("bascule une seule préférence sans toucher aux autres", () => {
    const next = togglePreference(DEFAULT_USER_PREFERENCES, "orderEmails");
    expect(next.orderEmails).toBe(false);
    expect(next.stepReports).toBe(true);
    expect(next.screenReminders).toBe(true);
  });

  it("ne mute pas l'objet d'origine", () => {
    const next = togglePreference(DEFAULT_USER_PREFERENCES, "stepReports");
    expect(DEFAULT_USER_PREFERENCES.stepReports).toBe(true);
    expect(next.stepReports).toBe(false);
  });
});
