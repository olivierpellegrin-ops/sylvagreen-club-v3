// Types purs du moteur de simulation (brique S5, spec §4.2). Aucune
// dépendance Prisma ni Next : le moteur reste isolé, partageable entre
// front-office et back-office, et testable sans base de données.

// Phases de l'échéancier contractuel (couche 1, spec §5.1 / §4.2).
// Convention moteur : la phase ACOMPTE est un flux de SOUSSCRIPTION,
// c'est-à-dire un décaissement du joueur — acompte de fabrication en
// crédit-bail, souscription de la levée en prise de capital. Toutes
// les autres phases sont des encaissements (loyers d'avancement,
// loyers pleins, option de cession, sorties, dividendes).
export type EnginePhase =
  | "ACOMPTE"
  | "AVANCEMENT"
  | "LOYER"
  | "VR"
  | "SORTIE"
  | "DIVIDENDE";

// Affaire vue par le moteur : seuls les champs utiles au calcul des
// parts et du positionnement temporel.
export interface EngineDeal {
  id: string;
  // Montant souscrit de l'affaire : acompte du montage (crédit-bail)
  // ou montant de la levée (capital).
  targetAmountCents: number;
  // Part d'un souscripteur : 10 % de l'acompte (crédit-bail) ou
  // 50 000,00 € (capital). Détermine laquote-part de chaque échéance.
  partPerSubscriberCents: number;
  // Jalon d'apparition au catalogue : date l'origine de l'affaire
  // sur l'axe de temps de la session (spec §4.3 calendrier).
  appearAtStep: number;
}

// Échéance contractuelle, en mois relatifs à l'origine de l'affaire.
export interface EngineEntry {
  monthIndex: number;
  phase: EnginePhase;
  amountCents: number;
  label?: string | null;
}

// Événement scénarisé (couche 2) : toujours une transformation de
// l'échéancier, jamais un chiffre brut (cohérence des flux, §3.4).
export interface EngineEvent {
  anchorMonth: number;
  transformation: "DELAY" | "SUSPEND" | "REDUCE" | "INCREASE" | "CLOSE";
  // DELAY / SUSPEND : mois. REDUCE / INCREASE : pourcentage.
  transformationParam?: number | null;
  type?: string | null;
}

// Flux de trésorerie d'un souscripteur, en mois ABSOLUS depuis
// l'origine de la session (origine de l'affaire + mois relatif).
export interface EngineFlow {
  month: number;
  phase: EnginePhase;
  amountCents: number;
  direction: -1 | 1;
  label: string;
}
