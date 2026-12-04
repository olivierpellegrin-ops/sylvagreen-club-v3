// Générateur d'échéancier standard de l'éditeur d'affaires (maquette
// BO-10) : à partir du calibrage saisi (type, montant, durée, TRI
// visé), le moteur propose un échéancier complet sur le même profil
// que le calibrage de démonstration — acomptes 30/20/20/20/10,
// loyers d'avancement sur encours débloqué, loyers pleins, option
// de cession (crédit-bail), sortie capitalisée à l'échéance
// (capital) ou remboursement du prêt par échéances MENSUELLES
// réparties sur toute la durée (prêt participatif, retour Olivier
// 04/12 : qui dit prêt, dit échéancier). L'animateur reste libre
// d'ajuster ensuite.
// Module PUR (aucune dépendance Prisma ni Next), testable.

import type { EngineEntry } from "./types";

export type StandardDealType = "CREDIT_BAIL" | "CAPITAL" | "PRET_PARTICIPATIF";

export interface StandardScheduleInput {
  type: StandardDealType;
  // Montant souscrit de l'affaire (convention moteur S5) : acompte du
  // montage en crédit-bail (10 % du montant de l'équipement), montant
  // de la levée en capital ou du prêt en participatif.
  targetAmountCents: number;
  // TRI visé, en pourcentage annuel : calibre la sortie en capital et
  // en prêt participatif. En crédit-bail, le loyer standard vise
  // ~11,8 % (calibrage de démonstration Lesbats).
  expectedTriPercent: number;
  // Durée totale en mois (option de cession / sortie).
  durationMonths: number;
}

// Acomptes de fabrication : 30/20/20/20/10 % (spec §5.1).
const CB_ACOMPTE_PARTS = [0.3, 0.2, 0.2, 0.2, 0.1] as const;
// Loyers d'avancement : 7 % de l'acompte du montage, sur 5 mois.
const CB_AVANCEMENT_TOTAL_PART = 0.07;
// Loyers pleins : le flux de loyers total vaut 2,2 fois l'acompte du
// montage sur la durée de service (calibrage de démonstration).
const CB_LOYERS_TOTAL_PART = 2.2;
// Option de cession : VR ≈ 2 % de l'acompte du montage.
const CB_VR_PART = 0.02;

// Part d'un souscripteur : 10 % du montant souscrit (acompte du
// montage ou levée), soit une clôture à 10 souscripteurs — la mise
// engagée en crédit-bail est le double de la part (spec §2.4).
export function standardPartCents(targetAmountCents: number): number {
  return Math.round(targetAmountCents / 10);
}

export function buildStandardSchedule(
  input: StandardScheduleInput
): EngineEntry[] {
  const { type, targetAmountCents, expectedTriPercent, durationMonths } =
    input;
  if (
    !Number.isFinite(targetAmountCents) ||
    targetAmountCents <= 0 ||
    !Number.isFinite(durationMonths) ||
    durationMonths < 12
  ) {
    return [];
  }

  const entries: EngineEntry[] = [];

  if (type === "CREDIT_BAIL") {
    // Acomptes de fabrication M0→M4.
    CB_ACOMPTE_PARTS.forEach((part, index) => {
      entries.push({
        monthIndex: index,
        phase: "ACOMPTE",
        label: `Acompte de fabrication (${Math.round(part * 100)} %)`,
        amountCents: Math.round(targetAmountCents * part),
      });
    });
    // Loyers d'avancement sur encours débloqué M5→M9.
    const avancementCents = Math.round(
      (targetAmountCents * CB_AVANCEMENT_TOTAL_PART) / 5
    );
    for (let month = 5; month < 10; month++) {
      entries.push({
        monthIndex: month,
        phase: "AVANCEMENT",
        label: "Loyer d'avancement sur encours débloqué",
        amountCents: avancementCents,
      });
    }
    // Loyers pleins M10 → M(duration-1).
    const loyersCount = Math.max(durationMonths - 10, 2);
    const loyerCents = Math.round(
      (targetAmountCents * CB_LOYERS_TOTAL_PART) / loyersCount
    );
    for (let index = 0; index < loyersCount; index++) {
      entries.push({
        monthIndex: 10 + index,
        phase: "LOYER",
        label: "Loyer plein",
        amountCents: loyerCents,
      });
    }
    // Option de cession à l'échéance (VR ≈ 2 % de l'acompte).
    entries.push({
      monthIndex: durationMonths,
      phase: "VR",
      label: "Option de cession (VR ≈ 1 % de la mise)",
      amountCents: Math.round(targetAmountCents * CB_VR_PART),
    });
    return entries;
  }

  // Prêt participatif (retour Olivier 04/12) : qui dit prêt, dit
  // ÉCHÉANCIER — le bénéficiaire rembourse par échéances mensuelles
  // de M1 au dernier mois de la durée, au lieu d'une sortie unique à
  // l'échéance. Le total remboursé reste la rémunération linéaire au
  // TRI visé (même montant que l'ancienne sortie unique) : l'affaire
  // rapporte exactement autant, mais le club encaisse au fil de
  // l'eau, période par période — ce que l'animateur vérifiera en
  // séance. La dernière échéance absorbe l'arrondi pour que le cumul
  // retombe exactement sur le total.
  if (type === "PRET_PARTICIPATIF") {
    entries.push({
      monthIndex: 0,
      phase: "ACOMPTE",
      label: "Souscription du prêt participatif",
      amountCents: targetAmountCents,
    });
    const years = durationMonths / 12;
    const totalCents = Math.round(
      targetAmountCents * (1 + (expectedTriPercent / 100) * years)
    );
    const mensualiteCents = Math.round(totalCents / durationMonths);
    for (let month = 1; month <= durationMonths; month++) {
      entries.push({
        monthIndex: month,
        phase: "LOYER",
        label: "Échéance du prêt participatif",
        amountCents:
          month === durationMonths
            ? totalCents - mensualiteCents * (durationMonths - 1)
            : mensualiteCents,
      });
    }
    return entries;
  }

  // Capital : souscription (convention moteur S5 : ACOMPTE = flux de
  // souscription) au mois 0, sortie capitalisée au TRI visé à
  // l'échéance — pas de loyers intermédiaires, le montant arrive à
  // la fin (prise de capital : revente des titres en bloc).
  entries.push({
    monthIndex: 0,
    phase: "ACOMPTE",
    label: "Souscription de la levée",
    amountCents: targetAmountCents,
  });
  const years = durationMonths / 12;
  const factor = Math.pow(1 + expectedTriPercent / 100, years);
  entries.push({
    monthIndex: durationMonths,
    phase: "SORTIE",
    label: "Sortie de capital (revente des titres)",
    amountCents: Math.round(targetAmountCents * factor),
  });
  return entries;
}
