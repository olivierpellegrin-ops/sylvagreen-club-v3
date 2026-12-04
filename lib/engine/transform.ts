import type { EngineEntry, EngineEvent } from "./types";

// Transformation d'un échéancier par les événements révélés (couche 2,
// spec §4.2) : un événement ne s'exprime JAMAIS comme un chiffre brut,
// toujours comme une transformation de l'échéancier, ce qui garantit
// la cohérence des flux. Les événements sont appliqués dans l'ordre de
// leur ancre et se cumulent.
//
// - DELAY (param = mois) : décale d'autant tout ce qui suit l'ancre
//   (retard de livraison : avancement, loyers et VR glissent).
// - SUSPEND (param = mois) : suspend les échéances de la fenêtre
//   [ancre, ancre + param) — elles sont repoussées au-delà, la suite
//   de l'échéancier reste à sa place.
// - REDUCE (param = %) : réduit les montants à partir de l'ancre.
// - INCREASE (param = %) : augmente les montants à partir de l'ancre.
// - CLOSE : clôture l'affaire à l'ancre — plus aucune échéance au-delà
//   (défaut avec reprise du matériel, cession de participation).

export function applyEvents(
  entries: readonly EngineEntry[],
  events: readonly EngineEvent[]
): EngineEntry[] {
  let current: EngineEntry[] = entries.map((entry) => ({ ...entry }));
  const ordered = [...events].sort((a, b) => a.anchorMonth - b.anchorMonth);

  for (const event of ordered) {
    const param = event.transformationParam ?? 0;
    switch (event.transformation) {
      case "DELAY":
        current = current.map((entry) =>
          entry.monthIndex >= event.anchorMonth
            ? { ...entry, monthIndex: entry.monthIndex + param }
            : entry
        );
        break;
      case "SUSPEND":
        current = current.map((entry) =>
          entry.monthIndex >= event.anchorMonth &&
          entry.monthIndex < event.anchorMonth + param
            ? { ...entry, monthIndex: entry.monthIndex + param }
            : entry
        );
        break;
      case "REDUCE":
        current = current.map((entry) =>
          entry.monthIndex >= event.anchorMonth
            ? {
                ...entry,
                amountCents: Math.round(
                  (entry.amountCents * (100 - param)) / 100
                ),
              }
            : entry
        );
        break;
      case "INCREASE":
        current = current.map((entry) =>
          entry.monthIndex >= event.anchorMonth
            ? {
                ...entry,
                amountCents: Math.round(
                  (entry.amountCents * (100 + param)) / 100
                ),
              }
            : entry
        );
        break;
      case "CLOSE":
        current = current.filter(
          (entry) => entry.monthIndex < event.anchorMonth
        );
        break;
    }
  }

  return current.sort((a, b) => a.monthIndex - b.monthIndex);
}
