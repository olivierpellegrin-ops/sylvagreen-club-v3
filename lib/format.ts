// Formatage des montants et pourcentages du front-office joueur (S4).

export function euros(cents: number, decimals = 0): string {
  return new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(cents / 100);
}

export function percent(value: number): string {
  return (
    new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 }).format(
      value
    ) + " %"
  );
}
