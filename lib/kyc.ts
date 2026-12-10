// Parcours KYC du joueur (C8, spec clubs v3.1 R-CLB-10 / D-CLB7) :
// module PUR de validation et de masquage de l'IBAN de simulation —
// aucune dépendance Prisma ni Next, testé par kyc.test.ts. Tant que
// le prestataire externe n'est pas branché, l'IBAN saisi ne quitte
// jamais la base du jeu : il sert de garantie pédagogique pour la
// fiche « identification bancaire » qui conditionne le mode actif.

// Normalisation de saisie : espaces supprimées, majuscules.
export function normaliserIban(raw: string): string {
  return raw.replace(/\s+/g, "").toUpperCase();
}

// IBAN de simulation bien formé : code pays à 2 lettres + 2 chiffres
// de contrôle + 10 à 30 caractères alphanumériques (le BBAN). La
// validation complète (clé de contrôle mod 97, existence réelle du
// compte) relève du prestataire externe du mode actif.
export function ibanValide(raw: string): boolean {
  const iban = normaliserIban(raw);
  return /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban);
}

// Masque d'affichage : seuls les 4 derniers caractères restent
// visibles — les coordonnées complètes ne remontent jamais à
// l'écran (paramètres FO-7, vitrine).
export function masqueIban(raw: string): string {
  const iban = normaliserIban(raw);
  if (iban.length < 5) {
    return "••••";
  }
  return "•••• " + iban.slice(-4);
}
