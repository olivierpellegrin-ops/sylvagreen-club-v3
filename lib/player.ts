import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";

// Contexte joueur des ecrans du front-office (brique S4) : session
// Auth.js, adhesion a la session de club (avec la session et ses
// jalons), pour toutes les pages de l'application joueur.

export async function requirePlayer() {
  const session = await auth();
  if (!session?.user?.sessionId) {
    redirect("/login");
  }

  const membership = await prisma.membership.findUnique({
    where: {
      userId_sessionId: {
        userId: session.user.id,
        sessionId: session.user.sessionId,
      },
    },
    include: {
      session: { include: { sessionSteps: true } },
    },
  });

  if (!membership) {
    redirect("/login");
  }

  return { user: session.user, membership };
}

// Jalon courant de la session : premier jalon encore ouvert (ou en
// calcul). Null si tous les jalons sont clos (fin de partie).
export function currentStepOf(membership: {
  session: { sessionSteps: Array<{ step: number; status: string }> };
}): number | null {
  const open = membership.session.sessionSteps
    .filter((step) => step.status === "OPEN" || step.status === "COMPUTING")
    .sort((a, b) => a.step - b.step);
  return open.length > 0 ? open[0].step : null;
}

// Statut de saisie du joueur sur le jalon courant (barrière niveau 1,
// brique S6). Null si la partie est terminée.
export async function playerStepOf(
  membershipId: string,
  currentStep: number | null
) {
  if (currentStep === null) {
    return null;
  }
  return prisma.playerStep.findUnique({
    where: {
      membershipId_step: { membershipId, step: currentStep },
    },
  });
}
