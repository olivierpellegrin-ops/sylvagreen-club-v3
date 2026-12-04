import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { euros } from "@/lib/format";
import {
  buildClubRanking,
  rankingNowMonth,
} from "@/lib/ranking";

import AutoRefresh from "@/components/animation/AutoRefresh";

// Écran projetable du classement du club (maquette BO-12) : le
// grand écran du groupe, ouvert par l'animateur depuis la vue
// Classement ou la vue Session. Barres horizontales géantes du
// plus grand au plus petit (S10k). La page se rafraîchit toute
// seule toutes les 10 secondes : l'animateur la projette et
// commente la progression pendant que les validations arrivent.
// Passe S10k (Olivier 01/12) : pas de marqueur « (me) » ni de
// barre dorée à l'écran projeté — l'administrateur a le droit de
// jouer comme les autres, la désactivation de joueurs viendra
// plus tard.

const REFRESH_MS = 10_000;

export default async function ProjectionClassementPage() {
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

  const { rows } = buildClubRanking(
    clubSession.memberships,
    duration,
    rankingNowMonth(currentStep, duration),
    clubSession.sessionSteps.length,
    lastValidatedStep
  );

  const maxValeur = rows.reduce((max, row) => Math.max(max, row.valeurCents), 0);

  const sessionStart = clubSession.createdAt;
  const simDate = (month: number): string =>
    new Intl.DateTimeFormat("fr-FR", {
      month: "short",
      year: "numeric",
    }).format(
      new Date(sessionStart.getFullYear(), sessionStart.getMonth() + month, 1)
    );

  const sousTitre =
    currentStep === null && lastValidatedStep !== null
      ? "Partie terminée · classement final · trésorerie + gains potentiels"
      : lastValidatedStep === null
        ? "Avant la première validation · trésorerie + gains potentiels"
        : `Après étape ${lastValidatedStep + 1}/5 · trésorerie + gains potentiels · ${simDate(
            (lastValidatedStep + 1) * duration
          )}`;

  return (
    <main className="projection-page">
      <AutoRefresh intervalMs={REFRESH_MS} />
      <header className="projection-head">
        <div>
          <div className="proj-kicker">{clubSession.name}</div>
          <h1>Classement du club</h1>
          <p className="proj-sub">{sousTitre}</p>
        </div>
        <div className="proj-count">
          <div className="big">{rows.length}</div>
          <div className="sub">joueurs</div>
        </div>
      </header>

      {rows.length === 0 ? (
        <p className="proj-sub">
          Aucun joueur inscrit pour l&apos;instant : les inscriptions
          arrivent avec le code d&apos;invitation de la session.
        </p>
      ) : (
        <div className="proj-bars">
          {rows.map((row) => {
            return (
              <div key={row.membershipId} className="pb">
                <div className="pb-nm">{row.fullName}</div>
                <div className="pb-track">
                  <i
                    style={{
                      width: `${maxValeur > 0 ? Math.max(2, (row.valeurCents / maxValeur) * 100) : 0}%`,
                    }}
                  />
                </div>
                <div className="pb-val">{euros(row.valeurCents)}</div>
              </div>
            );
          })}
        </div>
      )}

      <footer className="projection-foot">
        Observez l&apos;écart se creuser entre ceux qui réinvestissent leurs
        gains et ceux qui laissent la trésorerie dormir : c&apos;est la
        rotation du portefeuille qui crée l&apos;écart.{" "}
        <span className="proj-refresh">
          Se rafraîchit automatiquement ({REFRESH_MS / 1000} s).
        </span>
      </footer>
    </main>
  );
}
