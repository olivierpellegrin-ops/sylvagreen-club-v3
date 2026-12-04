// Version du simulateur SylvaGreen Club (règle du 02/12 : on doit
// savoir avec quel programme on tourne, v1 « club local » vs v2
// « simulation en ligne »). Affichée dans le bandeau du back-office
// et dans les paramètres FO-7. Tenir synchron avec la version de
// package.json (bumpés ensemble à chaque release).

export const APP_VERSION = "2.0.0";

// Édition du programme : v1 « club local » (laptop serveur + Wi-Fi,
// repo sylvagreen-club), v2 « simulation en ligne » (Vercel + Neon,
// couche temps réel SSE, ce repo).
export const APP_EDITION = "simulation en ligne";

export function appVersionLabel(): string {
  return `v${APP_VERSION} · ${APP_EDITION}`;
}
