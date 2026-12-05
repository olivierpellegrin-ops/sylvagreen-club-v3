import Link from "next/link";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { maxSubscribers } from "@/lib/engine/projection";
import {
  ADMIN_REGIONS,
  filterReadyDeals,
  regionChips,
  sortReadyDeals,
} from "@/lib/readyDeals";

import BoShell from "@/components/animation/BoShell";
import BoTabs from "@/components/animation/BoTabs";

import { revealEventAction } from "../actions";
import {
  importClubDealsToStockAction,
  setClubRegionAction,
  simulateReadyDealAction,
} from "./actions-stock";
import PendingButton from "@/components/PendingButton";

// Vue « Affaires » v2 (maquette BO-9 v2, spec §6.2, brique G2) :
// fusion de l'ancien onglet Affaires et de l'esprit Éditeur. DEUX
// PANNEAUX À CODES COULEURS côte à côte :
//   - à gauche, le STOCK GLOBAL des affaires prêtes à simuler
//     (arrivées du back-office Zoho, alimentées d'essai par l'import
//     d'essai G1) : conteneur ORANGE = NOUVELLE, édition obligatoire
//     avant simulation (garde R1 : pas d'édition, pas de
//     simulation) ; conteneur VERT = PRÊTE, simulable dans le club
//     sélectionné ;
//   - à droite, les affaires SIMULÉES du club sélectionné, par
//     ordre d'apparition (S10r), jauge de souscription, seule
//     « Révéler l'événement suivant » reste un bouton rapide.
// Sélecteur de club en tête (une session = un club, spec §3.4 :
// une même PRÊTE est simulable dans plusieurs clubs), bandeau de
// synthèse, filtres région et badge doré « région du club »
// (ciblage géographique, spec §5, arbitrage D-G3 : régions
// administratives). L'édition en pop-up bloquante arrive en G3
// (BO-10 v2) : les boutons Éditer pointent dessus, les actions
// restantes (Dupliquer, clôture, réouverture) seront centralisées
// dedans — l'onglet Éditeur historique reste accessible en
// attendant.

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

export default async function AffairesPage({
  searchParams,
}: {
  searchParams: Promise<{
    club?: string;
    region?: string;
  }>;
}) {
  const session = await auth();
  if (!session?.user?.sessionId) {
    redirect("/login");
  }
  const role = session.user.role;
  if (role !== "ANIMATOR" && role !== "ADMIN") {
    redirect("/");
  }
  const mySessionId = session.user.sessionId;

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

  const selectedClub = clubs.find((club) => club.id === selectedId) ?? null;
  const clubRegion = selectedClub?.region ?? null;

  // ----- Bandeau de synthèse : stock + club sélectionné -----
  const stockTotal = stock.length;
  const stockNew = stock.filter((deal) => deal.status === "NEW").length;
  const stockReady = stockTotal - stockNew;

  const duration = clubSession.stepDurationMonths;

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

    const editable =
      deal.status === "PROGRAMMED" ||
      (deal.status === "OPEN" &&
        deal.positions.length === 0 &&
        deal.cashTransactions.length === 0);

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
  const chips = regionChips(stock, clubRegion);
  const filteredStock = sortReadyDeals(
    filterReadyDeals(stock, regionFilter, clubRegion),
    clubRegion
  );

  // ----- Région du club non définie : formulaire de saisie (spec
  // §5, la région pilote tri, badge doré et filtres) -----
  const clubSansRegion = selectedClub !== null && clubRegion === null;

  return (
    <main className="anim-page bo-host">
      <BoShell subtitle="Vue Affaires — stock & club">
        <BoTabs active="affaires" />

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
              <span className="cnt">stock global · {stockTotal}</span>
            </div>
            {stockTotal > 0 ? (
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
                Le stock est vide : cliquez sur « Importer les affaires du
                club » pour l&apos;alimenter d&apos;essai. En mode actif, le
                back-office Affaires Zoho y poussera ses affaires
                directement.
              </p>
            ) : filteredStock.length === 0 ? (
              <p className="muted" style={{ margin: "6px 0 10px" }}>
                Aucune affaire dans ce filtre.
              </p>
            ) : (
              filteredStock.map((deal) => {
                const isNew = deal.status === "NEW";
                return (
                  <div
                    key={deal.id}
                    className={`rdy ${isNew ? "new" : "ok"}`}
                    title="Cliquer pour éditer en pop-up (brique G3) : carte d'identité, calibrage, échéancier et script d'événements."
                  >
                    <div className="note">{deal.credibilityNote ?? "–"}</div>
                    <div>
                      <div className="t">
                        {deal.name}
                        {deal.productType ? typeBadge(deal.productType) : null}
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
                        <button
                          type="button"
                          className="bo-btn ghost small"
                          disabled
                          title="L'édition en pop-up bloquante arrive avec la brique G3."
                        >
                          Éditer
                        </button>
                        {isNew ? (
                          <button
                            type="button"
                            className="bo-btn small"
                            disabled
                            title="Garde R1 — pas d'édition, pas de simulation : éditez et enregistrez l'affaire avant de la simuler."
                          >
                            Simuler dans ce club
                          </button>
                        ) : (
                          <form
                            action={simulateReadyDealAction.bind(
                              null,
                              deal.id,
                              selectedId
                            )}
                          >
                            <PendingButton
                              type="submit"
                              className="bo-btn small"
                              title="Créer une copie de cette affaire dans le club sélectionné : échéancier standard régénéré par le moteur, script d'événements recopié."
                            >
                              Simuler dans ce club
                            </PendingButton>
                          </form>
                        )}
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
                  title="Cliquer pour éditer en pop-up (brique G3) ; une affaire engagée s'ouvrira en lecture seule : le journal des joueurs fait foi."
                >
                  <div className="note">{ligne.note}</div>
                  <div>
                    <div className="t">
                      {ligne.nom}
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
                  <div className="side">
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
    </main>
  );
}
