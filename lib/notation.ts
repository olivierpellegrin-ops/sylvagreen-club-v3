// Décomposition de la note de crédibilité /20 (retour Olivier
// 06/12) : à droite de la note, dans la pop-up d'édition, un bouton
// ouvre le tableau des critères de notation de l'affaire, en
// lecture seule. À terme, la due diligence du back-office
// « Affaires » (chantier 1) préremplira chaque critère ; en
// attendant, la décomposition est générée automatiquement de façon
// DÉTERMINISTE (même affaire + même note = même tableau, sans
// stockage : recalculé à l'affichage) pour retomber exactement sur
// la note /20 de l'affaire.

export interface NotationCritere {
  label: string;
  // Points maximum du critère : le barème total fait 20.
  max: number;
}

// Six critères, barème total 20 points, calibrés sur la due
// diligence d'une affaire de financement durable (bois / énergie).
export const NOTATION_CRITERES: readonly NotationCritere[] = [
  { label: "Solidité financière de l'entreprise", max: 4 },
  { label: "Qualité de l'actif financé", max: 4 },
  { label: "Positionnement et marché", max: 3 },
  { label: "Management et gouvernance", max: 3 },
  { label: "Impact environnemental et CEE", max: 3 },
  { label: "Garanties et sûretés", max: 3 },
];

// Total du barème (20) — garde pour les appelants.
export const NOTATION_TOTAL = NOTATION_CRITERES.reduce(
  (sum, critere) => sum + critere.max,
  0
);

// Hachage FNV-1a 32 bits de la graine : départ du générateur.
function fnv1a(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

// Générateur pseudo-aléatoire DÉTERMINISTE (minstd, arithmétique
// exacte sur les doubles : s < 2^31, s × 48271 < 2^53). Aucun
// Math.random : deux rendus successifs (serveur puis client, ou
// ré-ouverture de la pop-up) produisent le même tableau pour une
// même (graine, note).
function makeRand(seed: string): () => number {
  let s = (fnv1a(seed) % 2147483646) + 1;
  return () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
}

// Décomposition déterministe de la note : un point par critère,
// bornée [0, max] par critère, le total retombe exactement sur la
// note (bornée au barème, arrondie à l'entier). Remplissage borné :
// chaque tirage laisse aux critères restants la capacité d'absorber
// le reste, la faisabilité est garantie d'avance.
export function notationTable(seed: string, note: number): number[] {
  const noteBornee = Math.max(
    0,
    Math.min(NOTATION_TOTAL, Math.round(note))
  );
  const rand = makeRand(`${seed}|${noteBornee}`);
  const points: number[] = [];
  let restant = noteBornee;

  for (let i = 0; i < NOTATION_CRITERES.length; i++) {
    const capaciteApres = NOTATION_CRITERES.slice(i + 1).reduce(
      (sum, critere) => sum + critere.max,
      0
    );
    const min = Math.max(0, restant - capaciteApres);
    const max = Math.min(NOTATION_CRITERES[i].max, restant);
    const tirage =
      min >= max
        ? min
        : min + Math.floor(rand() * (max - min + 1));
    points.push(tirage);
    restant -= tirage;
  }

  return points;
}
