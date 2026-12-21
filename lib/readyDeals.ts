// Stock tampon d'affaires prêtes à simuler (chantier affaires,
// brique G1, spec §3/§4/§7/§8). Module PUR — aucune dépendance
// Prisma ni Next — qui porte :
//   - le contrat d'entrée POST /api/game-push : validation Zod du
//     push du back-office « Affaires Zoho » (chantier 1) et
//     mappage vers les champs de la table ReadyDeal ;
//   - le mappage d'import d'essai (copie des affaires du club
//     courant vers le stock) et la règle « 2 à 3 laissées
//     NOUVELLES » (spec §3).
// Testable sans base de données (lib/readyDeals.test.ts).

import { z } from "zod";

// Produit financier d'une affaire du stock : mêmes valeurs que
// l'enum Prisma DealType du catalogue (le contrat d'entrée reprend
// les clés du chantier 1 : CREDIT_BAIL | CAPITAL | PRET_PARTICIPATIF).
export const PRODUCT_TYPES = [
  "CREDIT_BAIL",
  "CAPITAL",
  "PRET_PARTICIPATIF",
] as const;
export type ProductTypeValue = (typeof PRODUCT_TYPES)[number];

// Script d'événements E1-E5 sérialisé dans ReadyDeal.eventScript
// (spec §6.3, étendu au retour Olivier 07/12) : au plus cinq
// transformations épinglées sur
// l'échéancier, mêmes règles de saisie que l'éditeur d'affaires.
export const eventScriptItemSchema = z.object({
  anchorMonth: z.coerce.number().int().min(0).max(360),
  type: z.enum(["RETARD", "DEFAUT", "SINISTRE", "SUCCES", "SORTIE"]),
  label: z.string().trim().min(3).max(200),
  transformation: z.enum(["DELAY", "SUSPEND", "REDUCE", "INCREASE", "CLOSE"]),
  transformationParam: z.coerce.number().int().min(0).max(120).nullable(),
});
export type EventScriptItem = z.infer<typeof eventScriptItemSchema>;

// Contrat d'entrée (spec §8) : zohoDealId et name sont les seuls
// champs requis ; tous les autres sont acceptés VIDES ou ABSENTS —
// l'affaire arrive NOUVELLE et sera complétée à l'édition
// obligatoire (R2/R3). Les clés inconnues du payload sont ignorées
// (Zod les retire) : le chantier 1 peut faire évoluer son contrat
// sans casser le jeu.
export const gamePushSchema = z.object({
  zohoDealId: z.string().trim().min(1).max(64),
  name: z.string().trim().min(3).max(200),
  beneficiary: z.string().trim().max(200).nullable().optional(),
  region: z.string().trim().max(80).nullable().optional(),
  // C2 (spec clubs v3.1 §5) : maille départementale transportée par le
  // payload étendu du BO Zoho (brique C0) — département INSEE ("19"),
  // ville et GPS "lat,lng".
  departement: z
    .string()
    .trim()
    .regex(/^(0[1-9]|[1-8]\d|9[0-5]|2[AB])$/, "département INSEE")
    .nullable()
    .optional(),
  ville: z.string().trim().max(100).nullable().optional(),
  gps: z.string().trim().max(60).nullable().optional(),
  credibilityNote: z.coerce
    .number()
    .int()
    .min(0)
    .max(20)
    .nullable()
    .optional(),
  descriptionActivity: z.string().trim().max(2000).nullable().optional(),
  descriptionEquipment: z.string().trim().max(2000).nullable().optional(),
  productType: z.enum(PRODUCT_TYPES).nullable().optional(),
  riskLevel: z.enum(["A", "B", "C"]).nullable().optional(),
  favourite: z.boolean().optional(),
  targetAmountCents: z.coerce
    .number()
    .int()
    .positive()
    .max(10_000_000_000)
    .nullable()
    .optional(),
  durationMonths: z.coerce
    .number()
    .int()
    .min(12)
    .max(360)
    .nullable()
    .optional(),
  targetIrr: z.coerce.number().min(0).max(60).nullable().optional(),
  // Montage SPV (économie réelle, barème Optim. acté 18/12, poussé par
  // le BO Zoho) : coûts SPV, frais de montage refacturés ×1,20, montant
  // total financé, ratio d'apport, apport SPV dont l'apport CLIENT
  // (arbitrage Olivier 17/12 : le client compte DANS l'apport, il est
  // le premier investisseur du club, la collecte club diminue
  // d'autant), collecte club et son pourcentage du financé. min(0)
  // partout, jamais positive() : l'apport client et la collecte club
  // sont légitimement 0.
  spvCostCents: z.coerce
    .number()
    .int()
    .min(0)
    .max(10_000_000_000)
    .nullable()
    .optional(),
  spvFeesCents: z.coerce
    .number()
    .int()
    .min(0)
    .max(10_000_000_000)
    .nullable()
    .optional(),
  financedAmountCents: z.coerce
    .number()
    .int()
    .min(0)
    .max(10_000_000_000)
    .nullable()
    .optional(),
  contributionRatioPct: z.coerce
    .number()
    .min(0)
    .max(100)
    .nullable()
    .optional(),
  contributionCents: z.coerce
    .number()
    .int()
    .min(0)
    .max(10_000_000_000)
    .nullable()
    .optional(),
  clientContributionCents: z.coerce
    .number()
    .int()
    .min(0)
    .max(10_000_000_000)
    .nullable()
    .optional(),
  clubRaiseCents: z.coerce
    .number()
    .int()
    .min(0)
    .max(10_000_000_000)
    .nullable()
    .optional(),
  clubRaisePct: z.coerce.number().min(0).max(100).nullable().optional(),
  // FO-3 (D4/D5 actés, spec chaine-apport-holding) : prix de
  // l'équipement HT ; le BO envoie targetAmountCents = APPORT quand
  // l'affaire porte un montage SPV (l'acompte de simulation devient
  // l'apport réel, les parts des joueurs = 10 % de l'apport).
  equipmentAmountCents: z.coerce
    .number()
    .int()
    .min(0)
    .max(10_000_000_000)
    .nullable()
    .optional(),
  // Moteur SPV v3.16.0 (lot 2 « contrat loyers », transporté par le
  // BO v0.16.0) : loyers RÉELS du chiffrage — loyer mensuel CLIENT
  // factuel, loyer mensuel BANCAIRE (calculé côté BO par annuité sur
  // le prêt = financé − apport), valeur résiduelle CLIENT et part de
  // la marge SPV revenant au club (clubMarginPct, null = 50 au
  // transport : partage 50/50 Lesbats). Un crédit-bail qui les porte
  // génère son échéancier V3 (marge canalisée) à la simulation.
  loyerClientCents: z.coerce
    .number()
    .int()
    .min(0)
    .max(10_000_000_000)
    .nullable()
    .optional(),
  loyerBanqueCents: z.coerce
    .number()
    .int()
    .min(0)
    .max(10_000_000_000)
    .nullable()
    .optional(),
  vrCents: z.coerce
    .number()
    .int()
    .min(0)
    .max(10_000_000_000)
    .nullable()
    .optional(),
  clubMarginPct: z.coerce
    .number()
    .min(0)
    .max(100)
    .nullable()
    .optional(),
  appearAtStep: z.coerce.number().int().min(0).max(4).optional(),
  eventScript: z.array(eventScriptItemSchema).max(5).nullable().optional(),
});

export type GamePushPayload = z.infer<typeof gamePushSchema>;

// Champs Prisma d'une ReadyDeal créée depuis un push. Le statut est
// TOUJOURS NEW (R2 : seul l'enregistrement depuis la pop-up d'édition
// mène à READY, jamais le push).
export interface ReadyDealCreateData {
  zohoDealId: string;
  name: string;
  beneficiary: string | null;
  region: string | null;
  departement: string | null;
  ville: string | null;
  gps: string | null;
  descriptionActivity: string | null;
  descriptionEquipment: string | null;
  productType: ProductTypeValue | null;
  credibilityNote: number | null;
  riskLevel: string | null;
  favourite: boolean;
  targetAmountCents: number | null;
  durationMonths: number | null;
  targetIrr: number | null;
  spvCostCents: number | null;
  spvFeesCents: number | null;
  financedAmountCents: number | null;
  contributionRatioPct: number | null;
  contributionCents: number | null;
  clientContributionCents: number | null;
  clubRaiseCents: number | null;
  clubRaisePct: number | null;
  equipmentAmountCents: number | null;
  loyerClientCents: number | null;
  loyerBanqueCents: number | null;
  vrCents: number | null;
  clubMarginPct: number | null;
  appearAtStep: number;
  status: "NEW";
  eventScript: EventScriptItem[] | null;
}

// Mappage push → stock : chaque champ absent ou vide devient null
// (ou sa valeur par défaut), jamais une chaîne magique.
export function mapGamePushToReadyDeal(
  payload: GamePushPayload
): ReadyDealCreateData {
  return {
    zohoDealId: payload.zohoDealId,
    name: payload.name,
    beneficiary: payload.beneficiary ?? null,
    region: payload.region ?? null,
    departement: payload.departement ?? null,
    ville: payload.ville ?? null,
    gps: payload.gps ?? null,
    descriptionActivity: payload.descriptionActivity ?? null,
    descriptionEquipment: payload.descriptionEquipment ?? null,
    productType: payload.productType ?? null,
    credibilityNote: payload.credibilityNote ?? null,
    riskLevel: payload.riskLevel ?? null,
    favourite: payload.favourite ?? false,
    targetAmountCents: payload.targetAmountCents ?? null,
    durationMonths: payload.durationMonths ?? null,
    targetIrr: payload.targetIrr ?? null,
    spvCostCents: payload.spvCostCents ?? null,
    spvFeesCents: payload.spvFeesCents ?? null,
    financedAmountCents: payload.financedAmountCents ?? null,
    contributionRatioPct: payload.contributionRatioPct ?? null,
    contributionCents: payload.contributionCents ?? null,
    clientContributionCents: payload.clientContributionCents ?? null,
    clubRaiseCents: payload.clubRaiseCents ?? null,
    clubRaisePct: payload.clubRaisePct ?? null,
    equipmentAmountCents: payload.equipmentAmountCents ?? null,
    loyerClientCents: payload.loyerClientCents ?? null,
    loyerBanqueCents: payload.loyerBanqueCents ?? null,
    vrCents: payload.vrCents ?? null,
    clubMarginPct: payload.clubMarginPct ?? null,
    appearAtStep: payload.appearAtStep ?? 0,
    status: "NEW",
    eventScript: payload.eventScript ?? null,
  };
}

// ---------------------------------------------------------------------------
// Import d'essai (spec §3) : copie des affaires du club courant vers
// le stock, outil JETABLE en attendant le push Zoho du chantier 1.
// ---------------------------------------------------------------------------

// Affaire du catalogue vue par l'import (champs de la table Deal,
// cf. prisma/schema.prisma ; typage structurel pour accepter une
// ligne Prisma telle quelle).
export interface ImportSourceDeal {
  name: string;
  beneficiary: string;
  region: string | null;
  activityDescription: string;
  assetDescription: string;
  type: ProductTypeValue;
  credibilityNote: number;
  riskProfile: "A" | "B" | "C";
  isCoupDeCoeur: boolean;
  targetAmountCents: number;
  durationMonths: number;
  expectedTriPercent: number;
  appearAtStep: number;
  // Montage SPV réel (brique 3, FO-2) : copié vers le stock comme le
  // reste du calibrage (typage structurel, nullable côté stock).
  spvCostCents: number | null;
  spvFeesCents: number | null;
  financedAmountCents: number | null;
  contributionRatioPct: number | null;
  contributionCents: number | null;
  clientContributionCents: number | null;
  clubRaiseCents: number | null;
  clubRaisePct: number | null;
  equipmentAmountCents: number | null;
  // Moteur SPV v3.16.0 : loyers réels copiés vers le stock comme le
  // reste du montage (typage structurel, nullable côté stock).
  loyerClientCents: number | null;
  loyerBanqueCents: number | null;
  vrCents: number | null;
  clubMarginPct: number | null;
  events: {
    anchorMonth: number;
    type: string;
    label: string;
    transformation: string;
    transformationParam: number | null;
  }[];
}

// Champs d'une ReadyDeal posée par l'import d'essai : pas de
// zohoDealId (l'affaire ne vient pas de Zoho), le statut est fixé
// par l'appelant (2 à 3 NOUVELLES, le reste PRÊTES).
export interface StockImportData {
  zohoDealId: null;
  name: string;
  beneficiary: string | null;
  region: string | null;
  descriptionActivity: string | null;
  descriptionEquipment: string | null;
  productType: ProductTypeValue;
  credibilityNote: number | null;
  riskLevel: string | null;
  favourite: boolean;
  targetAmountCents: number | null;
  durationMonths: number | null;
  targetIrr: number | null;
  spvCostCents: number | null;
  spvFeesCents: number | null;
  financedAmountCents: number | null;
  contributionRatioPct: number | null;
  contributionCents: number | null;
  clientContributionCents: number | null;
  clubRaiseCents: number | null;
  clubRaisePct: number | null;
  equipmentAmountCents: number | null;
  loyerClientCents: number | null;
  loyerBanqueCents: number | null;
  vrCents: number | null;
  clubMarginPct: number | null;
  appearAtStep: number;
  eventScript: EventScriptItem[] | null;
}

// Mappage catalogue → stock : la copie porte toute la carte
// d'identité, le calibrage et le script d'événements sérialisé.
// Aucun échéancier copié (R3 : il sera régénéré à la simulation).
export function dealToStockImport(deal: ImportSourceDeal): StockImportData {
  return {
    zohoDealId: null,
    name: deal.name,
    beneficiary: deal.beneficiary,
    region: deal.region,
    descriptionActivity: deal.activityDescription,
    descriptionEquipment: deal.assetDescription,
    productType: deal.type,
    credibilityNote: deal.credibilityNote,
    riskLevel: deal.riskProfile,
    favourite: deal.isCoupDeCoeur,
    targetAmountCents: deal.targetAmountCents,
    durationMonths: deal.durationMonths,
    targetIrr: deal.expectedTriPercent,
    spvCostCents: deal.spvCostCents,
    spvFeesCents: deal.spvFeesCents,
    financedAmountCents: deal.financedAmountCents,
    contributionRatioPct: deal.contributionRatioPct,
    contributionCents: deal.contributionCents,
    clientContributionCents: deal.clientContributionCents,
    clubRaiseCents: deal.clubRaiseCents,
    clubRaisePct: deal.clubRaisePct,
    equipmentAmountCents: deal.equipmentAmountCents,
    loyerClientCents: deal.loyerClientCents,
    loyerBanqueCents: deal.loyerBanqueCents,
    vrCents: deal.vrCents,
    clubMarginPct: deal.clubMarginPct,
    appearAtStep: deal.appearAtStep,
    eventScript:
      deal.events.length > 0
        ? deal.events.map((event) => ({
            anchorMonth: event.anchorMonth,
            type: event.type as EventScriptItem["type"],
            label: event.label,
            transformation: event.transformation as EventScriptItem["transformation"],
            transformationParam: event.transformationParam,
          }))
        : null,
  };
}

// Règle « 2 à 3 volontairement laissées NOUVELLES » (spec §3) : le
// stock d'essai doit tester le parcours d'édition obligatoire (des
// NOUVELLES) ET la simulation (des PRÊTES). On laisse NOUVELLES les
// affaires les plus récemment modifiées : total >= 3 → 2 NOUVELLES ;
// total == 2 → 1 ; moins de 2 → aucune (il faut au moins une PRÊTE
// pour tester « Simuler dans ce club »).
export function importNewCount(total: number): number {
  if (!Number.isInteger(total) || total < 0) {
    throw new Error("importNewCount attend un entier positif.");
  }
  if (total >= 3) return 2;
  if (total === 2) return 1;
  return 0;
}

// ---------------------------------------------------------------------------
// Brique G2 (spec §5, arbitrage D-G3 acté : régions ADMINISTRATIVES) :
// ciblage géographique du stock par club.
// ---------------------------------------------------------------------------

// Les 13 régions administratives de métropole (découpage préfectoral,
// données Zoho fiables ; un éventuel mapping vers les zones
// commerciales SylvaGreen Capital se fera en config, pas ici).
export const ADMIN_REGIONS = [
  "Auvergne-Rhône-Alpes",
  "Bourgogne-Franche-Comté",
  "Bretagne",
  "Centre-Val de Loire",
  "Corse",
  "Grand Est",
  "Hauts-de-France",
  "Île-de-France",
  "Normandie",
  "Nouvelle-Aquitaine",
  "Occitanie",
  "Pays de la Loire",
  "Provence-Alpes-Côte d'Azur",
] as const;

// Affaire du stock vue par le tri (structurel : accepte une ligne
// Prisma ReadyDeal telle quelle).
export interface StockSortItem {
  id: string;
  name: string;
  region: string | null;
  credibilityNote: number | null;
}

// Tri du stock (spec §5) : RÉGION DU CLUB D'ABORD (les gens du Haut
// Beaujolais prêtent plus volontiers aux affaires proches de Lyon),
// puis note de crédibilité DÉCROISSANTE (null en fin de liste), puis
// nom pour départager les ex æquo. Le tri est stable sur les autres
// champs (l'ordre d'arrivée du listing reste l'ordre de départ).
export function sortReadyDeals<T extends StockSortItem>(
  deals: T[],
  clubRegion: string | null
): T[] {
  return [...deals].sort((a, b) => {
    const aClub = clubRegion !== null && a.region === clubRegion ? 0 : 1;
    const bClub = clubRegion !== null && b.region === clubRegion ? 0 : 1;
    if (aClub !== bClub) return aClub - bClub;
    // Note décroissante : null = pas encore notée, en fin de liste.
    const aNote = a.credibilityNote ?? -1;
    const bNote = b.credibilityNote ?? -1;
    if (aNote !== bNote) return bNote - aNote;
    return a.name.localeCompare(b.name);
  });
}

// Filtres région du panneau stock (maquette BO-9 v2) : « Toutes », le
// chip DORÉ « région du club » (seulement si le club a une région),
// un chip par région présente au stock, et « Autres » (région
// inconnue/null). L'ordre des régions suit ADMIN_REGIONS, pas le
// hasard des arrivées.
export interface RegionChip {
  // "all" | "club" | "others" | nom de région exact.
  key: string;
  label: string;
  count: number;
  gold: boolean;
}

export interface RegionFilterItem {
  region: string | null;
}

export function regionChips<T extends RegionFilterItem>(
  deals: T[],
  clubRegion: string | null
): RegionChip[] {
  const chips: RegionChip[] = [
    { key: "all", label: `Toutes (${deals.length})`, count: deals.length, gold: false },
  ];
  if (clubRegion !== null) {
    const count = deals.filter((deal) => deal.region === clubRegion).length;
    chips.push({
      key: "club",
      label: `★ Région du club (${count})`,
      count,
      gold: true,
    });
  }
  const present = new Set(
    deals.map((deal) => deal.region).filter((region): region is string => region !== null)
  );
  for (const region of ADMIN_REGIONS) {
    if (present.has(region)) {
      chips.push({
        key: region,
        label: `${region} (${deals.filter((deal) => deal.region === region).length})`,
        count: deals.filter((deal) => deal.region === region).length,
        gold: false,
      });
    }
  }
  const others = deals.filter((deal) => deal.region === null).length;
  if (others > 0) {
    chips.push({
      key: "others",
      label: `Autres (${others})`,
      count: others,
      gold: false,
    });
  }
  return chips;
}

// Application du filtre sélectionné à la liste du stock.
export function filterReadyDeals<T extends RegionFilterItem>(
  deals: T[],
  filter: string,
  clubRegion: string | null
): T[] {
  if (filter === "all") return deals;
  if (filter === "club") {
    if (clubRegion === null) return deals;
    return deals.filter((deal) => deal.region === clubRegion);
  }
  if (filter === "others") {
    return deals.filter((deal) => deal.region === null);
  }
  return deals.filter((deal) => deal.region === filter);
}
