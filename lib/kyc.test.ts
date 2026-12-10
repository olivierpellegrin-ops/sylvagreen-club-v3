import { describe, expect, it } from "vitest";

import { ibanValide, masqueIban, normaliserIban } from "./kyc";

describe("normaliserIban (brique C8)", () => {
  it("supprime les espaces et passe en majuscules", () => {
    expect(normaliserIban(" fr76 3000 4028 3712 0000 1234 567 ")).toBe(
      "FR7630004028371200001234567"
    );
  });
});

describe("ibanValide (brique C8)", () => {
  it("accepte un IBAN de simulation bien formé", () => {
    expect(ibanValide("FR76 3000 4028 3712 0000 1234 567")).toBe(true);
    expect(ibanValide("de89 3704 0044 0532 0130 00")).toBe(true);
  });

  it("refuse les valeurs mal formées", () => {
    expect(ibanValide("")).toBe(false);
    expect(ibanValide("FR76")).toBe(false);
    expect(ibanValide("1234 5678 9012 3456 78")).toBe(false);
    expect(ibanValide("fr7630004028371200001234567890123456")).toBe(false);
  });
});

describe("masqueIban (brique C8)", () => {
  it("ne laisse visibles que les 4 derniers caractères", () => {
    expect(masqueIban("FR76 3000 4028 3712 0000 1234 567")).toBe(
      "•••• 4567"
    );
  });

  it("masque entièrement une valeur trop courte", () => {
    expect(masqueIban("FR76")).toBe("••••");
  });
});
