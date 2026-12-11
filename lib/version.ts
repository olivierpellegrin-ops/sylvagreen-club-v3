// Version du simulateur SylvaGreen Club (règle du 02/12 : on doit
// savoir avec quel programme on tourne, v1 « club local » vs v2
// « simulation en ligne »). Affichée dans le bandeau du back-office
// et dans les paramètres FO-7. Tenir synchron avec la version de
// package.json (bumpés ensemble à chaque release).

export const APP_VERSION = "3.10.0";

// Édition du programme : v1 « club local » (laptop serveur + Wi-Fi,
// repo sylvagreen-club), v2 « simulation en ligne » (Vercel + Neon,
// couche temps réel SSE, repo sylvagreen-club-v2, prod gelée
// v2.0-online), v3 « mode actif » (repo sylvagreen-club-v3) : la
// même simulation en ligne, amorce du mode actif — stock tampon
// d'affaires prêtes à simuler alimenté par le back-office
// « Affaires Zoho » (chantier affaires, briques G1→G5).
export const APP_EDITION = "mode actif";

export function appVersionLabel(): string {
  return `v${APP_VERSION} · ${APP_EDITION}`;
}
