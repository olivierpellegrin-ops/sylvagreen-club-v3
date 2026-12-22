import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { requireAnimationSession } from "@/lib/animSession";
import { prisma } from "@/lib/db";
import { maxSubscribers } from "@/lib/engine/projection";
import {
  canForceCloseDeal,
  canReopenDeal,
  isDealEditable,
} from "@/lib/dealGuards";
import {
  ADMIN_REGIONS,
  eventScriptItemSchema,
  filterReadyDeals,
  regionChips,
  sortReadyDeals,
} from "@/lib/readyDeals";
import { euros } from "@/lib/format";

import BoShell from "@/components/animation/BoShell";
import BoTabs from "@/components/animation/BoTabs";
import EditorForm, { type EditorInitial } from "@/components/animation/EditorForm";
import ModalEsc from "@/components/animation/ModalEsc";
import PendingButton from "@/components/PendingButton";

import { revealEventAction } from "../actions";
import {
  deleteDealAction,
  forceCloseDealAction,
  reopenDealAction,
  updateDealAction,
} from "./actions";
import {
  deleteReadyDealAction,
  duplicateToStockAction,
  importClubDealsToStockAction,
  setClubRegionAction,
  simulateReadyDealAction,
  updateReadyDealAction,
} from "./actions-stock";

// Vue « Affaires » v2 (maquette BO-9 v2 + pop-up BO-10 v2, spec §6.2
// et §6.3, briques G2-G3) : DEUX PANNEAUX À CODES COULEURS côte à
// côte —
//   - à gauche, le STOCK des affaires prêtes à simuler : GLOBAL
//     pour une session sans club (démos d'origine), AFFECTÉ AU CLUB
//     sinon (règle R-AFF du 22/12 : seules les affaires affectées
//     par l'ADMINISTRATEUR depuis la Console des clubs du BO Zoho
//     y figurent, la garde serveur de simulateReadyDealAction
//     applique la même règle) ; orange = NOUVELLE, édition
//     obligatoire avant simulation (garde R1) ; verte = PRÊTE,
//     simulable dans le club sélectionné ;
//   - à droite, les affaires SIMULÉES du club sélectionné, par ordre
//     d'apparition (S10r), jauge de souscription, lecture seule dès
//     engagement (R4).
// L'édition se fait en POP-UP BLOQUANTE par-dessus cette vue (?edit=
// ready:… ou ?edit=deal:…) : l'ancienne page « Éditeur » a disparu
// (spec §6.1, nav 5 vues). La pop-up porte l'intégralité des
// données (carte d'identité, calibrage avec dérivés en direct, détail
// du montage bancaire, script E1-E3, mini-Gantt) et centralise les
// actions : Dupliquer (arbitrage D-G4 : LA création manuelle, la
// copie retombe dans le stock), Forcer la clôture, Rouvrir, Simuler
// dans ce club. Sortie uniquement par Enregistrer ou Annuler
// (Échap = Annuler).

const TYPE_BADGES: Record<string, { label: string; cls: string }> = {
  CREDIT_BAIL: { label: "Crédit-bail", cls: "b-cb" },
  CAPITAL: { label: "Capital", cls: "b-cap" },
  PRET_PARTICIPATIF: { label: "Participatif", cls: "b-cap" },
};

function typeBadge(type: string) {
  const badge = TYPE_BADGES[type] ?? { label: type, cls: "b-cb" };
  return <span className={`badge ${badge.cls}`}>{badge.label}</span>;
}

// Date courte « JJ/MM » pour les lignes du stock.
function dateCourte(date: Date): string {
  return date.toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
  });
}

// Montant lisible en k€ (arrondi) pour les lignes du stock.
function montantK(cents: number | null): string {
  if (cents === null) return "montant à définir";
  return `${Math.round(cents / 100_000)} k€`;
}

// URL d'édition : la vue Affaires + la pop-up, contexte (club
// sélectionné + filtre région) préservé pour qu'Annuler, Enregistrer
// ou Échap reviennent exactement où l'animateur était.
function editHref(
  context: { club: string; region: string },
  edit: string
): string {
  const params = new URLSearchParams();
  if (context.club !== "") params.set("club", context.club);
  if (context.region !== "" && context.region !== "all") {
    params.set("region", context.region);
  }
  params.set("edit", edit);
  return `/animation/affaires?${params.toString()}`;
}

// URL de confirmation de suppression (retour Olivier 06/12) : même
// contexte (club sélectionné + filtre région), la pop-up de
// confirmation s'ouvre À LA PLACE de la pop-up d'édition — un seul
// voile bloquant à la fois.
function supHref(
  context: { club: string; region: string },
  sup: string
): string {
  const params = new URLSearchParams();
  if (context.club !== "") params.set("club", context.club);
  if (context.region !== "" && context.region !== "all") {
    params.set("region", context.region);
  }
  params.set("sup", sup);
  return `/animation/affaires?${params.toString()}`;
}

// Mappage d'une affaire du stock vers le formulaire de la pop-up :
// les nulls deviennent des valeurs à compléter par l'animateur (R2,
// l'édition obligatoire les porte forcément après enregistrement).
function readyDealToEditorInitial(
  readyDeal: {
    name: string;
    beneficiary: string | null;
    productType: "CREDIT_BAIL" | "CAPITAL" | "PRET_PARTICIPATIF" | null;
    descriptionActivity: string | null;
    descriptionEquipment: string | null;
    credibilityNote: number | null;
    riskLevel: string | null;
    favourite: boolean;
    targetAmountCents: number | null;
    durationMonths: number | null;
    targetIrr: number | null;
    appearAtStep: number;
    region: string | null;
    eventScript: unknown;
  }
): EditorInitial {
  // Le script sérialisé est revalidé : items invalides = formulés
  // vides (le stock d'essai peut venir de l'import, jamais d'un
  // éditeur malveillant).
  const parsedScript = eventScriptItemSchema
    .array()
    .max(5)
    .safeParse(readyDeal.eventScript ?? []);
  const script = parsedScript.success ? parsedScript.data : [];
  return {
    name: readyDeal.name,
    beneficiary: readyDeal.beneficiary ?? "",
    type: readyDeal.productType ?? "CREDIT_BAIL",
    activityDescription: readyDeal.descriptionActivity ?? "",
    assetDescription: readyDeal.descriptionEquipment ?? "",
    credibilityNote: readyDeal.credibilityNote ?? 0,
    riskProfile: readyDeal.riskLevel ?? "B",
    isCoupDeCoeur: readyDeal.favourite,
    // Montant souscrit en euros (retour Olivier 07/12) : ÷100 pour
    // tous les types, comme le FO (l'ancienne dérivation crédit-bail
    // ÷1000 affichait 7 200 € au lieu de 72 000 € sur Lesbats).
    amountEuros:
      readyDeal.targetAmountCents === null
        ? 0
        : Math.round(readyDeal.targetAmountCents / 100),
    durationMonths: readyDeal.durationMonths ?? 0,
    expectedTriPercent: readyDeal.targetIrr ?? 0,
    appearAtStep: readyDeal.appearAtStep,
    region: readyDeal.region,
    events: script.map((event) => ({
      anchor: String(event.anchorMonth),
      type: event.type,
      label: event.label,
      transform: event.transformation,
      param:
        event.transformationParam === null
          ? ""
          : String(event.transformationParam),
    })),
  };
}

// Bandeau des refus de simulation (retour recette 17/12) : mapping
// des codes renvoyés par simulateReadyDealAction via ?erreur=<code>.
// Même pattern inline que le bandeau de la vue Session (aucune
// classe CSS dédiée à maintenir).
const ERREURS_SIMULER: Record<string, string> = {
  simulee:
    "Cette affaire est déjà simulée dans ce club : une seule copie par club, elle figure dans le panneau « simulées » ci-dessous.",
  nouvelle:
    "Pas d'édition, pas de simulation : cette affaire est NOUVELLE, éditez-la et enregistrez-la d'abord.",
  incomplete:
    "Données incomplètes : complétez le type, le montant, la durée et la note à l'édition avant de simuler.",
  calibrage:
    "Calibrage invalide : l'échéancier standard ne peut pas être généré (montant, durée ou TRI à corriger à l'édition).",
  introuvable: "Affaire du stock introuvable.",
  club: "Club introuvable.",
  nonaffectee:
    "Affaire non affectée à ce club par l'administrateur (règle R-AFF) : demandez l'affectation depuis le back-office Affaires Zoho, onglet Clubs → Console des clubs.",
};

function SimulerErreur({ code }: { code: string }) {
  const message = ERREURS_SIMULER[code] ?? "La simulation a été refusée.";
  return (
    <p
      style={{
        margin: "0 0 16px",
        padding: "10px 14px",
        borderRadius: 10,
        border: "1px solid #d9534f",
        background: "#fdecea",
        color: "#8a1f1f",
        fontSize: 13.5,
        fontWeight: 600,
      }}
    >
      {message}
    </p>
  );
}

export default async function AffairesPage({
  searchParams,
}: {
  searchParams: Promise<{
    club?: string;
    region?: string;
    edit?: string;
    sup?: string;
    statut?: string;
    erreur?: string;
  }>;
}) {
  const { animUser, sessionId } = await requireAnimationSession();
  if (!sessionId) {
    redirect("/animation");
  }
  const mySessionId = sessionId;

  const params = await searchParams;
  // Club sélectionné dans le sélecteur (défaut : le club de
  // l'animateur connecté).
  const selectedId =
    typeof params.club === "string" && params.club !== ""
      ? params.club
      : mySessionId;
  const regionFilter =
    typeof params.region === "string" && params.region !== ""
      ? params.region
      : "all";
  const context = { club: selectedId, region: regionFilter };

  // Paramètre d'édition de la pop-up bloquante : ?edit=ready:<id>
  // (affaire du stock) ou ?edit=deal:<id> (affaire simulée du club
  // sélectionné). Un paramètre mal formé est ignoré.
  let editKind: "ready" | "deal" | null = null;
  let editId: string | null = null;
  if (typeof params.edit === "string") {
    const match = params.edit.match(/^(ready|deal):([A-Za-z0-9_-]+)$/);
    if (match) {
      editKind = match[1] as "ready" | "deal";
      editId = match[2];
    }
  }
  const statutInvalide = params.statut === "invalide";
  // Bandeau des refus de « Simuler dans ce club » (retour recette
  // 17/12) : l'action serveur redirige avec ?erreur=<code> au lieu
  // de lever une exception qui crashe la page.
  const erreurSimuler =
    typeof params.erreur === "string" && params.erreur !== ""
      ? params.erreur
      : null;

  // Paramètre de confirmation de suppression (retour Olivier
  // 06/12) : ?sup=deal:<id> (affaire simulée du club sélectionné)
  // ou ?sup=ready:<id> (affaire du stock global). Un paramètre mal
  // formé est ignoré.
  let supKind: "ready" | "deal" | null = null;
  let supId: string | null = null;
  if (typeof params.sup === "string") {
    const match = params.sup.match(/^(ready|deal):([A-Za-z0-9_-]+)$/);
    if (match) {
      supKind = match[1] as "ready" | "deal";
      supId = match[2];
    }
  }

  const [clubs, stock, clubSession] = await Promise.all([
    prisma.clubSession.findMany({
      select: { id: true, name: true, region: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.readyDeal.findMany({ orderBy: { pushedAt: "desc" } }),
    prisma.clubSession.findUnique({
      where: { id: selectedId },
      include: {
        sessionSteps: true,
        deals: {
          include: {
            events: true,
            positions: {
              select: { membershipId: true, investedCents: true },
            },
            cashTransactions: { select: { id: true } },
          },
        },
      },
    }),
  ]);
  if (!clubSession) {
    redirect("/login");
  }

  // ----- R-AFF (22/12, verrou 2, arbitrage Olivier) : le panneau
  // stock d'une session DE CLUB ne montre que les affaires AFFECTÉES
  // au club par l'administrateur (Console des clubs du BO Zoho,
  // verrou 1) — séparation totale entre clubs, mutualisation d'une
  // affaire sur plusieurs clubs restant une décision administrateur.
  // Les sessions SANS club (démos d'origine, clubId null) gardent le
  // stock global complet. La garde serveur de
  // simulateReadyDealAction applique la même règle : cet affichage
  // ne fait que refléter ce que le serveur laissera passer. -----
  const estSessionClub = clubSession.clubId !== null;
  const affectationsClub = clubSession.clubId !== null
    ? await prisma.clubAffaire.findMany({
        where: { clubId: clubSession.clubId, mode: "SIMULATION" },
        select: { affaireId: true, portee: true, federee: true },
      })
    : [];
  const affectationParId = new Map(
    affectationsClub.map((a) => [a.affaireId, a])
  );
  const stockVisible = estSessionClub
    ? stock.filter((deal) => affectationParId.has(deal.id))
    : stock;

  // ----- Données de la pop-up (G3, BO-10 v2) -----
  const modalReadyDeal =
    editKind === "ready" && editId !== null
      ? await prisma.readyDeal.findUnique({ where: { id: editId } })
      : null;
  const modalDeal =
    editKind === "deal" && editId !== null
      ? await prisma.deal.findUnique({
          where: { id: editId },
          include: {
            events: true,
            positions: { select: { investedCents: true } },
            _count: { select: { cashTransactions: true } },
          },
        })
      : null;
  // Une affaire simulée ne s'édite que depuis SON club : la pop-up
  // n'est pas un point d'entrée vers les affaires d'un autre club.
  const modalDealValid =
    modalDeal !== null && modalDeal.sessionId === selectedId
      ? modalDeal
      : null;

  // ----- Données des pop-ups de suppression (retour Olivier
  // 06/12) : une affaire simulée ne se supprime que depuis SON club
  // (même garde que l'édition) ; une affaire du stock encore
  // simulée quelque part ne se retire pas. -----
  const supDeal =
    supKind === "deal" && supId !== null
      ? await prisma.deal.findUnique({
          where: { id: supId },
          select: {
            id: true,
            name: true,
            sessionId: true,
            readyDealId: true,
            // G5d : montant affiché dans la confirmation (même ligne).
            targetAmountCents: true,
            positions: { select: { id: true } },
            _count: { select: { cashTransactions: true } },
          },
        })
      : null;
  const supDealValid =
    supDeal !== null && supDeal.sessionId === selectedId ? supDeal : null;
  const supReadyDeal =
    supKind === "ready" && supId !== null
      ? await prisma.readyDeal.findUnique({
          where: { id: supId },
          select: {
            id: true,
            name: true,
            region: true,
            // G5d : montant affiché dans la confirmation (même ligne).
            targetAmountCents: true,
          },
        })
      : null;
  // Retour Olivier 21/12 : le blocage d'un retrait du stock nomme
  // les clubs où l'affaire est encore simulée (le décompte global
  // ne disait pas où vivaient les copies) et la pop-up offre le
  // retrait forcé (copies supprimées club par club par l'action
  // serveur, drapeau forcer).
  const supReadyCopyRows =
    supKind === "ready" && supReadyDeal !== null
      ? await prisma.deal.findMany({
          where: { readyDealId: supReadyDeal.id },
          select: {
            id: true,
            session: { select: { id: true, name: true, region: true } },
          },
        })
      : [];
  const supReadyCopies = supReadyCopyRows.length;
  const supReadyClubMap = new Map<
    string,
    { name: string; region: string | null; count: number }
  >();
  for (const row of supReadyCopyRows) {
    const entry = supReadyClubMap.get(row.session.id);
    if (entry !== undefined) {
      entry.count += 1;
    } else {
      supReadyClubMap.set(row.session.id, {
        name: row.session.name,
        region: row.session.region,
        count: 1,
      });
    }
  }
  const supReadyClubLabels = [...supReadyClubMap.values()]
    .map((club) =>
      club.count > 1 ? `${club.name} (${club.count} simulations)` : club.name
    )
    .join(", ");

  const selectedClub = clubs.find((club) => club.id === selectedId) ?? null;
  const clubRegion = selectedClub?.region ?? null;

  // ----- Bandeau de synthèse : stock + club sélectionné -----
  const stockTotal = stockVisible.length;
  const stockNew = stockVisible.filter((deal) => deal.status === "NEW").length;
  const stockReady = stockTotal - stockNew;

  const duration = clubSession.stepDurationMonths;

  // Retour recette 17/12 : une même affaire du stock ne se simule
  // pas deux fois dans le club sélectionné (une copie par club).
  // Le bouton « Simuler dans ce club » de la carte ET de la pop-up
  // passe en désactivé avec infobulle — le title vit sur le <span>
  // enveloppant, Chrome/Edge n'en affiche pas sur un bouton
  // disabled (leçon G5).
  const simulatedReadyIds = new Set(
    clubSession.deals
      .map((deal) => deal.readyDealId)
      .filter((id): id is string => id !== null)
  );

  // ----- Lignes du panneau simulées (même logique que l'ancienne
  // vue : statuts, jauge, apparition S10r, prochain événement,
  // lecture seule dès engagement R4) -----
  interface LigneSim {
    id: string;
    nom: string;
    isCoupDeCoeur: boolean;
    type: string;
    note: number;
    appearAtStep: number;
    apparition: string;
    statut: string;
    statutCls: string;
    jaugePct: number | null;
    nbJoueurs: number;
    engagee: boolean;
    nextEvent: { id: string; label: string; etape: number } | null;
  }

  const lignesSim: LigneSim[] = clubSession.deals.map((deal) => {
    const nextEvents = deal.events
      .filter((event) => !event.isRevealed)
      .sort((a, b) => a.anchorMonth - b.anchorMonth);
    const nbJoueurs = deal.positions.length;
    const souscritCents = deal.positions.reduce(
      (sum, position) => sum + position.investedCents,
      0
    );
    const capacite = maxSubscribers(
      deal.targetAmountCents,
      deal.partPerSubscriberCents
    );

    const apparition =
      deal.appearAtStep === 0
        ? "départ"
        : deal.status === "PROGRAMMED"
          ? `É${deal.appearAtStep + 1} (programmée)`
          : `É${deal.appearAtStep + 1} (entrante)`;

    let statut: string;
    let statutCls: string;
    if (deal.status === "PROGRAMMED") {
      statut = "programmée";
      statutCls = "chip-prog";
    } else if (deal.status === "CLOSED") {
      statut =
        souscritCents < deal.targetAmountCents
          ? `close · forcée à ${
              deal.targetAmountCents > 0
                ? Math.round((souscritCents / deal.targetAmountCents) * 100)
                : 0
            } %`
          : nextEvents.length > 0
            ? "close · suivi"
            : "close";
      statutCls = "chip-close";
    } else if (nextEvents.length > 0) {
      statut = "scénario en cours";
      statutCls = "chip-scen";
    } else {
      statut = "ouverte";
      statutCls = "chip-open";
    }

    const editable = isDealEditable(
      deal.status,
      deal.positions.length,
      deal.cashTransactions.length
    );

    return {
      id: deal.id,
      nom: deal.name,
      isCoupDeCoeur: deal.isCoupDeCoeur,
      type: deal.type,
      note: deal.credibilityNote,
      appearAtStep: deal.appearAtStep,
      apparition,
      statut,
      statutCls,
      jaugePct:
        deal.status === "PROGRAMMED" || capacite === 0
          ? null
          : Math.min(
              100,
              Math.round((souscritCents / deal.targetAmountCents) * 100)
            ),
      nbJoueurs,
      engagee: !editable,
      nextEvent: nextEvents[0]
        ? {
            id: nextEvents[0].id,
            label: nextEvents[0].label,
            etape: Math.floor(nextEvents[0].anchorMonth / duration) + 1,
          }
        : null,
    };
  });

  // S10r : tri par ordre d'apparition (le déroulé de la partie),
  // puis par nom.
  lignesSim.sort((a, b) => {
    if (a.appearAtStep !== b.appearAtStep) {
      return a.appearAtStep - b.appearAtStep;
    }
    return a.nom.localeCompare(b.nom);
  });

  const clubOuvertes = lignesSim.filter((l) => l.statut === "ouverte").length;
  const clubScen = lignesSim.filter((l) => l.statut === "scénario en cours").length;
  const clubCloses = lignesSim.filter((l) => l.statut.startsWith("close")).length;

  // ----- Stock : filtres région, tri région du club puis note -----
  // R-AFF (22/12) : pour une session de club, le filtre région ne
  // s'applique pas — une affectation administrateur est TOUJOURS
  // visible, quelle que soit sa portée (LOCALE, VOISINAGE, NATIONALE
  // confirmée ou fédérée).
  const chips = regionChips(stockVisible, clubRegion);
  const filteredStock = sortReadyDeals(
    estSessionClub
      ? stockVisible
      : filterReadyDeals(stockVisible, regionFilter, clubRegion),
    clubRegion
  );

  // ----- Région du club non définie : formulaire de saisie (spec
  // §5, la région pilote tri, badge doré et filtres) -----
  const clubSansRegion = selectedClub !== null && clubRegion === null;

  // ----- Pop-up : état, pastille et pied d'actions -----
  const closeHref =
    context.region === "all"
      ? `/animation/affaires?club=${encodeURIComponent(context.club)}`
      : `/animation/affaires?club=${encodeURIComponent(context.club)}&region=${encodeURIComponent(context.region)}`;

  // Boutons d'action du pied, partagés par les deux sources. Chaque
  // bouton soumet LE formulaire de la pop-up (formAction) avec
  // formNoValidate : Dupliquer ou Forcer la clôture ne doivent pas
  // être bloqués par des champs encore vides (une NOUVELLE n'a pas
  // encore son calibrage — c'est justement l'édition obligatoire).
  const dupButton = (kind: "ready" | "deal", id: string) => (
    <PendingButton
      type="submit"
      formNoValidate
      formAction={duplicateToStockAction.bind(null, kind, id)}
      className="bo-btn ghost small"
      title="La copie retombe dans le stock, en NOUVELLE (édition obligatoire avant simulation) : la pop-up s'ouvre directement dessus."
    >
      Dupliquer
    </PendingButton>
  );
  // Chrome/Edge n'affichent PAS l'infobulle title d'un bouton
  // disabled (constat G5, 07/12) : le title vit sur un <span>
  // englobant, qui reçoit le survol même bouton coupé.
  const disabledForceClose = (
    title: string
  ) => (
    <span title={title}>
      <button
        type="button"
        className="bo-btn ghost small"
        disabled
      >
        Forcer la clôture
      </button>
    </span>
  );
  const disabledReopen = (title: string) => (
    <span title={title}>
      <button
        type="button"
        className="bo-btn ghost small"
        disabled
      >
        Rouvrir
      </button>
    </span>
  );

  // ----- Rendu de la pop-up : une seule des deux sources -----
  let modal: ReactNode = null;
  if (modalReadyDeal !== null) {
    const isNew = modalReadyDeal.status === "NEW";
    const initial = readyDealToEditorInitial(modalReadyDeal);
    modal = (
      <>
        <ModalEsc href={closeHref} />
        <div className="overlay">
          <div className="modal">
            <div className="modal-head">
              <div>
                <div className="mt">
                  <span>Éditer — {modalReadyDeal.name}</span>
                  {isNew ? (
                    <span className="m-pill-new">
                      NOUVELLE · arrivée Zoho le {dateCourte(modalReadyDeal.pushedAt)} · édition obligatoire avant simulation
                    </span>
                  ) : (
                    <span className="m-pill-ok">PRÊTE · simulable dans n&apos;importe quel club</span>
                  )}
                </div>
                <span className="msub">
                  stock global · affaire prête à simuler · région{" "}
                  {modalReadyDeal.region ?? "inconnue"}
                </span>
              </div>
              <span className="esc">Pop-up bloquante · Échap = Annuler</span>
            </div>
            {statutInvalide ? (
              <p className="modal-err">
                Données invalides : vérifiez le nom, le bénéficiaire, le
                montant, la durée (12 mois minimum) et la note /20.
              </p>
            ) : null}
            <EditorForm
              action={updateReadyDealAction.bind(null, modalReadyDeal.id)}
              initial={initial}
              formId="deal-edit-form"
              stepDurationMonths={duration}
              notationSeed={modalReadyDeal.id}
              footer={
                <div className="modal-foot">
                  <input type="hidden" name="club" value={selectedId} />
                  <input type="hidden" name="regionFilter" value={regionFilter} />
                  <div className="fact">
                    {dupButton("ready", modalReadyDeal.id)}
                    {disabledForceClose("Réservé aux affaires simulées ouvertes du club.")}
                    {disabledReopen("Réservé aux affaires simulées closes sous 100 %.")}
                    {isNew ? (
                      <span title="Éditez et enregistrez l'échéancier avant de simuler.">
                        <button
                          type="button"
                          className="bo-btn small"
                          disabled
                        >
                          Simuler dans ce club
                        </button>
                      </span>
                    ) : simulatedReadyIds.has(modalReadyDeal.id) ? (
                      <span title="Déjà simulée dans ce club (une copie par club) : elle figure dans le panneau « simulées » de la vue.">
                        <button
                          type="button"
                          className="bo-btn small"
                          disabled
                        >
                          Simuler dans ce club
                        </button>
                      </span>
                    ) : (
                      <PendingButton
                        type="submit"
                        formNoValidate
                        formAction={simulateReadyDealAction.bind(
                          null,
                          modalReadyDeal.id,
                          selectedId
                        )}
                        className="bo-btn small"
                        title="Créer une copie de cette affaire dans le club sélectionné : échéancier standard régénéré par le moteur, script d'événements recopié."
                      >
                        Simuler dans ce club
                      </PendingButton>
                    )}
                    {/* G5d (retour Olivier 09/12, spec §6.3) : retrait
                        du stock centralisé dans la pop-up, même
                        confirmation que le bouton Supprimer de la
                        carte du stock. */}
                    <Link
                      href={supHref(context, `ready:${modalReadyDeal.id}`)}
                      className="bo-btn danger small"
                      title="Retirer définitivement cette affaire du stock global (mode actif) : une pop-up de confirmation s'ouvre."
                    >
                      Retirer du stock
                    </Link>
                  </div>
                  <div className="foot-right">
                    <Link href={closeHref} className="bo-btn ghost small">
                      Annuler
                    </Link>
                    <PendingButton type="submit" className="bo-btn small">
                      {isNew
                        ? "Enregistrer l'affaire → PRÊTE"
                        : "Enregistrer l'affaire"}
                    </PendingButton>
                  </div>
                </div>
              }
            />
          </div>
        </div>
      </>
    );
  } else if (modalDealValid !== null) {
    const deal = modalDealValid;
    const isMine = selectedId === mySessionId;
    // R4 : éditable = PROGRAMMÉE, ou OUVERTE sans aucune position ni
    // écriture (les affaires de départ restent corrigeables après un
    // reset, retour Olivier 04/12). Une affaire d'un autre club ne
    // s'édite jamais ici.
    const editable =
      isMine &&
      isDealEditable(
        deal.status,
        deal.positions.length,
        deal._count.cashTransactions
      );
    const souscritCents = deal.positions.reduce(
      (sum, position) => sum + position.investedCents,
      0
    );
    const souscritPct =
      deal.targetAmountCents > 0
        ? Math.min(
            100,
            Math.round((souscritCents / deal.targetAmountCents) * 100)
          )
        : 0;
    const canForceClose = isMine && canForceCloseDeal(deal.status);
    const canReopen =
      isMine &&
      canReopenDeal(deal.status, souscritCents, deal.targetAmountCents);

    const initial: EditorInitial = {
      name: deal.name,
      beneficiary: deal.beneficiary,
      type: deal.type,
      activityDescription: deal.activityDescription,
      assetDescription: deal.assetDescription,
      credibilityNote: deal.credibilityNote,
      riskProfile: deal.riskProfile,
      isCoupDeCoeur: deal.isCoupDeCoeur,
      // Montant souscrit en euros (retour Olivier 07/12) : ÷100
      // pour tous les types, comme le FO.
      amountEuros: Math.round(deal.targetAmountCents / 100),
      durationMonths: deal.durationMonths,
      expectedTriPercent: deal.expectedTriPercent,
      appearAtStep: deal.appearAtStep,
      region: deal.region,
      events: [...deal.events]
        .sort((a, b) => a.anchorMonth - b.anchorMonth)
        .slice(0, 5)
        .map((event) => ({
          anchor: String(event.anchorMonth),
          type: event.type,
          label: event.label,
          transform: event.transformation,
          param:
            event.transformationParam === null
              ? ""
              : String(event.transformationParam),
        })),
    };

    const apparitionTexte =
      deal.appearAtStep === 0 ? "départ" : `É${deal.appearAtStep + 1}`;

    modal = (
      <>
        <ModalEsc href={closeHref} />
        <div className="overlay">
          <div className={`modal${editable ? "" : " ro"}`}>
            <div className="modal-head">
              <div>
                <div className="mt">
                  <span>Éditer — {deal.name}</span>
                  {editable ? (
                    <span className="m-pill-ok">
                      SIMULÉE · éditable (aucune position, aucune écriture)
                    </span>
                  ) : isMine ? (
                    <span className="m-pill-ro">
                      ENGAGÉE · lecture seule — le journal des joueurs fait foi
                    </span>
                  ) : (
                    <span className="m-pill-ro">
                      LECTURE SEULE · affaire d&apos;un autre club
                    </span>
                  )}
                </div>
                <span className="msub">
                  club {clubSession.name} · affaire simulée ·{" "}
                  {!isMine
                    ? "consultation"
                    : editable
                      ? `apparition ${apparitionTexte}`
                      : `${deal.positions.length} joueur(s) engagé(s) · ${souscritPct} % souscrit`}
                </span>
              </div>
              <span className="esc">Pop-up bloquante · Échap = Annuler</span>
            </div>
            {statutInvalide ? (
              <p className="modal-err">
                Données invalides : vérifiez le nom, le bénéficiaire, le
                montant, la durée (12 mois minimum) et la note /20.
              </p>
            ) : null}
            <EditorForm
              action={updateDealAction.bind(null, deal.id)}
              initial={initial}
              formId="deal-edit-form"
              readOnly={!editable}
              stepDurationMonths={duration}
              notationSeed={deal.id}
              footer={
                <div className="modal-foot">
                  <input type="hidden" name="club" value={selectedId} />
                  <input type="hidden" name="regionFilter" value={regionFilter} />
                  <div className="fact">
                    {dupButton("deal", deal.id)}
                    {canForceClose ? (
                      <PendingButton
                        type="submit"
                        formNoValidate
                        formAction={forceCloseDealAction.bind(null, deal.id)}
                        className="bo-btn ghost small"
                        title="Boucler l'affaire à son niveau actuel : plus aucune souscription, les positions gardent leurs droits."
                      >
                        Forcer la clôture
                      </PendingButton>
                    ) : (
                      disabledForceClose("Réservé aux affaires simulées ouvertes du club.")
                    )}
                    {canReopen ? (
                      <PendingButton
                        type="submit"
                        formNoValidate
                        formAction={reopenDealAction.bind(null, deal.id)}
                        className="bo-btn ghost small"
                        title="Remettre la place en jeu : les joueurs peuvent à nouveau compléter l'affaire."
                      >
                        Rouvrir
                      </PendingButton>
                    ) : (
                      disabledReopen("Réservé aux affaires simulées closes sous 100 %.")
                    )}
                    {isMine ? (
                      <Link
                        href={supHref(context, `deal:${deal.id}`)}
                        className="bo-btn danger small"
                        title="Supprimer l'affaire du club : une pop-up de confirmation s'ouvre (remplacement dans les prêtes à simuler possible si l'affaire vient du stock)."
                      >
                        Supprimer
                      </Link>
                    ) : null}
                    <span title="Déjà simulée dans ce club (une copie par club).">
                      <button
                        type="button"
                        className="bo-btn small"
                        disabled
                      >
                        Simuler dans ce club
                      </button>
                    </span>
                  </div>
                  <div className="foot-right">
                    <Link href={closeHref} className="bo-btn ghost small">
                      Annuler
                    </Link>
                    {editable ? (
                      <PendingButton type="submit" className="bo-btn small">
                        Enregistrer l&apos;affaire
                      </PendingButton>
                    ) : (
                      <span title="Le journal des joueurs fait foi.">
                        <button
                          type="button"
                          className="bo-btn small"
                          disabled
                        >
                          Enregistrer l&apos;affaire
                        </button>
                      </span>
                    )}
                  </div>
                </div>
              }
            />
          </div>
        </div>
      </>
    );
  } else if (supDealValid !== null) {
    // Confirmation de suppression d'une affaire simulée (retour
    // Olivier 06/12) : les vieilles affaires concrétisées ou
    // refusées doivent pouvoir sortir du jeu, et surtout du mode
    // actif. La case « Replacer » (si l'affaire vient du stock)
    // remet l'origine dans les prêtes à simuler ; décochée, elle
    // est aussi retirée du stock (sauf si un autre club l'a
    // simulée).
    const hasEngagement =
      supDealValid.positions.length > 0 ||
      supDealValid._count.cashTransactions > 0;
    modal = (
      <>
        <ModalEsc href={closeHref} />
        <div className="overlay">
          <div className="modal confirm">
            <div className="modal-head">
              <div>
                <div className="mt">
                  <span>Supprimer — {supDealValid.name}</span>
                  <span className="m-pill-ro">DÉFINITIF</span>
                </div>
                <span className="msub">
                  affaire simulée · club {clubSession.name} · montant{" "}
                  {euros(supDealValid.targetAmountCents)}
                </span>
              </div>
              <span className="esc">Pop-up bloquante · Échap = Annuler</span>
            </div>
            <form action={deleteDealAction.bind(null, supDealValid.id)}>
              <input type="hidden" name="club" value={selectedId} />
              <input
                type="hidden"
                name="regionFilter"
                value={regionFilter}
              />
              <div className="confirm-body">
                <p>
                  L&apos;affaire simulée et tout son historique seront
                  définitivement supprimés du club : échéancier, script
                  d&apos;événements, {supDealValid.positions.length} position(s)
                  de joueur(s) et{" "}
                  {supDealValid._count.cashTransactions} écriture(s) de
                  trésorerie.
                </p>
                {hasEngagement ? (
                  <p className="confirm-warn">
                    Attention : des joueurs ont souscrit sur cette
                    affaire — leurs historiques de trésorerie seront
                    amputés des écritures liées. Réservé au nettoyage
                    des affaires concrétisées ou refusées, en fin de
                    parcours.
                  </p>
                ) : null}
                {supDealValid.readyDealId !== null ? (
                  <label className="confirm-check">
                    <input type="checkbox" name="replacer" defaultChecked />
                    <span>
                      Replacer l&apos;affaire d&apos;origine dans les « prêtes
                      à simuler » — décochée, elle est aussi retirée du
                      stock du mode actif (sauf si un autre club l&apos;a
                      simulée).
                    </span>
                  </label>
                ) : (
                  <p className="muted small">
                    Affaire sans origine dans le stock (catalogue de
                    départ) : seule la copie du club sera supprimée,
                    rien à replacer.
                  </p>
                )}
              </div>
              <div className="confirm-foot">
                <Link href={closeHref} className="bo-btn ghost small">
                  Annuler
                </Link>
                <PendingButton
                  type="submit"
                  className="bo-btn danger small"
                  title="Suppression définitive : l'affaire, ses positions, ses écritures, son échéancier et son script."
                >
                  Supprimer définitivement
                </PendingButton>
              </div>
            </form>
          </div>
        </div>
      </>
    );
  } else if (supReadyDeal !== null) {
    // Retrait d'une affaire du stock global (mode actif) : bloqué
    // si elle est encore simulée quelque part — le retrait passe
    // d'abord par ses simulations.
    modal = (
      <>
        <ModalEsc href={closeHref} />
        <div className="overlay">
          <div className="modal confirm">
            <div className="modal-head">
              <div>
                <div className="mt">
                  <span>Supprimer — {supReadyDeal.name}</span>
                  <span className="m-pill-ro">STOCK · MODE ACTIF</span>
                </div>
                <span className="msub">
                  affaire du stock · région {supReadyDeal.region ?? "inconnue"}
                  {" · "}
                  {supReadyDeal.targetAmountCents !== null
                    ? `montant ${euros(supReadyDeal.targetAmountCents)}`
                    : "montant à calibrer"}
                </span>
              </div>
              <span className="esc">Pop-up bloquante · Échap = Annuler</span>
            </div>
            {supReadyCopies > 0 ? (
              // Retrait forcé (retour Olivier 21/12) : les clubs où
              // la copie vit sont NOMMÉS (le blocage muet rendait le
              // retrait impossible quand les copies vivaient dans un
              // autre club que celui affiché), et le bouton nettoie
              // tout d&apos;un coup — l&apos;action serveur supprime
              // les copies club par club sous verrou (forcer=on).
              <form action={deleteReadyDealAction.bind(null, supReadyDeal.id)}>
                <input type="hidden" name="club" value={selectedId} />
                <input
                  type="hidden"
                  name="regionFilter"
                  value={regionFilter}
                />
                <input type="hidden" name="forcer" value="on" />
                <div className="confirm-body">
                  <p className="confirm-warn">
                    Cette affaire du stock est encore simulée dans{" "}
                    {supReadyCopies} club{supReadyCopies > 1 ? "s" : ""} :{" "}
                    <b>{supReadyClubLabels}</b>. Pour la retirer du stock,
                    supprimez d&apos;abord{" "}
                    {supReadyCopies > 1 ? "ses simulations" : "sa simulation"}{" "}
                    — le panneau « simulées » du club concerné ou la pop-up
                    d&apos;édition offrent le bouton.
                  </p>
                  <p className="muted small">
                    Ou retirez l&apos;affaire du stock ET{" "}
                    {supReadyCopies > 1 ? "ses simulations" : "sa simulation"}{" "}
                    d&apos;un coup : les positions, écritures de trésorerie,
                    échéanciers et événements des clubs concernés seront
                    définitivement supprimés.
                  </p>
                </div>
                <div className="confirm-foot">
                  <Link href={closeHref} className="bo-btn ghost small">
                    Annuler
                  </Link>
                  <PendingButton
                    type="submit"
                    className="bo-btn danger small"
                    title="Retrait du stock global (mode actif) et suppression de toutes ses simulations dans les clubs."
                  >
                    Supprimer du stock et ses simulations
                  </PendingButton>
                </div>
              </form>
            ) : (
              <form action={deleteReadyDealAction.bind(null, supReadyDeal.id)}>
                <input type="hidden" name="club" value={selectedId} />
                <input
                  type="hidden"
                  name="regionFilter"
                  value={regionFilter}
                />
                <div className="confirm-body">
                  <p>
                    L&apos;affaire sera définitivement retirée du stock
                    global des « prêtes à simuler » (mode actif) : elle
                    ne pourra plus être simulée dans aucun club.
                  </p>
                </div>
                <div className="confirm-foot">
                  <Link href={closeHref} className="bo-btn ghost small">
                    Annuler
                  </Link>
                  <PendingButton
                    type="submit"
                    className="bo-btn danger small"
                    title="Retrait définitif du stock global (mode actif)."
                  >
                    Supprimer du stock
                  </PendingButton>
                </div>
              </form>
            )}
          </div>
        </div>
      </>
    );
  }

  return (
    <main
      className={
        modal !== null ? "anim-page bo-host behind" : "anim-page bo-host"
      }
    >
      <BoShell subtitle="Vue Affaires — stock & club">
        <BoTabs active="affaires" />

        {erreurSimuler !== null ? (
          <SimulerErreur code={erreurSimuler} />
        ) : null}

        {/* Sélecteur de club (une session = un club) + bandeau de
            synthèse + import d'essai jetable (G1). */}
        <div className="clubbar">
          <span className="clubbar-label">CLUB ANIMÉ</span>
          <form method="get" action="/animation/affaires" className="clubbar-form">
            <select name="club" defaultValue={selectedId}>
              {clubs.map((club) => (
                <option key={club.id} value={club.id}>
                  {club.name}
                  {club.region ? ` — ${club.region}` : ""}
                </option>
              ))}
            </select>
            <button type="submit" className="bo-btn ghost small">
              Afficher
            </button>
          </form>
          <div className="synth">
            <span className="s-pill s-stock">Stock : {stockTotal} affaire{stockTotal > 1 ? "s" : ""}</span>
            {stockNew > 0 ? (
              <span className="s-pill s-new">
                {stockNew} nouvelle{stockNew > 1 ? "s" : ""} à éditer
              </span>
            ) : null}
            {stockReady > 0 ? (
              <span className="s-pill s-ok">{stockReady} prête{stockReady > 1 ? "s" : ""}</span>
            ) : null}
            <span className="s-pill s-stock">
              Club : {lignesSim.length} simulée{lignesSim.length > 1 ? "s" : ""}
              {clubOuvertes > 0 ? ` · ${clubOuvertes} ouverte${clubOuvertes > 1 ? "s" : ""}` : ""}
              {clubScen > 0 ? ` · ${clubScen} scénario` : ""}
              {clubCloses > 0 ? ` · ${clubCloses} close${clubCloses > 1 ? "s" : ""}` : ""}
            </span>
            <form action={importClubDealsToStockAction}>
              <PendingButton
                type="submit"
                className="bo-btn ghost small"
                title="Outil d'essai jetable : copier les affaires de VOTRE club vers le stock (les affaires déjà présentes ne sont pas dupliquées). Le flux Zoho (chantier 1) prendra le relais en mode actif."
              >
                Importer les affaires du club
              </PendingButton>
            </form>
          </div>
        </div>

        {clubSansRegion ? (
          <div className="region-set">
            <span>
              ⚠ Région du club non définie — elle pilote le tri du stock
              (région du club d&apos;abord), le badge doré et les filtres
              région :
            </span>
            <form action={setClubRegionAction.bind(null, selectedId)}>
              <select name="region" defaultValue="">
                <option value="">— choisir une région —</option>
                {ADMIN_REGIONS.map((region) => (
                  <option key={region} value={region}>
                    {region}
                  </option>
                ))}
              </select>
              <PendingButton type="submit" className="bo-btn small">
                Enregistrer la région du club
              </PendingButton>
            </form>
          </div>
        ) : null}

        <div className="bo9-grid">
          {/* ============ PANNEAU 1 : STOCK GLOBAL ============ */}
          <section className="panel">
            <div className="panel-t">
              <h3>Affaires prêtes à simuler</h3>
              <span className="cnt">
                {estSessionClub ? "stock affecté au club" : "stock global"}{" "}
                · {stockTotal}
              </span>
            </div>
            {stockTotal > 0 && !estSessionClub ? (
              <div className="filters">
                {chips.map((chip) => (
                  <Link
                    key={chip.key}
                    href={`/animation/affaires?club=${selectedId}&region=${encodeURIComponent(chip.key)}`}
                    className={`fchip${chip.gold ? " gold" : ""}${chip.key === regionFilter ? " cur" : ""}`}
                  >
                    {chip.label}
                  </Link>
                ))}
              </div>
            ) : null}
            <div className="legende">
              <span className="lg">
                <span className="sw new"></span> nouvelle · à éditer (non
                simulable)
              </span>
              <span className="lg">
                <span className="sw ok"></span> prête · simulable
              </span>
            </div>

            {stockTotal === 0 ? (
              <p className="muted" style={{ margin: "6px 0 10px" }}>
                {estSessionClub ? (
                  <>
                    Aucune affaire affectée à ce club pour l&apos;instant :
                    l&apos;administrateur les affecte depuis le back-office
                    Affaires Zoho, onglet Clubs → Console des clubs. Elles
                    apparaîtront ici dès l&apos;affectation.
                  </>
                ) : (
                  <>
                    Le stock est vide : cliquez sur « Importer les affaires du
                    club » pour l&apos;alimenter d&apos;essai. En mode actif, le
                    back-office Affaires Zoho y poussera ses affaires
                    directement.
                  </>
                )}
              </p>
            ) : filteredStock.length === 0 ? (
              <p className="muted" style={{ margin: "6px 0 10px" }}>
                Aucune affaire dans ce filtre.
              </p>
            ) : (
              filteredStock.map((deal) => {
                const isNew = deal.status === "NEW";
                // R-AFF (22/12) : badges de l'affectation administrateur
                // (portée déduite, fédérée) sur les cartes du club.
                const affectation = affectationParId.get(deal.id);
                return (
                  <div
                    key={deal.id}
                    className={`rdy ${isNew ? "new" : "ok"}`}
                    title="Cliquer le nom ou « Éditer » pour ouvrir la pop-up bloquante : carte d'identité, calibrage, échéancier et script d'événements."
                  >
                    <div className="note">{deal.credibilityNote ?? "–"}</div>
                    <div>
                      <div className="t">
                        <Link href={editHref(context, `ready:${deal.id}`)}>
                          {deal.name}
                        </Link>
                        {deal.productType ? typeBadge(deal.productType) : null}
                        {affectation?.federee ? (
                          <span className="badge b-coup">fédérée</span>
                        ) : null}
                        {affectation != null &&
                        affectation.portee !== "LOCALE" ? (
                          <span className="badge b-region">
                            {affectation.portee.toLowerCase()}
                          </span>
                        ) : null}
                        {deal.favourite ? (
                          <span className="badge b-coup">★ coup de cœur</span>
                        ) : null}
                        {clubRegion !== null && deal.region === clubRegion ? (
                          <span className="badge b-region">★ région du club</span>
                        ) : null}
                      </div>
                      <div className="s">
                        {deal.region ?? "région inconnue"}
                        {" · "}
                        {isNew
                          ? `arrivée Zoho le ${dateCourte(deal.pushedAt)}`
                          : `éditée le ${dateCourte(deal.editedAt ?? deal.pushedAt)}`}
                        {deal.beneficiary ? ` · bénéficiaire : ${deal.beneficiary}` : ""}
                        <br />
                        {montantK(deal.targetAmountCents)}
                        {deal.durationMonths !== null ? ` · ${deal.durationMonths} mois` : ""}
                        {deal.targetIrr !== null ? ` · TRI ${deal.targetIrr} %` : ""}
                        {isNew ? " · échéancier à créer à l'édition" : ""}
                      </div>
                    </div>
                    <div className="side">
                      {isNew ? (
                        <span className="pill-new">NOUVELLE · à éditer</span>
                      ) : (
                        <span className="pill-ok">PRÊTE · simulable</span>
                      )}
                      <div className="acts">
                        <Link
                          href={editHref(context, `ready:${deal.id}`)}
                          className="bo-btn ghost small"
                          title="Pop-up bloquante BO-10 v2 : carte d'identité, calibrage avec dérivés en direct, script d'événements et mini-Gantt."
                        >
                          Éditer
                        </Link>
                        {isNew ? (
                          <span title="Garde R1 — pas d'édition, pas de simulation : éditez et enregistrez l'affaire avant de la simuler.">
                            <button
                              type="button"
                              className="bo-btn small"
                              disabled
                            >
                              Simuler dans ce club
                            </button>
                          </span>
                        ) : simulatedReadyIds.has(deal.id) ? (
                          <span title="Déjà simulée dans ce club (une copie par club) : elle figure dans le panneau « simulées » ci-dessous.">
                            <button
                              type="button"
                              className="bo-btn small"
                              disabled
                            >
                              Simuler dans ce club
                            </button>
                          </span>
                        ) : (
                          <form
                            action={simulateReadyDealAction.bind(
                              null,
                              deal.id,
                              selectedId
                            )}
                          >
                            <input type="hidden" name="club" value={selectedId} />
                            <input type="hidden" name="regionFilter" value={regionFilter} />
                            <PendingButton
                              type="submit"
                              className="bo-btn small"
                              title="Créer une copie de cette affaire dans le club sélectionné : échéancier standard régénéré par le moteur, script d'événements recopié."
                            >
                              Simuler dans ce club
                            </PendingButton>
                          </form>
                        )}
                        <Link
                          href={supHref(context, `ready:${deal.id}`)}
                          className="bo-btn danger small"
                          title="Retirer définitivement cette affaire du stock global (mode actif) : une pop-up de confirmation s'ouvre."
                        >
                          Supprimer
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
            {stockTotal > 8 ? (
              <div className="more">
                Les affaires du stock restent toutes visibles ici en v2 —
                le panneau s&apos;allonge avec le stock.
              </div>
            ) : null}
          </section>

          {/* ============ PANNEAU 2 : SIMULÉES DU CLUB ============ */}
          <section className="panel">
            <div className="panel-t">
              <h3>Affaires simulées — {clubSession.name}</h3>
              <span className="cnt">tri : ordre d&apos;apparition</span>
            </div>
            <div className="legende">
              <span className="lg">
                <span className="sw sim"></span> clic = éditer en pop-up
              </span>
              <span className="lg">
                <span className="lockchip">engagée = lecture seule</span>
              </span>
            </div>

            {lignesSim.length === 0 ? (
              <p className="muted" style={{ margin: "6px 0 10px" }}>
                Aucune affaire simulée dans ce club : simulez une affaire
                PRÊTE du stock (panneau de gauche).
              </p>
            ) : (
              lignesSim.map((ligne) => (
                <div
                  key={ligne.id}
                  className={`sim${ligne.statut === "programmée" ? " prog" : ""}`}
                >
                  {/* G5d (retour Olivier 09/12, spec §6.2) : « clic sur
                      un conteneur = éditer ». La zone note + identité +
                      ligne d'info est un LIEN unique (.sim-edit en
                      display:contents, la grille .sim ne change pas),
                      les boutons restent hors du lien. Une affaire
                      engagée s'ouvre en lecture seule : le journal des
                      joueurs fait foi. */}
                  <Link
                    className="sim-edit"
                    href={editHref(context, `deal:${ligne.id}`)}
                    title="Ouvrir la pop-up d'édition ; une affaire engagée s'ouvrira en lecture seule : le journal des joueurs fait foi."
                  >
                  <div className="note">{ligne.note}</div>
                  <div>
                    <div className="t">
                      <span className="sim-name">{ligne.nom}</span>
                      {typeBadge(ligne.type)}
                      {ligne.isCoupDeCoeur ? (
                        <span className="badge b-coup">★ coup de cœur</span>
                      ) : null}
                    </div>
                    <div className="s">
                      <span>
                        apparition : <b>{ligne.apparition}</b>
                      </span>
                      <span>
                        {ligne.nextEvent
                          ? `É${ligne.nextEvent.etape} : ${ligne.nextEvent.label}`
                          : "nominal"}
                      </span>
                      {ligne.engagee ? (
                        <span className="lockchip">
                          engagée · lecture seule
                        </span>
                      ) : null}
                    </div>
                  </div>
                  </Link>
                  <div className="side">
                    <Link
                      href={editHref(context, `deal:${ligne.id}`)}
                      className="bo-btn ghost small"
                      title="Ouvrir la pop-up d'édition ; une affaire engagée s'ouvrira en lecture seule : le journal des joueurs fait foi."
                    >
                      Éditer
                    </Link>
                    <span className={ligne.statutCls}>{ligne.statut}</span>
                    {ligne.jaugePct === null ? (
                      <span className="jw muted">
                        apparaît au catalogue à É{ligne.appearAtStep + 1}
                      </span>
                    ) : (
                      <span className="jauge-cell">
                        <span className={`jauge${ligne.jaugePct >= 100 ? " full" : ""}`}>
                          <i style={{ width: `${Math.min(ligne.jaugePct, 100)}%` }}></i>
                        </span>
                        {ligne.jaugePct} % · {ligne.nbJoueurs} joueur
                        {ligne.nbJoueurs > 1 ? "s" : ""}
                      </span>
                    )}
                    {ligne.nextEvent && selectedId === mySessionId ? (
                      <form action={revealEventAction.bind(null, ligne.nextEvent.id)}>
                        <PendingButton
                          type="submit"
                          className="bo-btn ghost small"
                          title="Révéler l'événement suivant de cette affaire au catalogue des joueurs (maîtrise du suspense)."
                        >
                          Révéler l&apos;événement suivant
                        </PendingButton>
                      </form>
                    ) : null}
                    {selectedId === mySessionId ? (
                      <Link
                        href={supHref(context, `deal:${ligne.id}`)}
                        className="bo-btn danger small"
                        title="Supprimer cette affaire simulée du club : une pop-up de confirmation s'ouvre (l'affaire d'origine peut être replacée dans les prêtes à simuler)."
                      >
                        Supprimer
                      </Link>
                    ) : null}
                  </div>
                </div>
              ))
            )}
            <div className="more">
              Une même affaire PRÊTE du stock peut être simulée dans
              plusieurs clubs : une copie indépendante par session.
            </div>
          </section>
        </div>
      </BoShell>

      {/* Pop-up bloquante BO-10 v2 (G3) : au-dessus de la vue
          Affaires, arrière-plan inactif. */}
      {modal}
    </main>
  );
}
