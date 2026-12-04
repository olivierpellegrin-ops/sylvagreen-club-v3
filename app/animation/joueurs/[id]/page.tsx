import Link from "next/link";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { positionFlows, positionGainsCents } from "@/lib/engine/flows";
import { euros, percent } from "@/lib/format";
import {
  HORIZON_MONTHS,
  INITIAL_CASH_CENTS,
  toEngineDeal,
  toEngineEntry,
  toEngineEvent,
} from "@/lib/simulation";

import BoShell from "@/components/animation/BoShell";
import BoTabs from "@/components/animation/BoTabs";

// Consultation du portefeuille d'un joueur par l'animateur (maquette
// BO-11, action « consultation du portefeuille joueur ») : KPIs au
// jalon courant (trésorerie, gains encaissés, gains potentiels nets,
// valeur totale), statut de saisie, positions et statut de chaque
// affaire. Lecture seule : l'animateur ne touche jamais aux positions
// d'un joueur.

const POSITION_STATUS_LABELS: Record<string, { label: string; dot: string }> = {
  ACTIVE: { label: "en cours", dot: "g" },
  CLOSED: { label: "soldée", dot: "r" },
  LOST: { label: "perdue", dot: "loss" },
};

const TYPE_LABELS: Record<string, string> = {
  CREDIT_BAIL: "Crédit-bail",
  CAPITAL: "Capital",
  PRET_PARTICIPATIF: "Prêt participatif",
};

export default async function JoueurPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user?.sessionId) {
    redirect("/login");
  }
  const role = session.user.role;
  if (role !== "ANIMATOR" && role !== "ADMIN") {
    redirect("/");
  }

  // Le joueur consulté doit appartenir à la session animée.
  const membership = await prisma.membership.findUnique({
    where: { id },
    include: {
      user: true,
      playerSteps: true,
      session: { include: { sessionSteps: true } },
      positions: {
        include: { deal: { include: { scheduleEntries: true, events: true } } },
        orderBy: [{ takenAtStep: "asc" }, { confirmedAt: "asc" }],
      },
    },
  });
  if (!membership || membership.sessionId !== session.user.sessionId) {
    redirect("/animation/joueurs");
  }

  const duration = membership.session.stepDurationMonths;
  const currentStepNumber =
    membership.session.sessionSteps
      .filter((step) => step.status === "OPEN")
      .sort((a, b) => a.step - b.step)[0]?.step ?? null;
  const nowMonth =
    currentStepNumber === null ? HORIZON_MONTHS : currentStepNumber * duration;

  // KPIs du joueur au présent simulé (mêmes définitions que le
  // portefeuille joueur : encaissés = net encaissé (recettes
  // échues − acomptes versés, RÈGLE v5 du 03/12,
  // positionGainsCents : la souscription ne compte jamais dans
  // les gains) ; potentiels NETS du capital engagé sur les
  // positions actives vivantes, valeur totale = trésorerie +
  // capital engagé).
  let gainsEncaisses = 0;
  let gainsPotentiels = 0;
  let capitalEngage = 0;
  for (const position of membership.positions) {
    const flows = positionFlows(
      toEngineDeal(position.deal),
      position.deal.scheduleEntries.map(toEngineEntry),
      position.deal.events
        .filter((event) => event.isRevealed)
        .map(toEngineEvent),
      duration,
      position.takenAtStep,
      // Règle S10a : quote-part réelle du joueur.
      position.investedCents
    );
    let futureSigned = 0;
    let nonDebite = 0;
    let vivante = false;
    for (const flow of flows) {
      if (flow.month >= nowMonth) {
        vivante = true;
        futureSigned += flow.direction * flow.amountCents;
        if (flow.direction < 0) {
          nonDebite += flow.amountCents;
        }
      }
    }
    // Règle v6 (03/12) : recettes échues en entier, closing net
    // de la souscription, jamais négatif.
    gainsEncaisses += positionGainsCents(
      flows,
      position.investedCents,
      nowMonth,
      nowMonth >= HORIZON_MONTHS
    );
    if (position.status === "ACTIVE") {
      const engage = position.investedCents - nonDebite;
      capitalEngage += engage;
      if (vivante) {
        gainsPotentiels += futureSigned - engage;
      }
    }
  }

  const valeurTotale = membership.cashCents + capitalEngage;
  const perf = ((valeurTotale - INITIAL_CASH_CENTS) / INITIAL_CASH_CENTS) * 100;

  // Statut de saisie au jalon courant (même lecture que la matrice).
  const playerStep =
    currentStepNumber === null
      ? null
      : membership.playerSteps.find((step) => step.step === currentStepNumber) ??
        null;
  const saisieLabel =
    currentStepNumber === null
      ? "partie terminée"
      : playerStep === null
        ? "absent"
        : playerStep.status === "CONFIRMED"
          ? `confirmé à ${new Intl.DateTimeFormat("fr-FR", {
              hour: "2-digit",
              minute: "2-digit",
            }).format(playerStep.confirmedAt ?? new Date())}`
          : playerStep.status === "PASSED"
            ? "je passe"
            : playerStep.confirmedAt
              ? "réédite… (reconf. en attente)"
              : membership.positions.some((p) => p.takenAtStep === currentStepNumber)
                ? "en saisie (panier non confirmé)"
                : "absent";
  const saisieDot =
    saisieLabel.startsWith("confirmé") || saisieLabel === "partie terminée"
      ? "g"
      : saisieLabel === "je passe"
        ? "r"
        : saisieLabel === "absent"
          ? "loss"
          : "o";

  return (
    <main className="anim-page bo-host">
      <BoShell
        subtitle={`Portefeuille joueur — ${membership.session.name}`}
        actions={
          <Link href="/animation/joueurs" className="bo-btn ghost small">
            ← Vue Joueurs
          </Link>
        }
      >
        <BoTabs active="joueurs" />

        <p style={{ margin: "0 0 14px" }}>
          <b>
            {membership.user.firstName} {membership.user.lastName}
          </b>{" "}
          · saisie : <span className={`dot ${saisieDot}`}></span> {saisieLabel}
        </p>

      <div className="kpis kpis-4">
        <div className="kpi">
          <div className="l">Trésorerie</div>
          <div className="v">{euros(membership.cashCents)}</div>
          <div className="d neutral">réinvestissable</div>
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

      <section className="card">
        <h2 className="card-t">
          Positions ({membership.positions.length})
        </h2>
        {membership.positions.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            Aucune position : le joueur n&apos;est pas encore entré dans
            une affaire.
          </p>
        ) : (
          <table className="fin-table">
            <thead>
              <tr>
                <th>Affaire</th>
                <th>Produit</th>
                <th>Prise à</th>
                <th className="r">Mise engagée</th>
                <th>Statut</th>
              </tr>
            </thead>
            <tbody>
              {membership.positions.map((position) => {
                const status =
                  POSITION_STATUS_LABELS[position.status] ?? {
                    label: position.status,
                    dot: "r",
                  };
                return (
                  <tr key={position.id}>
                    <td>
                      <Link href={`/affaires/${position.dealId}`}>
                        {position.deal.name}
                        {position.deal.isCoupDeCoeur ? " ★" : ""}
                      </Link>
                    </td>
                    <td>{TYPE_LABELS[position.deal.type] ?? position.deal.type}</td>
                    <td className="j-date">É{position.takenAtStep + 1}</td>
                    <td className="r">{euros(position.investedCents)}</td>
                    <td>
                      <span className={`dot ${status.dot}`}></span>
                      {status.label}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="muted small" style={{ margin: "10px 0 0" }}>
          Lecture seule : l&apos;animateur consulte le portefeuille du
          joueur, il n&apos;édite jamais ses positions. Chaque affaire
          ouvre la fiche partagée avec le joueur.
        </p>
      </section>
      </BoShell>
    </main>
  );
}
