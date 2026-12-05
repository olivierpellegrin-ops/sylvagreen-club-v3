import Link from "next/link";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { maxSubscribers } from "@/lib/engine/projection";

import BoShell from "@/components/animation/BoShell";
import BoTabs from "@/components/animation/BoTabs";

import { revealEventAction } from "../actions";
import { forceCloseDealAction, reopenDealAction } from "./actions";
import { importClubDealsToStockAction } from "./actions-stock";
import PendingButton from "@/components/PendingButton";

// Vue « Affaires » du backoffice animateur (maquette BO-9, spec
// §4.3), disposition fidèle à la maquette : toutes les affaires
// côte à côte — nom + coup de cœur surligné, badge de type (vert
// crédit-bail, bleu capital/participatif), note sur fond sombre,
// apparition, jauge de souscription, statut en couleur, scénario et
// bouton « révéler l'événement suivant ». Le moteur propose,
// l'animateur dispose : les encadrés du bas donnent le calendrier
// d'apparition, le risque du club et l'état du coup de cœur.

const TYPE_BADGES: Record<string, { label: string; cls: string }> = {
  CREDIT_BAIL: { label: "Crédit-bail", cls: "b-cb" },
  CAPITAL: { label: "Capital", cls: "b-cap" },
  PRET_PARTICIPATIF: { label: "Participatif", cls: "b-cap" },
};

interface LigneAffaire {
  id: string;
  nom: string;
  isCoupDeCoeur: boolean;
  type: string;
  note: number;
  // Passe S10r : jalon d'apparition — critère de TRI de la liste
  // (ordre d'apparition, premières affaires en haut).
  appearAtStep: number;
  apparition: string;
  nbSouscriptions: number;
  capacite: number;
  jaugePct: number | null;
  statut: string;
  statutCls: string;
  programmee: boolean;
  // Retour Olivier 04/12 : une affaire OUVERTE sans position ni
  // écriture de trésorerie reste éditable (affaires de départ après
  // un reset) ; dès qu'un joueur souscrit, l'édition se ferme.
  editable: boolean;
  // Passe S10l : clôture forcée par l'animateur (affaire ouverte →
  // fermée à son niveau actuel) et réouverture d'une clôturée sous
  // 100 % tant que le jalon n'est pas validé.
  fermable: boolean;
  reouvrable: boolean;
  nextEvent: { id: string; label: string; etape: number } | null;
}

export default async function AffairesPage() {
  const session = await auth();
  if (!session?.user?.sessionId) {
    redirect("/login");
  }
  const role = session.user.role;
  if (role !== "ANIMATOR" && role !== "ADMIN") {
    redirect("/");
  }

  const clubSession = await prisma.clubSession.findUnique({
    where: { id: session.user.sessionId },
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
  });
  if (!clubSession) {
    redirect("/login");
  }

  const duration = clubSession.stepDurationMonths;
  const currentStep =
    clubSession.sessionSteps
      .filter((step) => step.status === "OPEN")
      .sort((a, b) => a.step - b.step)[0] ?? null;

  const lignes: LigneAffaire[] = clubSession.deals.map((deal) => {
    const nextEvents = deal.events
      .filter((event) => !event.isRevealed)
      .sort((a, b) => a.anchorMonth - b.anchorMonth);
    const nbSouscriptions = deal.positions.length;
    // Complétion en pourcentage du montant cible (règle S10a) :
    // cumul des souscriptions des joueurs.
    const souscritCents = deal.positions.reduce(
      (sum, position) => sum + position.investedCents,
      0
    );
    const capacite = maxSubscribers(
      deal.targetAmountCents,
      deal.partPerSubscriberCents
    );

    // Apparition au catalogue : départ, entrante au jalon courant,
    // ou programmée à un jalon futur.
    const apparition =
      deal.appearAtStep === 0
        ? "départ"
        : deal.status === "PROGRAMMED"
          ? `É${deal.appearAtStep + 1} (programmée)`
          : `É${deal.appearAtStep + 1} (entrante)`;

    // Statut lisible (maquette : texte coloré, sans pastille) : une
    // affaire avec des événements non révélés vit un scénario ; une
    // close qui garde des événements non révélés passe « en suivi ».
    // Une close SOUS 100 % a été clôturée de force par l'animateur
    // (passe S10l) : elle l'affiche.
    let statut: string;
    let statutCls: string;
    if (deal.status === "PROGRAMMED") {
      statut = "programmée";
      statutCls = "st-neutral";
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
      statutCls = "st-neutral";
    } else if (nextEvents.length > 0) {
      statut = "scénario en cours";
      statutCls = "st-scen";
    } else {
      statut = "ouverte";
      statutCls = "st-open";
    }

    return {
      id: deal.id,
      nom: deal.name,
      isCoupDeCoeur: deal.isCoupDeCoeur,
      type: deal.type,
      note: deal.credibilityNote,
      appearAtStep: deal.appearAtStep,
      apparition,
      nbSouscriptions,
      capacite,
      jaugePct:
        deal.status === "PROGRAMMED" || capacite === 0
          ? null
          : Math.min(
              100,
              Math.round((souscritCents / deal.targetAmountCents) * 100)
            ),
      statut,
      statutCls,
      programmee: deal.status === "PROGRAMMED",
      editable:
        deal.status === "PROGRAMMED" ||
        (deal.status === "OPEN" &&
          deal.positions.length === 0 &&
          deal.cashTransactions.length === 0),
      fermable: deal.status === "OPEN",
      reouvrable:
        deal.status === "CLOSED" && souscritCents < deal.targetAmountCents,
      nextEvent: nextEvents[0]
        ? {
            id: nextEvents[0].id,
            label: nextEvents[0].label,
            etape: Math.floor(nextEvents[0].anchorMonth / duration) + 1,
          }
        : null,
    };
  });

  // Passe S10r (retour Olivier, 01/12) : les affaires sont
  // classées par ORDRE D'APPARITION — celles qui apparaissent en
  // premier EN HAUT de la liste, défilement vers les dernières en
  // bas. C'est l'ordre du déroulé de la partie qui compte, pas la
  // note (la liste est appelée à s'allonger : conteneur à hauteur
  // bornée). À jalon d'apparition égal, par nom.
  lignes.sort((a, b) => {
    if (a.appearAtStep !== b.appearAtStep) {
      return a.appearAtStep - b.appearAtStep;
    }
    return a.nom.localeCompare(b.nom);
  });

  // Calendrier d'apparition : une ligne par jalon d'arrivée.
  const parApparition = new Map<number, string[]>();
  for (const deal of clubSession.deals) {
    const list = parApparition.get(deal.appearAtStep) ?? [];
    list.push(deal.name);
    parApparition.set(deal.appearAtStep, list);
  }
  const lignesCalendrier: string[] = [];
  const auDepart = parApparition.get(0) ?? [];
  if (auDepart.length > 0) {
    const coupDeCoeurDepart = clubSession.deals.some(
      (deal) => deal.appearAtStep === 0 && deal.isCoupDeCoeur
    );
    lignesCalendrier.push(
      `Départ : ${auDepart.length} affaire${auDepart.length > 1 ? "s" : ""}` +
        (coupDeCoeurDepart ? " (dont coup de cœur)" : "")
    );
  }
  for (const step of [...parApparition.keys()]
    .filter((step) => step > 0)
    .sort((a, b) => a - b)) {
    const noms = parApparition.get(step) ?? [];
    lignesCalendrier.push(
      `É${step + 1} : ${noms.length} entrante${noms.length > 1 ? "s" : ""} (${noms.join(", ")})`
    );
  }

  // Risque du club : répartition des souscriptions par type de
  // produit, et concentration des joueurs sur une même affaire.
  const souscritParType = new Map<string, number>();
  let totalSouscrit = 0;
  const joueursParAffaire = new Map<string, { nom: string; joueurs: number }>();
  for (const deal of clubSession.deals) {
    for (const position of deal.positions) {
      souscritParType.set(deal.type, (souscritParType.get(deal.type) ?? 0) + 1);
      totalSouscrit += 1;
    }
    if (deal.positions.length > 0) {
      const nb = new Set(deal.positions.map((p) => p.membershipId)).size;
      joueursParAffaire.set(deal.id, { nom: deal.name, joueurs: nb });
    }
  }
  const repartition =
    totalSouscrit === 0
      ? null
      : [...souscritParType.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([type, count]) => {
            const pct = Math.round((count / totalSouscrit) * 100);
            return `${pct} % ${(TYPE_BADGES[type]?.label ?? type).toLowerCase()}`;
          })
          .join(" · ");
  const concentration = [...joueursParAffaire.values()].sort(
    (a, b) => b.joueurs - a.joueurs
  )[0];

  // Coup de cœur : état de la vedette de la session (complétion en %,
  // règle S10a).
  const coupDeCoeur = clubSession.deals.find((deal) => deal.isCoupDeCoeur);
  const coupDeCoeurJauge = coupDeCoeur
    ? `${Math.min(
        100,
        Math.round(
          (coupDeCoeur.positions.reduce(
            (sum, position) => sum + position.investedCents,
            0
          ) /
            coupDeCoeur.targetAmountCents) *
            100
        )
      )} %`
    : null;

  return (
    <main className="anim-page bo-host">
      <BoShell
        subtitle={`Vue Affaires — ${
          currentStep
            ? `étape ${currentStep.step + 1}/5`
            : "partie terminée"
        }`}
        actions={
          <>
            {/* Import d'essai (brique G1, jetable en attendant le push
                Zoho du chantier 1) : copie les affaires du club courant
                vers le stock, 2-3 laissées NOUVELLES. L'écran Affaires
                v2 (brique G2) reprendra ce bouton dans son bandeau. */}
            <form action={importClubDealsToStockAction}>
              <PendingButton
                type="submit"
                className="bo-btn ghost small"
                title="Copier les affaires du club courant vers le stock d'affaires prêtes à simuler (outil d'essai). Les affaires déjà présentes au stock ne sont pas dupliquées."
              >
                Importer les affaires du club
              </PendingButton>
            </form>
            <Link href="/animation/affaires/editeur" className="bo-btn small">
              + Nouvelle affaire
            </Link>
          </>
        }
      >
        <BoTabs active="affaires" />

        {lignes.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            Aucune affaire au catalogue : le bouton « + Nouvelle affaire »
            ouvre l&apos;éditeur pour en spécifier une.
          </p>
        ) : (
          // Passe S10r : la liste s'allongera au fil des affaires —
          // conteneur à hauteur bornée, l'en-tête reste visible en
          // collant pendant le défilement.
          <div className="bo-deals-wrap">
            <table className="fin-table bo-table">
              <thead>
                <tr>
                  <th>Affaire</th>
                  <th>Type</th>
                  <th className="r">Note</th>
                  <th>Apparition</th>
                  <th>Jauge</th>
                  <th>Statut</th>
                  <th>Scénario</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {lignes.map((ligne) => (
                <tr
                  key={ligne.id}
                  className={
                    ligne.isCoupDeCoeur
                      ? "tr-cc"
                      : ligne.programmee
                        ? "tr-prog"
                        : undefined
                  }
                >
                  <td>
                    <Link href={`/affaires/${ligne.id}`}>
                      <b>{ligne.nom}</b>
                      {ligne.isCoupDeCoeur ? (
                        <span className="badge b-coup">★ coup de cœur</span>
                      ) : null}
                    </Link>
                  </td>
                  <td>
                    <span
                      className={`badge ${(TYPE_BADGES[ligne.type] ?? { cls: "b-cb" }).cls}`}
                    >
                      {(TYPE_BADGES[ligne.type] ?? { label: ligne.type }).label}
                    </span>
                  </td>
                  <td className="r">
                    <span className="b-note">{ligne.note}</span>
                  </td>
                  <td>
                    {ligne.apparition.startsWith("départ") ? (
                      ligne.apparition
                    ) : (
                      <b>{ligne.apparition}</b>
                    )}
                  </td>
                  <td>
                    {ligne.jaugePct === null ? (
                      <span className="neutral">—</span>
                    ) : (
                      <span className="jauge-cell">
                        <span
                          className={`jauge ${ligne.jaugePct >= 100 ? "full" : ""}`}
                        >
                          <i style={{ width: `${Math.min(ligne.jaugePct, 100)}%` }}></i>
                        </span>
                        {ligne.jaugePct} %
                      </span>
                    )}
                  </td>
                  <td className={ligne.statutCls}>
                    {ligne.statutCls === "st-scen" ? <b>{ligne.statut}</b> : ligne.statut}
                  </td>
                  <td>
                    {ligne.nextEvent ? (
                      `É${ligne.nextEvent.etape} : ${ligne.nextEvent.label}`
                    ) : (
                      <span className="neutral">nominal</span>
                    )}
                  </td>
                  <td>
                    {ligne.nextEvent ? (
                      <form
                        action={revealEventAction.bind(null, ligne.nextEvent.id)}
                      >
                        <PendingButton type="submit" className="bo-btn ghost small">
                          Révéler l&apos;événement suivant
                        </PendingButton>
                      </form>
                    ) : null}
                    {ligne.editable ? (
                      <Link
                        href={`/animation/affaires/editeur?id=${ligne.id}`}
                        className="bo-btn ghost small"
                        title="Modifier cette affaire tant qu'aucun joueur n'y a pris position : calibrage, échéancier et script regénérés."
                      >
                        Éditer
                      </Link>
                    ) : (
                      <button
                        type="button"
                        className="bo-btn ghost small"
                        disabled
                        title="Seule une affaire sans souscription vivante peut être éditée : des joueurs ont déjà pris position sur celle-ci."
                      >
                        Éditer
                      </button>
                    )}
                    <Link
                      href={`/animation/affaires/editeur?duplicate=${ligne.id}`}
                      className="bo-btn ghost small"
                      title="Créer une copie préremplie de cette affaire, à renommer et ajuster."
                    >
                      Dupliquer
                    </Link>
                    {ligne.fermable ? (
                      <form action={forceCloseDealAction.bind(null, ligne.id)}>
                        <PendingButton
                          type="submit"
                          className="bo-btn ghost small"
                          title="Fermer l'affaire à son niveau actuel : plus aucune souscription, les positions gardent leurs droits."
                        >
                          Forcer la clôture
                        </PendingButton>
                      </form>
                    ) : null}
                    {ligne.reouvrable ? (
                      <form action={reopenDealAction.bind(null, ligne.id)}>
                        <PendingButton
                          type="submit"
                          className="bo-btn ghost small"
                          title="Remettre l'affaire au catalogue : les joueurs peuvent à nouveau la compléter."
                        >
                          Rouvrir l&apos;affaire
                        </PendingButton>
                      </form>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
            </table>
          </div>
        )}

        <div className="bo3">
          <section className="card">
            <h2 className="card-t">Calendrier d&apos;apparition</h2>
            <div className="bo-lines">
              {lignesCalendrier.length === 0 ? (
                <span className="muted">Aucune affaire au catalogue.</span>
              ) : (
                lignesCalendrier.map((texte) => <div key={texte}>{texte}</div>)
              )}
              <span className="muted small">
                Paramétrable par l&apos;étape d&apos;apparition dans
                l&apos;éditeur d&apos;affaires.
              </span>
            </div>
          </section>

          <section className="card">
            <h2 className="card-t">Risque du club</h2>
            <div className="bo-lines">
              {repartition ? (
                <div>Répartition souscrite : {repartition}</div>
              ) : (
                <span className="muted">Aucune souscription pour l&apos;instant.</span>
              )}
              {concentration && concentration.joueurs >= 4 ? (
                <div className="st warn">
                  <i></i>
                  Alerte : {concentration.joueurs} joueurs concentrés sur{" "}
                  {concentration.nom}
                </div>
              ) : concentration ? (
                <div className="muted small">
                  Concentration max : {concentration.joueurs} joueur
                  {concentration.joueurs > 1 ? "s" : ""} sur {concentration.nom}
                </div>
              ) : null}
            </div>
          </section>

          <section className="card">
            <h2 className="card-t">Coup de cœur</h2>
            <div className="bo-lines">
              {coupDeCoeur && coupDeCoeurJauge ? (
                <div>
                  {coupDeCoeur.name} à {coupDeCoeurJauge} :{" "}
                  {coupDeCoeur.status === "CLOSED"
                    ? "affaire close, l'annonce est prête pour la projection."
                    : "si l'affaire close pendant la pause, l'annonce est prête pour la projection."}
                </div>
              ) : (
                <span className="muted">
                  Aucun coup de cœur désigné pour cette session.
                </span>
              )}
            </div>
          </section>
        </div>
      </BoShell>
    </main>
  );
}
