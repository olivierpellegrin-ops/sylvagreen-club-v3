import Link from "next/link";

import { prisma } from "@/lib/db";
import { euros, percent } from "@/lib/format";
import { positionFlows, positionGainsCents } from "@/lib/engine/flows";
import { applyEvents } from "@/lib/engine/transform";
import { timelineSegments } from "@/lib/engine/projection";
import { portfolioBars } from "@/lib/engine/staircase";
import type { PortfolioBar } from "@/lib/engine/staircase";
import type { EngineFlow } from "@/lib/engine/types";
import {
  panierCountOf,
  provisionalAvailableCents,
  stepStartedAtOf,
  stepStatusOf,
} from "@/lib/orders";
import { currentStepOf, playerStepOf, requirePlayer } from "@/lib/player";
import {
  HORIZON_MONTHS,
  INITIAL_CASH_CENTS,
  toEngineDeal,
  toEngineEntry,
  toEngineEvent,
} from "@/lib/simulation";

import PlayerShell from "@/components/player/PlayerShell";
import StepBand from "@/components/player/StepBand";

// Écran FO-4 (maquette) : portefeuille et gains du joueur. Brique S7
// (spec §4.1) : positions en blocs compacts (grille x3, défilement
// vertical au-delà de la 2ᵉ ligne, chaque bloc ouvre la fiche
// affaire), graphique de valeur et journal de trésorerie. Les gains
// retombent directement en trésorerie (spec §3.3). Brique S7c
// (règle actée avec Olivier) : KPI « Valeur totale » = trésorerie +
// capital engagé (la vraie richesse), « Gains potentiels » =
// valorisation du classement (spec §4.3), journal agrégé par étape,
// affaire et phase. Passe S10q (retour Olivier, 01/12) : « Gains
// encaissés » = CUMUL BRUT des recettes échues (règle définitive),
// et la barre du PRÉSENT du graphe est un reflet exact des KPIs et
// des blocs (trésorerie disponible, capital engagé, potentiels nets).
// Brique S7d : journal trié
// strictement par date simulée décroissante. Brique S7e (retour
// d'Olivier : « on ne voit pas les données ») : le graphique devient
// un BAR-GRAPHE EMPILO pleine hauteur — une seule colonne par jalon,
// segments trésorerie puis positions puis gains potentiels empilés
// du bas vers le haut, échelle en kilo-euros ancrée à zéro, plafond
// = total maximal, légende EN BAS de la carte ; le viewBox est
// calibré sur la largeur réelle de la carte (~442 px : la grille
// deux colonnes du cadre 1000 px réduit un viewBox 720 à ~0,6,
// rendant les étiquettes illisibles), 1 unité SVG ≈ 1 pixel rendu.
// Brique S7f (retour d'Olivier : « pourquoi la dernière colonne est
// plus petite ? ») : les gains potentiels sont NETS du capital
// engagé — les flux futurs rendent le capital (VR, sortie) en même
// temps que les gains, le compter brut le comptait deux fois et
// faisait chuter le total à la fin des affaires ; le total d'une
// colonne est maintenant la richesse projetée, stable de la prise
// d'une affaire à sa résolution.

const TYPE_LABELS: Record<string, { label: string; badgeClass: string }> = {
  CREDIT_BAIL: { label: "Crédit-bail", badgeClass: "b-cb" },
  CAPITAL: { label: "Capital", badgeClass: "b-cap" },
  PRET_PARTICIPATIF: { label: "Prêt participatif", badgeClass: "b-cap" },
};

// Bloc compact d'une position (maquette FO-4) : nom, badge produit,
// mini-chrono de l'affaire, statut au présent simulé, mise et gain.
interface PositionBlock {
  dealId: string;
  dealName: string;
  typeLabel: string;
  badgeClass: string;
  isCoupDeCoeur: boolean;
  investedCents: number;
  // Part du joueur dans l'affaire, en pourcentage (retour Olivier
  // 04/12 : visible sur chaque bloc, à côté du badge produit).
  partPct: number;
  // Avancement de l'affaire au présent simulé, en pourcentage de sa
  // durée totale (échéancier transformé par les événements révélés).
  progressPercent: number;
  statusLabel: string;
  statusClass: string;
  detail: string;
  gainClass: string;
  gainLabel: string;
}

// Groupe du journal agrégé (brique S7c) : flux d'une même étape,
// affaire et phase regroupés en une seule écriture — « Loyers
// (4 mois) » plutôt que quatre lignes mensuelles, assez compact
// pour faire défiler l'ensemble du journal, assez fin pour repérer
// une étape sans loyer versé sur une affaire.
interface JournalGroup {
  step: number;
  // Mois simulé du dernier flux du groupe (date affichée).
  monthMax: number;
  dealName: string;
  phase: string;
  // Moteur SPV (v3.16.0) : affaire de crédit-bail chiffrée — le
  // libellé distingue la marge canalisée du loyer brut equity.
  spv: boolean;
  count: number;
  // Somme signée des flux du groupe (acomptes négatifs).
  amountCents: number;
}

// Ordre chronologique des phases au sein d'une fenêtre d'étape.
const PHASE_ORDER: Record<string, number> = {
  ACOMPTE: 0,
  AVANCEMENT: 1,
  LOYER: 2,
  VR: 3,
  SORTIE: 4,
  DIVIDENDE: 5,
};

// Séries du bar-graphe (brique S7d, décision d'Olivier : remplacer la
// courbe en escalier par un bar-graphe vertical pleine hauteur, une
// série par information : trésorerie, positions, gains potentiels).
const CHART_SERIES: {
  key: string;
  label: string;
  color: string;
  value: (bar: PortfolioBar) => number;
}[] = [
  {
    key: "cash",
    label: "Trésorerie",
    color: "#1a7a4a",
    value: (bar) => bar.cashCents,
  },
  {
    key: "engaged",
    label: "Positions",
    color: "#b8860b",
    value: (bar) => bar.engagedCents,
  },
  {
    key: "potential",
    label: "Gains potentiels",
    color: "#7ee2ae",
    value: (bar) => bar.potentialCents,
  },
];

// Libellé d'un groupe selon sa phase et son nombre de flux.
// Moteur SPV (v3.16.0) : une affaire de crédit-bail chiffrée (loyers
// réels poussés par le BO) ne verse pas des « loyers » au club mais
// la MARGE SPV, et son closing restitue l'apport en entier : le
// journal le dit, pédagogie du modèle métier réel.
function journalLabel(phase: string, count: number, spv: boolean): string {
  switch (phase) {
    case "ACOMPTE":
      return count > 1 ? `Souscription (${count} acomptes)` : "Souscription";
    case "AVANCEMENT":
      return count > 1
        ? `Loyers d'avancement (${count})`
        : "Loyer d'avancement";
    case "LOYER":
      if (spv) {
        return count > 1 ? `Marge SPV (${count} mois)` : "Marge SPV";
      }
      return count > 1 ? `Loyers (${count} mois)` : "Loyer";
    case "VR":
      return spv
        ? "Restitution de l'apport + option de cession"
        : "Option de cession";
    case "SORTIE":
      return "Sortie de participation";
    default:
      return count > 1 ? `Dividendes (${count})` : "Dividende";
  }
}

export default async function PortefeuillePage() {
  const { user, membership } = await requirePlayer();

  const duration = membership.session.stepDurationMonths;
  const steps = [...membership.session.sessionSteps].sort(
    (a, b) => a.step - b.step
  );
  const currentStep = currentStepOf(membership);
  const stepStatus = stepStatusOf(membership.session.sessionSteps, currentStep);

  const playerStep = await playerStepOf(membership.id, currentStep);
  // Trésorerie réelle (S10d/S10l) : enveloppe MOINS toute souscription
  // encore due — positions du jalon courant non débitées, acomptes à
  // venir, complément posé sur une affaire d'un jalon antérieur.
  const tresoDispo = await provisionalAvailableCents(
    membership.id,
    membership.cashCents
  );
  const panierCount =
    currentStep === null
      ? 0
      : await panierCountOf(
          membership.id,
          currentStep,
          stepStartedAtOf(membership.session, currentStep)
        );

  // Toutes les positions du joueur (ouvertes et closes), du plus
  // ancien jalon au plus récent.
  const positions = await prisma.position.findMany({
    where: { membershipId: membership.id },
    include: { deal: { include: { scheduleEntries: true, events: true } } },
    orderBy: [{ takenAtStep: "asc" }, { confirmedAt: "asc" }],
  });

  // Présent simulé : début de la fenêtre de l'étape courante (après le
  // dernier jalon, tout l'échéancier est résolu).
  const nowMonth =
    currentStep === null ? HORIZON_MONTHS : currentStep * duration;

  // Flux moteur de chaque position (échéanciers transformés par les
  // événements révélés) : ils alimentent la courbe de valeur, les KPIs,
  // les blocs et le journal agrégé. Le journal de trésorerie étant
  // réécrit depuis l'origine à chaque validation (lib/simulation.ts),
  // les flux des mois passés redonnent exactement le journal : une
  // seule source de vérité, une seule requête positions.
  const fluxParPosition = new Map<string, EngineFlow[]>();
  for (const position of positions) {
    fluxParPosition.set(
      position.id,
      positionFlows(
        toEngineDeal(position.deal),
        position.deal.scheduleEntries.map(toEngineEntry),
        position.deal.events
          .filter((event) => event.isRevealed)
          .map(toEngineEvent),
        duration,
        position.takenAtStep,
        // Règle S10a : quote-part réelle du joueur (sa position peut
        // faire plusieurs tranches de 10 %).
        position.investedCents
      )
    );
  }

  // KPIs et journal recalculés depuis les flux moteur (brique S7c) :
  // pas de requête supplémentaire, chiffres garantis cohérents avec
  // la courbe. Gains encaissés (RÈGLE DÉFINITIVE v6, retour Olivier
  // 03/12) : chaque recette échue (loyer, avancement,
  // dividende) compte EN GAIN EN ENTIER ; au premier closing
  // (VR, SORTIE), seul le surplus sur la souscription initiale
  // compte ; à la fin de la partie, la souscription des
  // positions jamais closes est déduite une fois (netting) :
  // valeur totale - 200 000 € = gains encaissés ; jamais
  // négatif par position.
  // Gains potentiels = encaissements restant à percevoir sur les
  // positions actives, nets du capital engagé (valorisation du
  // classement, spec §4.3).
  let gainsEncaisses = 0;
  let gainsPotentiels = 0;
  // Capital engagé : mises des positions actives, moins les acomptes
  // pas encore débités de la trésorerie (prises du jalon courant).
  let capitalEngage = 0;
  const encaisseParAffaire = new Map<string, number>();
  const journalGroups = new Map<string, JournalGroup>();

  for (const position of positions) {
    const flows = fluxParPosition.get(position.id) ?? [];
    // Gains encaissés (règle définitive v6, 03/12) : recettes
    // échues en entier, closing net de la souscription, netting
    // des positions jamais closes à la fin de partie.
    gainsEncaisses += positionGainsCents(
      flows,
      position.investedCents,
      nowMonth,
      nowMonth >= HORIZON_MONTHS
    );
    if (position.status === "ACTIVE") {
      const nonDebite = flows.reduce(
        (total, flow) =>
          flow.month >= nowMonth && flow.direction < 0
            ? total + flow.amountCents
            : total,
        0
      );
      const engage = position.investedCents - nonDebite;
      capitalEngage += engage;
      // Gains potentiels NETS du capital engagé (brique S7f) : les
      // flux futurs d'une affaire rendent le capital (VR, sortie)
      // en même temps que les gains — compter les flux bruts
      // comptait le capital deux fois (dans « Valeur totale » via
      // capitalEngage, et dans « Gains potentiels ») et gonflait
      // la richesse affichée jusqu'à la fin de l'affaire.
      let futureSigned = 0;
      let vivante = false;
      for (const flow of flows) {
        if (flow.month >= nowMonth) {
          vivante = true;
          futureSigned += flow.direction * flow.amountCents;
        }
      }
      if (vivante) {
        gainsPotentiels += futureSigned - engage;
      }
    }
    for (const flow of flows) {
      if (flow.month >= nowMonth) {
        continue;
      }
      // Brut encaissé par affaire (blocs et journal uniquement) : le
      // KPI « Gains encaissés » passe par positionGainsCents, règle
      // v6 du 03/12 (recettes en entier, closing net).
      if (flow.direction > 0) {
        encaisseParAffaire.set(
          position.dealId,
          (encaisseParAffaire.get(position.dealId) ?? 0) + flow.amountCents
        );
      }
      const step = Math.floor(flow.month / duration);
      const key = `${step}|${position.dealId}|${flow.phase}`;
      const group = journalGroups.get(key) ?? {
        step,
        monthMax: flow.month,
        dealName: position.deal.name,
        phase: flow.phase,
        // Moteur SPV (v3.16.0) : le libellé du journal distingue la
        // marge canalisée du loyer brut equity.
        spv: position.deal.loyerClientCents !== null,
        count: 0,
        amountCents: 0,
      };
      group.count += 1;
      group.amountCents += flow.direction * flow.amountCents;
      if (flow.month > group.monthMax) {
        group.monthMax = flow.month;
      }
      journalGroups.set(key, group);
    }
  }

  // Journal agrégé (règle S7d d'Olivier) : trié STRICTEMENT par date
  // simulée, la plus récente en tête — jamais un flux ancien après un
  // flux récent, quelle que soit l'affaire — puis affaire et phase à
  // date égale.
  const journalRows = [...journalGroups.values()]
    .sort(
      (a, b) =>
        b.monthMax - a.monthMax ||
        a.dealName.localeCompare(b.dealName) ||
        (PHASE_ORDER[a.phase] ?? 9) - (PHASE_ORDER[b.phase] ?? 9)
    )
    .map((group) => ({
      key: `${group.step}|${group.dealName}|${group.phase}`,
      step: group.step,
      monthMax: group.monthMax,
      label: `${group.dealName} — ${journalLabel(group.phase, group.count, group.spv)}`,
      amountCents: group.amountCents,
    }));

  // Valeur totale (règle S7c) : trésorerie + capital engagé = la
  // vraie richesse du joueur. Attention : ce n'est PAS « enveloppe +
  // gains encaissés » — le KPI recettes (S10q) est un cumul brut
  // indépendant des souscriptions, l'identité ne tient que pour le
  // net réel (recettes − mises débitées).
  const valeurTotale = membership.cashCents + capitalEngage;
  const perf =
    ((valeurTotale - INITIAL_CASH_CENTS) / INITIAL_CASH_CENTS) * 100;

  // Blocs compacts : avancement et statut au présent simulé.
  const blocks: PositionBlock[] = positions.map((position) => {
    const deal = position.deal;
    const type = TYPE_LABELS[deal.type] ?? {
      label: deal.type,
      badgeClass: "b-cap",
    };
    const entries = deal.scheduleEntries.map(toEngineEntry);
    const revealed = deal.events
      .filter((event) => event.isRevealed)
      .map(toEngineEvent);
    const transformed = applyEvents(entries, revealed);
    const segments = timelineSegments(entries, revealed);
    const baseSegments = timelineSegments(entries, []);

    const origin = deal.appearAtStep * duration;
    const nowRelatif = nowMonth - origin;
    const dureeTotale =
      segments.length > 0
        ? Math.max(...segments.map((segment) => segment.endMonth))
        : 1;
    const progressPercent =
      nowRelatif <= 0
        ? 0
        : Math.min(100, Math.round((nowRelatif / dureeTotale) * 100));

    const encaisse = encaisseParAffaire.get(deal.id) ?? 0;
    // Part du joueur dans l'affaire (retour Olivier 04/12) : le
    // pourcentage souscrit, affiché à côté du badge produit.
    const partPct =
      deal.targetAmountCents > 0
        ? Math.round((position.investedCents / deal.targetAmountCents) * 100)
        : 0;
    // Gains encaissés du joueur sur CETTE affaire au présent simulé
    // (règle v6 : recettes échues en entier, closing net de la
    // souscription) : même définition que le KPI, par position —
    // c'est le gain réellement encaissé avec son pourcentage, à
    // confronter au potentiel du bloc.
    const gainsEncaissesPosition = positionGainsCents(
      fluxParPosition.get(position.id) ?? [],
      position.investedCents,
      nowMonth,
      nowMonth >= HORIZON_MONTHS
    );
    // Potentiel NET du capital engagé (passe S10p) : même définition
    // que le KPI « Gains potentiels » — les flux futurs rendent le
    // capital en même temps que les gains, le brut (+282 620 sur la
    // sortie d'une mise de 100 000 €) ne se lit pas comme un gain et
    // la somme des blocs ne retombait pas sur le KPI.
    let potentielNet = 0;
    let nonDebite = 0;
    for (const flow of fluxParPosition.get(position.id) ?? []) {
      if (flow.month >= nowMonth) {
        if (flow.direction < 0) {
          nonDebite += flow.amountCents;
        }
        potentielNet += flow.direction * flow.amountCents;
      }
    }
    if (position.status === "ACTIVE") {
      potentielNet -= position.investedCents - nonDebite;
    }

    // Statut au présent simulé : phase de l'affaire en cours, retard
    // détecté par comparaison échéancier de base vs transformé.
    let statusLabel = "clôturée";
    let statusClass = "st ok";
    let detail = "";
    if (position.status === "LOST") {
      statusLabel = "perdue";
      statusClass = "st ko";
    } else if (position.status === "ACTIVE") {
      const segment = segments.find(
        (candidate) =>
          nowRelatif >= candidate.startMonth && nowRelatif < candidate.endMonth
      );
      const loyersTotal = transformed.filter(
        (entry) => entry.phase === "LOYER"
      ).length;
      const loyersVerses = transformed.filter(
        (entry) => entry.phase === "LOYER" && entry.monthIndex <= nowRelatif
      ).length;
      const baseLoyers = baseSegments.find((s) => s.phase === "LOYER");
      const loyers = segments.find((s) => s.phase === "LOYER");
      const retarde =
        loyers !== undefined &&
        baseLoyers !== undefined &&
        loyers.startMonth > baseLoyers.startMonth;
      if (segment === undefined || nowRelatif < 0) {
        statusLabel = "commande";
        statusClass = "st todo";
        detail = `engagée à l'étape É${position.takenAtStep + 1}`;
      } else if (segment.phase === "ACOMPTE") {
        statusLabel = "en fabrication";
        statusClass = "st todo";
        detail = `acomptes ${segment.entryCount}/5`;
      } else if (segment.phase === "AVANCEMENT") {
        statusLabel = "en avancement";
        statusClass = "st ok";
        detail = retarde ? "livraison retardée" : "en cours";
      } else if (segment.phase === "LOYER") {
        statusLabel = "en service";
        statusClass = "st ok";
        detail = `loyers ${loyersVerses}/${loyersTotal}`;
        if (retarde) detail += " · retard";
      } else {
        statusLabel = "en sortie";
        statusClass = "st ok";
        detail = segment.phase === "VR" ? "option de cession" : "sortie";
      }
    } else {
      detail = "soldée à l'horizon";
    }

    let gainClass = "neutral";
    let gainLabel = "en cours";
    if (position.status === "LOST") {
      gainClass = "down";
      gainLabel = `−${euros(
        Math.max(0, position.investedCents - encaisse)
      )} (perdue)`;
    } else if (position.status === "CLOSED") {
      // Affaire soldée : le gain encaissé est le mot de la fin, le
      // potentiel est derrière elle. Deux cas de figure (retour
      // Olivier 21/12, bug 4 GAU-001) :
      // - closing ÉCHU dans la fenêtre du jeu (VR ou SORTIE avant
      //   l'horizon) : net = encaissé brut - souscription, comme
      //   toujours.
      // - closing AU-DELÀ de l'horizon (affaire apparue tard au
      //   catalogue, sa restitution tombe après la fin de partie) :
      //   l'apport n'est PAS déduit, le joueur touchera sa
      //   restitution hors partie ; on affiche les seuls gains
      //   perçus pendant la période. C'est la stratégie du jeu :
      //   investir tard immobilise l'apport au-delà de la partie,
      //   garder sa trésorerie permet de gagner.
      const closingEchu = (fluxParPosition.get(position.id) ?? []).some(
        (flow) =>
          (flow.phase === "VR" || flow.phase === "SORTIE") &&
          flow.month < nowMonth
      );
      const net = closingEchu
        ? encaisse - position.investedCents
        : encaisse;
      gainClass = net >= 0 ? "up" : "down";
      gainLabel =
        net >= 0
          ? `encaissé +${euros(net)}`
          : `encaissé −${euros(-net)}`;
    } else if (potentielNet > 0) {
      // Retour Olivier 04/12 : « potentiel » puis « encaissé », le
      // gain déjà réalisé par le joueur avec sa part, côté à côté.
      gainClass = "up";
      gainLabel = `potentiel +${euros(potentielNet)} — encaissé +${euros(
        gainsEncaissesPosition
      )}`;
    } else if (gainsEncaissesPosition > 0) {
      gainClass = "up";
      gainLabel = `encaissé +${euros(gainsEncaissesPosition)}`;
    }

    return {
      dealId: deal.id,
      dealName: deal.name,
      typeLabel: type.label,
      badgeClass: type.badgeClass,
      isCoupDeCoeur: deal.isCoupDeCoeur,
      investedCents: position.investedCents,
      partPct,
      progressPercent,
      statusLabel,
      statusClass,
      detail,
      gainClass,
      gainLabel,
    };
  });

  // Courbe de valeur en escalier (une marche par jalon).
  const lastValidatedStep = steps
    .filter((step) => step.status === "CLOSED")
    .reduce<number | null>((max, step) => (max === null || step.step > max ? step.step : max), null);
  // Passe S10q (retour Olivier, 01/12) : la barre du PRÉSENT — celle
  // du dernier jalon validé (ou la 1re au jalon T0 en cours) — doit
  // être le REFLET EXACT des blocs et des KPIs. Le moteur historise
  // l'état en FIN de fenêtre de chaque jalon et EXCLUT les positions
  // prises au jalon courant (pas encore débitées) : la barre du
  // présent affichait donc la trésorerie réelle (91 k€) au lieu de la
  // disponible (85,6 k€) et des potentiels sans les prises en cours.
  // On remplace donc ses trois segments par les valeurs mêmes des
  // KPIs : une seule source de vérité, divergence structurellement
  // impossible. Les barres suivantes restent des projections (fin
  // de fenêtre, positions du jalon débitées) et gardent l'invariant
  // S7f : le total ne bouge qu'à l'entrée sur une affaire ou à la
  // révélation d'un aléa.
  const presentBarIndex =
    currentStep === null ? null : Math.max(0, currentStep - 1);
  const points = portfolioBars({
    initialCashCents: INITIAL_CASH_CENTS,
    stepDurationMonths: duration,
    stepCount: steps.length,
    lastValidatedStep,
    positions: positions.map((position) => ({
      takenAtStep: position.takenAtStep,
      flows: fluxParPosition.get(position.id) ?? [],
    })),
  }).map((point, index) =>
    index === presentBarIndex
      ? {
          ...point,
          cashCents: tresoDispo,
          engagedCents: capitalEngage,
          potentialCents: gainsPotentiels,
          // La barre du présent est un état réel, pas une projection.
          projected: false,
        }
      : point
  );

  // Dates simulées : l'horloge de la session part de sa création.
  const sessionStart = membership.session.createdAt;
  const simDate = (month: number): string =>
    new Intl.DateTimeFormat("fr-FR", { month: "short", year: "numeric" }).format(
      new Date(sessionStart.getFullYear(), sessionStart.getMonth() + month, 1)
    );

  const subtitle =
    currentStep === null
      ? `Partie terminée · mode simulation`
      : `Étape ${currentStep + 1}/5 · mode simulation`;

  // Géométrie du bar-graphe empilé (brique S7e, repère 460 × 380) :
  // viewBox calibré sur la largeur réelle de rendu (~442 px) pour
  // que 1 unité SVG ≈ 1 pixel et des étiquettes lisibles. Une seule
  // colonne par jalon, segments empilés trésorerie/positions/
  // potentiels ancrés sur l'axe zéro, le total maximal calé sur le
  // plafond du conteneur.
  const W = 460;
  const H = 380;
  const PAD_L = 46;
  const PAD_R = 6;
  const PAD_T = 22;
  const PAD_B = 36;
  const colW = (W - PAD_L - PAD_R) / Math.max(1, points.length);
  const barW = Math.min(54, colW * 0.62);
  const seriesMax = Math.max(
    INITIAL_CASH_CENTS,
    // Total de chaque colonne (richesse projetée) et, par sécurité
    // d'échelle, trésorerie + engagé : les gains nets d'une colonne
    // peuvent être négatifs (affaire qui ne rembourse pas sa mise),
    // le rendu borne le segment à zéro mais garde le total exact.
    ...points.map((point) =>
      Math.max(
        point.cashCents + point.engagedCents + point.potentialCents,
        point.cashCents + point.engagedCents
      )
    )
  );
  const range = Math.max(1, seriesMax);
  const y = (value: number): number =>
    PAD_T + ((seriesMax - value) / range) * (H - PAD_T - PAD_B);
  // Centre de la colonne du jalon.
  const xOf = (step: number): number => PAD_L + colW * (step + 0.5);
  // Valeur arrondie en kilo-euros (étiquettes du graphe).
  const kEuros = (cents: number): number => Math.round(cents / 100_000);

  // Colonnes empilées : segments du bas vers le haut (trésorerie,
  // positions, gains potentiels), chacun avec sa position et sa
  // hauteur — l'étiquette n'est posée que si le segment est assez
  // haut pour la porter.
  const columns = points.map((point) => {
    let stacked = 0;
    const segments = CHART_SERIES.map((series) => {
      const value = series.value(point);
      const segment = {
        key: series.key,
        label: series.label,
        color: series.color,
        valueCents: value,
        yTop: y(stacked + value),
        height: y(stacked) - y(stacked + value),
      };
      stacked += value;
      return segment;
    });
    return { point, segments, totalCents: stacked };
  });

  return (
    <PlayerShell
      active="portefeuille"
      userName={user.name ?? ""}
      subtitle={subtitle}
    >
      <StepBand
        steps={membership.session.sessionSteps}
        currentStep={currentStep}
        playerStatus={
          playerStep === null
            ? currentStep === null
              ? null
              : "PENDING"
            : playerStep.status
        }
        positionsCount={panierCount}
        stepFrozen={stepStatus !== null && stepStatus !== "OPEN"}
        confirmedAt={playerStep?.confirmedAt ?? null}
      />

      {currentStep === null ? (
        <div className="encadre">
          <b>Session terminée.</b> La résolution finale a soldé toutes vos
          positions : consultez votre{" "}
          <Link href="/bilan">bilan de fin de partie</Link> (historique,
          gains affaire par affaire et classement du club).
        </div>
      ) : null}

      <div className="fond-top">
        <div className="kpis kpis-4">
          <div className="kpi">
            <div className="l">Trésorerie (réinvestissable)</div>
            <div className="v">{euros(tresoDispo)}</div>
            <div className="d neutral">
              {tresoDispo !== membership.cashCents
                ? "positions engagées déduites"
                : "dort si non investie"}
            </div>
          </div>
          <div className="kpi">
            <div className="l">Gains potentiels</div>
            <div className="v">{euros(gainsPotentiels)}</div>
            <div
              className={
                gainsPotentiels > 0
                  ? "d up"
                  : gainsPotentiels < 0
                    ? "d down"
                    : "d neutral"
              }
            >
              nets du capital engagé
            </div>
          </div>
          <div className="kpi">
            <div className="l">Gains encaissés</div>
            <div className="v">{euros(gainsEncaisses)}</div>
            <div className={gainsEncaisses > 0 ? "d up" : "d neutral"}>
              recettes échues en entier, closing net de la souscription
            </div>
          </div>
          <div className="kpi">
            <div className="l">Valeur totale</div>
            <div className="v">{euros(valeurTotale)}</div>
            <div className={perf > 0 ? "d up" : perf < 0 ? "d down" : "d neutral"}>
              {perf === 0
                ? "vs 200 k€ de départ"
                : `${perf > 0 ? "+" : "−"}${percent(Math.abs(perf))} vs 200 k€`}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <h2 className="card-t">
          Mes positions — compactes ({blocks.length})
        </h2>
        {blocks.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            Aucune position pour l&apos;instant. Ouvrez une fiche affaire au
            catalogue puis « Prendre position » : vos positions suivront ici,
            bloc par bloc, avec leur avancement et leurs gains.
          </p>
        ) : (
          <div className="pos-wrap">
            <div className="pos-grid">
              {blocks.map((block) => (
                <Link
                  key={block.dealId}
                  className="pos"
                  href={`/affaires/${block.dealId}`}
                >
                  <div className="t">
                    {block.dealName}
                    {block.isCoupDeCoeur ? <span className="star">★</span> : null}
                    <span className={`badge ${block.badgeClass}`}>
                      {block.typeLabel}
                    </span>
                    <span className="pos-part">— {block.partPct} %</span>
                  </div>
                  <div className="mini-j">
                    <i style={{ width: `${block.progressPercent}%` }} />
                  </div>
                  <div className="d">
                    <span className={block.statusClass}>{block.statusLabel}</span>
                    {block.detail ? <> · {block.detail}</> : null}
                  </div>
                  <div className="v">
                    {euros(block.investedCents)} ·{" "}
                    <span className={block.gainClass}>{block.gainLabel}</span>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        )}
        {blocks.length > 0 ? (
          <p className="muted small" style={{ margin: "10px 0 0" }}>
            Au-delà de six positions, la liste défile dans ce bloc. Chaque
            bloc ouvre la fiche affaire complète.
          </p>
        ) : null}
      </div>

      <div className="grid2">
        <div className="card">
          <h3 className="card-t">Trésorerie, positions et gains par étape</h3>
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: "block" }}>
            {/* Lignes de référence : plafond (= total maximal),
                tiers et axe zéro — les colonnes descendent jusqu'à
                l'axe, en bas du conteneur. */}
            {[seriesMax, seriesMax * (2 / 3), seriesMax / 3, 0].map(
              (value, index) => (
                <g key={index}>
                  <line
                    x1={PAD_L}
                    y1={y(value)}
                    x2={W - PAD_R}
                    y2={y(value)}
                    stroke={value === 0 ? "#94a3b8" : "#e2e8f0"}
                  />
                  <text x={4} y={y(value) + 4} fontSize={11} fill="#94a3b8">
                    {kEuros(value)} k€
                  </text>
                </g>
              )
            )}
            {columns.map(({ point, segments, totalCents }) => (
              <g key={point.step} opacity={point.projected ? 0.5 : 1}>
                {segments.map((segment) => (
                  <g key={segment.key}>
                    <rect
                      x={xOf(point.step) - barW / 2}
                      y={segment.yTop}
                      width={barW}
                      height={Math.max(0, segment.height)}
                      fill={segment.color}
                    >
                      <title>
                        {`${segment.label} · É${point.step + 1}${point.projected ? " (prévu)" : ""} : ${euros(segment.valueCents)}`}
                      </title>
                    </rect>
                    {segment.valueCents > 0 && segment.height >= 15 ? (
                      <text
                        x={xOf(point.step)}
                        y={segment.yTop + segment.height / 2 + 4}
                        fontSize={10.5}
                        fontWeight={600}
                        fill={segment.key === "potential" ? "#1f2937" : "#ffffff"}
                        textAnchor="middle"
                      >
                        {kEuros(segment.valueCents)}
                      </text>
                    ) : null}
                  </g>
                ))}
                {/* Total de la colonne, au-dessus du segment le plus
                    haut ; ellipse orange pointillée autour du total
                    des étapes de souscription. */}
                <text
                  x={xOf(point.step)}
                  y={y(totalCents) - 6}
                  fontSize={11}
                  fontWeight={700}
                  fill="#334155"
                  textAnchor="middle"
                >
                  {kEuros(totalCents)} k€
                </text>
                {point.newPositions > 0 ? (
                  <ellipse
                    cx={xOf(point.step)}
                    cy={y(totalCents) - 9.5}
                    rx={19}
                    ry={9}
                    fill="none"
                    stroke="#d97706"
                    strokeWidth={1.5}
                    strokeDasharray="2,2"
                  >
                    <title>
                      {`Nouvelle souscription à l'étape É${point.step + 1}`}
                    </title>
                  </ellipse>
                ) : null}
                <text
                  x={xOf(point.step)}
                  y={H - PAD_B + 15}
                  fontSize={10.5}
                  fontWeight={600}
                  fill={point.projected ? "#cbd5e1" : "#475569"}
                  textAnchor="middle"
                >
                  É{point.step + 1}
                  {point.projected ? " (prévu)" : ""}
                </text>
                <text
                  x={xOf(point.step)}
                  y={H - PAD_B + 28}
                  fontSize={10}
                  fill={point.projected ? "#cbd5e1" : "#64748b"}
                  textAnchor="middle"
                >
                  {simDate(point.month)}
                </text>
              </g>
            ))}
          </svg>
          {/* Légende en bas du conteneur (brique S7e : sous le
              graphe, elle ne prend plus la première place). */}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "center",
              gap: "4px 16px",
              fontSize: 12,
              color: "#475569",
              margin: "10px 0 0",
            }}
          >
            {CHART_SERIES.map((series) => (
              <span
                key={series.key}
                style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
              >
                <i
                  style={{
                    display: "inline-block",
                    width: 11,
                    height: 11,
                    borderRadius: 2,
                    background: series.color,
                  }}
                />
                {series.label}
              </span>
            ))}
          </div>
          <div className="courbe-note">
            Une colonne par étape, segments empilés (bas → haut) :
            trésorerie, capital engagé, gains potentiels NETS du
            capital engagé (les flux futurs rendent le capital — VR,
            sortie — en même temps que les gains). Le total = richesse
            projetée : il ne bouge qu&apos;à la prise d&apos;une
            nouvelle affaire (son profit attendu) ou à la révélation
            d&apos;un aléa. Ellipse orange pointillée = étape de
            souscription. Étapes estompées = projections (aléas non
            révélés possibles).
          </div>
        </div>

        <div className="card">
          <h3 className="card-t">Journal de trésorerie</h3>
          {journalRows.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Aucun flux pour l&apos;instant : votre journal se remplit à
              chaque validation d&apos;étape par l&apos;animateur.
            </p>
          ) : (
            <div className="journal-wrap">
              <table className="fin-table">
                <tbody>
                  {journalRows.map((row) => (
                    <tr key={row.key}>
                      <td className="j-date">
                        É{row.step + 1} · {simDate(row.monthMax)}
                      </td>
                      <td>{row.label}</td>
                      <td className="r">
                        <span className={row.amountCents >= 0 ? "up" : "down"}>
                          {row.amountCents >= 0 ? "+" : "−"}
                          {euros(Math.abs(row.amountCents))}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted small" style={{ margin: "10px 0 0" }}>
            Flux regroupés par étape, affaire et phase puis triés par
            date, la plus récente en premier : une écriture par
            événement (« Loyers (4 mois) », « Souscription (3
            acomptes) »), une étape sans loyer versé sur une affaire se
            voit directement. Le journal déroule l&apos;ensemble de la
            partie ; le détail mensuel et les confirmations d&apos;ordre
            sont archivés dans « Mes documents ».
          </p>
        </div>
      </div>
    </PlayerShell>
  );
}
