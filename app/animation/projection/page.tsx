import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { buildClubSignals } from "@/lib/animation";

import AutoRefresh from "@/components/animation/AutoRefresh";
import SignalsGrid from "@/components/animation/SignalsGrid";

// Écran projetable de la barrière d'étape (maquette BO-8) : le
// grand écran du groupe en fin de pause de position — jauge globale
// de confirmations et barre de signaux géante, un signal couleur par
// joueur. La page se rafraîchit toute seule toutes les 10 secondes
// (pas de WebSocket) : l'animateur la projette et discute avec
// le club pendant que les statuts évoluent. Le classement et les
// jauges d'affaires commutables arriveront avec la brique S9c.

const REFRESH_MS = 10_000;

export default async function ProjectionPage() {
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
          playerSteps: true,
          positions: { include: { deal: true } },
        },
      },
    },
  });
  if (!clubSession) {
    redirect("/login");
  }

  const duration = clubSession.stepDurationMonths;
  const openSteps = clubSession.sessionSteps
    .filter((step) => step.status === "OPEN")
    .sort((a, b) => a.step - b.step);
  const currentStep = openSteps[0] ?? null;

  const { signals, confirmedCount } = buildClubSignals(
    clubSession.memberships,
    currentStep?.step ?? null
  );

  // Passe S10k (Olivier 01/12) : à l'écran projeté, les tuiles se
  // suivent dans l'ORDRE DE VALIDATION — le premier joueur confirmé
  // en haut à gauche, le plus tardif en fin de rang ; les joueurs
  // non confirmés restent en fin d'affichage.
  signals.sort((a, b) => {
    const ta =
      a.confirmedAt !== null ? a.confirmedAt.getTime() : Number.MAX_SAFE_INTEGER;
    const tb =
      b.confirmedAt !== null ? b.confirmedAt.getTime() : Number.MAX_SAFE_INTEGER;
    return ta - tb || a.fullName.localeCompare(b.fullName);
  });

  const sessionStart = clubSession.createdAt;
  const simDate = (month: number): string =>
    new Intl.DateTimeFormat("fr-FR", {
      month: "short",
      year: "numeric",
    }).format(
      new Date(sessionStart.getFullYear(), sessionStart.getMonth() + month, 1)
    );

  const barPercent =
    signals.length > 0 ? (confirmedCount / signals.length) * 100 : 0;

  return (
    <main className="projection-page">
      <AutoRefresh intervalMs={REFRESH_MS} />
      <header className="projection-head">
        <div>
          <div className="proj-kicker">{clubSession.name}</div>
          <h1>
            {currentStep
              ? `Étape ${currentStep.step + 1}/5 — pause de position`
              : "Partie terminée"}
          </h1>
          {currentStep ? (
            <p className="proj-sub">
              Date simulée : {simDate(currentStep.step * duration)} →{" "}
              {simDate((currentStep.step + 1) * duration)} · pas de{" "}
              {duration} mois
            </p>
          ) : null}
        </div>
        <div className="proj-count">
          <div className="big">
            {confirmedCount}/{signals.length}
          </div>
          <div className="sub">confirmés</div>
          <div className="proj-bar">
            <i style={{ width: `${barPercent}%` }} />
          </div>
        </div>
      </header>

      <SignalsGrid signals={signals} big />

      <footer className="projection-foot">
        Confirme ta position : dès que tu valides, ta tuile passe au vert —
        tu restes libre d&apos;éditer et de reconfirmer jusqu&apos;à la
        validation de l&apos;étape par l&apos;animateur.{" "}
        <span className="proj-refresh">
          Se rafraîchit automatiquement ({REFRESH_MS / 1000} s).
        </span>
      </footer>
    </main>
  );
}
