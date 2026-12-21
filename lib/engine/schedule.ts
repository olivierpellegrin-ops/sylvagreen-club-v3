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

// =====================================================================
// Moteur SPV v3.16.0 (lot 2 « contrat loyers ») : échéancier du modèle
// métier RÉEL V3, dit « marge canalisée ». Le jeu historique était un
// modèle EQUITY (le club finance 100 % du prix et encaisse le loyer
// brut : facteur ~15 sur les gains). Dans le montage réel 30/70, la
// BANQUE finance 70 % de l'équipement, le club apporte 30 % et le
// SPV ne gagne que la MARGE DE TAUX entre le loyer client et le loyer
// bancaire — c'est elle, et elle seule, qui revient au club. Les loyers
// réels viennent du chiffrage CRM (poussés par le BO v0.16.0, lot 1) :
// le moteur ne recalcule RIEN, il CANALISE.
// =====================================================================

// Entrée du générateur V3 : apports et loyers à l'ÉCHELLE DE L'AFFAIRE
// (la quote-part de chaque joueur suit mécaniquement dans
// positionFlows, entrée × part / targetAmountCents).
export interface SpvScheduleInput {
  // Apport du montage = base de souscription du club (30 % du financé
  // en 30/70 ; l'apport du bénéficiaire compte dedans, arbitrage 17/12).
  targetAmountCents: number;
  // Loyer mensuel CLIENT du chiffrage (champ CRM Loyer_mensuel_propos),
  // loyer mensuel BANCAIRE (calculé par le BO par annuité sur le prêt
  // = financé − apport) et valeur résiduelle CLIENT (option d'achat).
  // Null sur une affaire non chiffrée : le générateur refuse.
  loyerClientCents: number | null;
  loyerBanqueCents: number | null;
  vrClientCents: number | null;
  // Part de la marge SPV revenant au CLUB (clubMarginPct) : défaut 50,
  // partage 50/50 Lesbats, la holding prend le complément.
  clubMarginPct: number | null;
  // Prêt bancaire du montage (financé − apport) : sert à la VR BANCAIRE
  // du closing, estimée au barème SylvaGreen « VR = 1 % du prêt ».
  // Null si le chiffrage ne porte pas le financé : le closing restitue
  // alors l'apport sans surplus.
  pretBancaireCents: number | null;
  // Durée totale en mois (dernière échéance et restitution).
  durationMonths: number;
}

// VR BANCAIRE au barème SylvaGreen : 1 % du prêt (même barème que le
// chiffrage CRM, ex. LES-001 VR 1 % côté client et côté banque).
const SPV_VR_BANQUE_PART = 0.01;

export function buildSpvSchedule(input: SpvScheduleInput): EngineEntry[] {
  const {
    targetAmountCents,
    loyerClientCents,
    loyerBanqueCents,
    vrClientCents,
    clubMarginPct,
    pretBancaireCents,
    durationMonths,
  } = input;

  // Gardes : sans loyers réels ou sur un calibrage absurde, PAS
  // d'échéancier V3 — l'appelant replie sur le profil illustratif.
  if (
    !Number.isFinite(targetAmountCents) ||
    targetAmountCents <= 0 ||
    !Number.isFinite(durationMonths) ||
    durationMonths < 12 ||
    loyerClientCents === null ||
    loyerBanqueCents === null ||
    loyerClientCents <= 0 ||
    loyerBanqueCents <= 0 ||
    loyerBanqueCents > loyerClientCents
  ) {
    return [];
  }

  // Part du club sur la marge : défaut 50 (partage 50/50 Lesbats).
  const clubPct =
    clubMarginPct !== null && Number.isFinite(clubMarginPct)
      ? Math.min(100, Math.max(0, clubMarginPct))
      : 50;

  // MARGE MENSUELLE NETTE DU CLUB (convention « marge canalisée ») :
  // (loyerClient − loyerBanque) − apport/durée, puis part club. La
  // restitution progressive de l'apport est DANS la formule : le
  // client rembourse 100 % du financé (la banque n'en voit que 70 %),
  // l'apport du SPV se reconstitue au fil des loyers — le club ne
  // touche donc chaque mois que SA part de marge nette. Son capital
  // lui est restitué EN ENTIER au closing (phase VR ci-dessous).
  const margeNetteClubCents = Math.round(
    ((loyerClientCents - loyerBanqueCents - targetAmountCents / durationMonths) *
      clubPct) /
      100
  );
  // Une marge nette négative ou nulle (marge de taux insuffisante pour
  // amortir l'apport sur la durée) : pas d'échéancier V3, repli.
  if (margeNetteClubCents <= 0) {
    return [];
  }

  const entries: EngineEntry[] = [];

  // M0 : souscription de l'apport (convention moteur « ACOMPTE = flux
  // de souscription du joueur », acompte UNIQUE du V3).
  entries.push({
    monthIndex: 0,
    phase: "ACOMPTE",
    label: "Apport du montage SPV (souscription)",
    amountCents: targetAmountCents,
  });

  // M1 → M(durée) : marge SPV mensuelle du club, CONSTANTE (l'échéancier
  // réel du chiffrage est une annuité : la marge nette est plate).
  for (let month = 1; month <= durationMonths; month++) {
    entries.push({
      monthIndex: month,
      phase: "LOYER",
      label: "Marge SPV (part du club)",
      amountCents: margeNetteClubCents,
    });
  }

  // Closing à M(durée) : restitution de l'APPORT en entier (le capital
  // du club) + la part club du surplus d'option (VR client − VR
  // banque au barème 1 % du prêt). La règle v6 des gains (netting au
  // premier closing) isole automatiquement ce qui est du gain : les
  // marges mensuelles échues comptent en entier, le closing ne laisse
  // passer que le SURPLUS sur la souscription.
  const vrBanqueCents =
    pretBancaireCents !== null && pretBancaireCents > 0
      ? Math.round(pretBancaireCents * SPV_VR_BANQUE_PART)
      : 0;
  const surplusOptionCents =
    vrClientCents !== null && vrClientCents > vrBanqueCents
      ? Math.round(((vrClientCents - vrBanqueCents) * clubPct) / 100)
      : 0;
  entries.push({
    monthIndex: durationMonths,
    phase: "VR",
    label: "Restitution de l'apport + option de cession",
    amountCents: targetAmountCents + surplusOptionCents,
  });

  return entries;
}

// TRI ANNUEL RÉEL (v3.16.0, arbitrage D3 du 21/12) : calculé sur les
// flux RÉELS de l'échéancier (à l'échelle affaire — le TRI d'un
// montage linéaire est indépendant de la quote du joueur), au lieu du
// TRI « visé » déclaratif calé à 5 % partout par le BO. Flux :
// ACOMPTE = décaissement au monthIndex, toutes les autres phases =
// encaissements, actualisés au mois de l'échéance. Null quand aucun
// taux ne résout l'équation (affaire sans échéancier ou perdante
// sans solution dans la fenêtre de recherche).
export function realIrrPercent(
  entries: readonly EngineEntry[],
  targetAmountCents: number
): number | null {
  if (!Number.isFinite(targetAmountCents) || targetAmountCents <= 0) {
    return null;
  }
  const flows = entries
    .filter(
      (entry) =>
        Number.isFinite(entry.monthIndex) &&
        entry.monthIndex >= 0 &&
        Number.isFinite(entry.amountCents)
    )
    .map((entry) => ({
      month: entry.monthIndex,
      amount:
        entry.phase === "ACOMPTE"
          ? -Math.abs(entry.amountCents)
          : Math.abs(entry.amountCents),
    }));
  if (flows.length < 2) {
    return null;
  }

  // VAN au taux mensuel r : Σ flux / (1 + r)^mois. Elle est
  // décroissante en r dès que le total encaissé dépasse la mise.
  const npv = (r: number): number => {
    let total = 0;
    for (const flow of flows) {
      total += flow.amount / Math.pow(1 + r, flow.month);
    }
    return total;
  };

  // Fenêtre de recherche : de −50 % à +50 % par mois, largement
  // au-delà de tout montage réel ; bissection 200 itérations.
  let low = -0.5;
  let high = 0.5;
  let npvLow = npv(low);
  let npvHigh = npv(high);
  // Pas de changement de signe : pas de TRI résoluble.
  if (npvLow * npvHigh > 0) {
    return null;
  }
  for (let i = 0; i < 200; i++) {
    const mid = (low + high) / 2;
    const npvMid = npv(mid);
    if (npvMid === 0) {
      low = mid;
      high = mid;
      break;
    }
    if (npvLow * npvMid < 0) {
      high = mid;
      npvHigh = npvMid;
    } else {
      low = mid;
      npvLow = npvMid;
    }
  }
  const monthly = (low + high) / 2;
  if (!Number.isFinite(monthly) || monthly <= -1) {
    return null;
  }
  // Annualisation composée, en pourcentage annuel.
  return (Math.pow(1 + monthly, 12) - 1) * 100;
}
