import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { euros } from "@/lib/format";
import {
  buildClubRanking,
  rankingNowMonth,
} from "@/lib/ranking";

import BoShell from "@/components/animation/BoShell";
import BoTabs from "@/components/animation/BoTabs";

// Vue « Classement » du backoffice animateur (maquette BO-12, spec
// §4.3) : le grand écran du groupe — classement par trésorerie +
// gains potentiels nets, graphe à barres horizontales ordonné du
// plus petit au plus grand, régénéré à chaque étape. L'animateur
// choisit de le projeter à chaque pause ou seulement à la clôture :
// le bouton « Projeter au groupe » ouvre l'écran projetable plein
// écran (rafraîchissement 10 s), le classement n'existe jamais côté
// joueur. La ligne « (me) » dorée marque le compte animateur quand
// il joue aussi dans le club (joueur de test).

export default async function ClassementPage() {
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
      memberships: {
        include: {
          user: true,
          positions: {
            include: {
              deal: { include: { scheduleEntries: true, events: true } },
            },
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
      .sort((a, b) => a.step - b.step)[0]?.step ?? null;
  const lastValidatedStep = clubSession.sessionSteps
    .filter((step) => step.status === "CLOSED")
    .reduce<number | null>(
      (max, step) => (max === null || step.step > max ? step.step : max),
      null
    );

  const { rows, spreads } = buildClubRanking(
    clubSession.memberships,
    duration,
    rankingNowMonth(currentStep, duration),
    clubSession.sessionSteps.length,
    lastValidatedStep
  );

  const meEmail = session.user.email?.toLowerCase() ?? null;
  const maxValeur = rows.reduce((max, row) => Math.max(max, row.valeurCents), 0);

  const sousTitre =
    currentStep === null && lastValidatedStep !== null
      ? "Classement du club — partie terminée · trésorerie + gains potentiels"
      : lastValidatedStep === null
        ? "Classement du club — avant la première validation · trésorerie + gains potentiels"
        : `Classement du club — après étape ${lastValidatedStep + 1}/5 · trésorerie + gains potentiels`;

  const keur = (cents: number): string =>
    `${Math.round(cents / 100_000)} k€`;

  return (
    <main className="anim-page bo-host">
      <BoShell
        subtitle={sousTitre}
        actions={
          <>
            <button
              type="button"
              className="bo-btn ghost small"
              disabled
              title="Le classement ne s'affiche que sur l'écran que vous projetez : fermez l'onglet projeté pour le masquer."
            >
              Masquer au groupe
            </button>
            <a
              className="bo-btn small"
              href="/animation/projection/classement"
              target="_blank"
              rel="noreferrer"
            >
              Projeter au groupe
            </a>
          </>
        }
      >
        <BoTabs active="classement" />

        {rows.length === 0 ? (
          <p className="muted">
            Aucun joueur inscrit pour l&apos;instant : le classement se
            remplira avec les inscriptions au code d&apos;invitation de la
            session.
          </p>
        ) : (
          <div className="card bars">
            {rows.map((row) => {
              const me =
                meEmail !== null &&
                row.email !== null &&
                row.email.toLowerCase() === meEmail;
              return (
                <div
                  key={row.membershipId}
                  className={`b${me ? " me" : ""}`}
                >
                  <div className="nm">
                    {row.fullName}
                    {me ? " (me)" : ""}
                  </div>
                  <div className="bar">
                    <i
                      style={{
                        width: `${maxValeur > 0 ? Math.max(2, (row.valeurCents / maxValeur) * 100) : 0}%`,
                      }}
                    />
                  </div>
                  <div className="val">{euros(row.valeurCents)}</div>
                </div>
              );
            })}
          </div>
        )}

        <div className="grid2" style={{ margin: "14px auto 0", maxWidth: 840 }}>
          <div className="card">
            <h2 className="card-t">Progression par étape</h2>
            {spreads.length === 0 ? (
              <p className="muted small">
                Aucune étape validée pour l&apos;instant : la progression
                apparaîtra après la première validation de l&apos;animateur.
              </p>
            ) : (
              <div className="small" style={{ lineHeight: 1.8 }}>
                {spreads.map((spread) => (
                  <div key={spread.step}>
                    É{spread.step + 1} : {rows.length} joueur
                    {rows.length > 1 ? "s" : ""} · écart {keur(spread.minCents)}{" "}
                    → {keur(spread.maxCents)}
                  </div>
                ))}
                <span className="muted" style={{ fontSize: 11 }}>
                  Le graphe se régénère à chaque étape ; l&apos;historique des
                  images restera consultable.
                </span>
              </div>
            )}
          </div>
          <div className="card">
            <h2 className="card-t">Leçon à projeter</h2>
            <div className="encadre" style={{ margin: 0 }}>
              « Observez l&apos;écart se creuser entre ceux qui ont réinvesti
              leurs premiers gains et ceux qui laissent la trésorerie dormir.
              C&apos;est la rotation du portefeuille, pas la chance, qui crée
              l&apos;écart. »
            </div>
          </div>
        </div>

        <p className="muted small" style={{ margin: "12px 0 0" }}>
          Barres : trésorerie + gains potentiels nets du capital engagé,
          même définition que le portefeuille joueur. Le classement
          n&apos;est jamais visible côté joueur : il se projette ici, à chaque
          pause ou seulement à la clôture.
        </p>
      </BoShell>
    </main>
  );
}
