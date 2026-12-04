import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { euros } from "@/lib/format";
import { maxSubscribers } from "@/lib/engine/projection";

import AutoRefresh from "@/components/animation/AutoRefresh";

// Écran projetable des jauges d'affaires (brique S9f) : le grand
// écran du groupe pendant la pause de position — une tuile géante
// par affaire souscriptible avec sa jauge de remplissage en direct.
// Les affaires ouvertes passent devant (coup de cœur en tête), les
// affaires complètes restent visibles en dessous : le club voit la
// rareté des places qui reste et l'effet de chaque validation sur
// le catalogue. La page se rafraîchit toute seule toutes les
// 10 secondes, comme la barre de signaux et le classement.

const REFRESH_MS = 10_000;

const TYPE_LABELS: Record<string, string> = {
  CREDIT_BAIL: "Crédit-bail",
  CAPITAL: "Capital",
  PRET_PARTICIPATIF: "Participatif",
};

interface TuileAffaire {
  id: string;
  nom: string;
  isCoupDeCoeur: boolean;
  typeLabel: string;
  note: number;
  partCents: number;
  souscritCents: number;
  targetCents: number;
  pct: number;
  complete: boolean;
  scenario: boolean;
  // Passe S10s : date de fermeture (tri historique) et événements
  // révélés (bandeaux oranges sous la jauge).
  fermeeLe: Date;
  evenements: ReadonlyArray<{ id: string; texte: string }>;
}

// Passe S10s (Olivier 02/12) : la transformation vécue par
// l'affaire, en phrase lisible avec son paramètre (« Décalée de
// 20 mois », « Réduite de 20 % »), complétée du message révélé
// (libellé du sinistre) dans le bandeau.
function phraseEvenement(
  transformation: string,
  param: number | null
): string {
  const p = param ?? 0;
  switch (transformation) {
    case "DELAY":
      return `Décalée de ${p} mois`;
    case "SUSPEND":
      return `Suspendue ${p} mois`;
    case "REDUCE":
      return `Réduite de ${p} %`;
    case "INCREASE":
      return `Augmentée de ${p} %`;
    case "CLOSE":
      return "Clôturée";
    default:
      return transformation;
  }
}

export default async function ProjectionJaugesPage() {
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
        // Les affaires programmées ne sont pas encore au
        // catalogue : rien à projeter pour elles.
        where: { status: { not: "PROGRAMMED" } },
        include: {
          positions: {
            select: { membershipId: true, investedCents: true },
          },
          // Passe S10s : bandeaux d'événements révélés sous la
          // jauge — l'historique de ce que l'affaire a vécu.
          events: {
            where: { isRevealed: true },
            orderBy: { anchorMonth: "asc" },
          },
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

  // Passe S10k (Olivier 01/12) : fenêtre temporelle du jalon courant
  // — une affaire qui n'arrive qu'à une étape ultérieure n'a rien à
  // projeter ici, même si son statut a été ouvert par un reset
  // (S6b) ou un déplacement du calendrier. En fin de partie, tout
  // le catalogue est affiché.
  const visibles = clubSession.deals.filter(
    (deal) => currentStep === null || deal.appearAtStep <= currentStep.step
  );

  const sessionStart = clubSession.createdAt;
  const simDate = (month: number): string =>
    new Intl.DateTimeFormat("fr-FR", {
      month: "short",
      year: "numeric",
    }).format(
      new Date(sessionStart.getFullYear(), sessionStart.getMonth() + month, 1)
    );

  const sousTitre = currentStep
    ? `Étape ${currentStep.step + 1}/5 · date simulée : ${simDate(
        currentStep.step * duration
      )} · souscriptions en direct`
    : clubSession.sessionSteps.some((step) => step.status === "CLOSED")
      ? "Partie terminée · catalogues finalisés"
      : "Avant la première validation · affaires du départ";

  const tuiles: TuileAffaire[] = visibles.map((deal) => {
    // Complétion en pourcentage du montant cible (règle S10a) :
    // cumul des souscriptions des joueurs en euros.
    const souscritCents = deal.positions.reduce(
      (sum, position) => sum + position.investedCents,
      0
    );
    return {
      id: deal.id,
      nom: deal.name,
      isCoupDeCoeur: deal.isCoupDeCoeur,
      typeLabel: TYPE_LABELS[deal.type] ?? deal.type,
      note: deal.credibilityNote,
      partCents: deal.partPerSubscriberCents,
      souscritCents,
      targetCents: deal.targetAmountCents,
      pct:
        deal.targetAmountCents > 0
          ? Math.min(
              100,
              Math.round((souscritCents / deal.targetAmountCents) * 100)
            )
          : 0,
      complete: deal.status === "CLOSED",
      scenario: deal.status === "SCENARIO_RUNNING",
      fermeeLe: deal.updatedAt,
      evenements: deal.events.map((event) => ({
        id: event.id,
        texte: `${phraseEvenement(
          event.transformation,
          event.transformationParam
        )} · ${event.label}`,
      })),
    };
  });

  // Passe S10s (Olivier 02/12) : les affaires vivantes passent
  // devant (coup de cœur en tête, puis note décroissante) ; les
  // affaires closes forment l'HISTORIQUE derrière elles, de la
  // plus récemment fermée à la première fermée (la plus vite
  // bouclée termine tout à droite). Date de fermeture =
  // updatedAt du deal : l'écriture qui pose CLOSED (remplissage
  // ou clôture forcée) est la dernière qui touche une affaire
  // close, l'horodatage fait foi.
  tuiles.sort((a, b) => {
    if (a.complete !== b.complete) return a.complete ? 1 : -1;
    if (a.complete && b.complete) {
      return b.fermeeLe.getTime() - a.fermeeLe.getTime();
    }
    if (a.isCoupDeCoeur !== b.isCoupDeCoeur) return a.isCoupDeCoeur ? -1 : 1;
    if (a.note !== b.note) return b.note - a.note;
    return a.nom.localeCompare(b.nom);
  });

  // Jauge globale du catalogue : cumul des souscriptions en euros sur
  // les affaires encore ouvertes (les affaires complètes
  // plafonneraient le compteur pour rien).
  const ouvertes = tuiles.filter((t) => !t.complete);
  const prises = ouvertes.reduce((sum, t) => sum + t.souscritCents, 0);
  const places = ouvertes.reduce((sum, t) => sum + t.targetCents, 0);
  const globalPct =
    places > 0 ? Math.round((prises / places) * 100) : 0;

  return (
    <main className="projection-page">
      <AutoRefresh intervalMs={REFRESH_MS} />
      <header className="projection-head">
        <div>
          <div className="proj-kicker">{clubSession.name}</div>
          <h1>Jauges d&apos;affaires</h1>
          <p className="proj-sub">{sousTitre}</p>
        </div>
        <div className="proj-count">
          <div className="big">{globalPct} %</div>
          <div className="sub">souscrit · affaires ouvertes</div>
          <div className="proj-bar">
            <i style={{ width: `${globalPct}%` }} />
          </div>
        </div>
      </header>

      {tuiles.length === 0 ? (
        <p className="proj-sub">
          Aucune affaire au catalogue pour l&apos;instant : les
          affaires du départ arrivent avec l&apos;éditeur du
          backoffice.
        </p>
      ) : (
        <div className="j-grid">
          {tuiles.map((t) => {
            return (
              <div
                key={t.id}
                className={`j-tile${t.isCoupDeCoeur ? " cc" : ""}${
                  t.complete ? " done" : ""
                }`}
              >
                <div className="j-top">
                  <div className="j-nm">
                    {t.nom}
                    {t.isCoupDeCoeur ? (
                      <span className="j-star">★</span>
                    ) : null}
                  </div>
                  <span className="j-type">{t.typeLabel}</span>
                </div>
                <div className="j-part">
                  tranche de 10 % = {euros(t.partCents)}
                </div>
                <div className="j-gauge">
                  <i style={{ width: `${t.pct}%` }} />
                </div>
                <div className="j-meta">
                  <span className="j-count">{t.pct}&nbsp;%</span>
                  {t.complete ? (
                    <span className="j-full">complète</span>
                  ) : (
                    <span className="j-left">{`${100 - t.pct} % à prendre`}</span>
                  )}
                  {t.scenario ? (
                    <span className="j-scen">scénario en cours</span>
                  ) : null}
                </div>
                {t.evenements.length > 0 ? (
                  <div className="j-evts">
                    {t.evenements.map((evenement) => (
                      <div key={evenement.id} className="j-evt">
                        {evenement.texte}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      <footer className="projection-foot">
        Les pourcentages se raréfient à mesure que le club valide : une
        affaire complète bascule en dessous, le tour de rôle se
        resserre sur les affaires encore ouvertes.{" "}
        <span className="proj-refresh">
          Se rafraîchit automatiquement ({REFRESH_MS / 1000} s).
        </span>
      </footer>
    </main>
  );
}
