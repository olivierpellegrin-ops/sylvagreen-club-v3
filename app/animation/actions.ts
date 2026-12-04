"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/lib/auth";
import { prisma, withSessionLock } from "@/lib/db";
import { openStepOf } from "@/lib/orders";
import { bumpRevision } from "@/lib/realtime";
import { resetSimulation, resolveCurrentStep } from "@/lib/simulation";

// Actions du cockpit animateur (briques S5 puis S9a). Barrière niveau 2
// de la spec §3.2 bis : la validation explicite de l'animateur est le
// seul déclencheur du calcul global d'une étape ; le forçage de fin
// d'étape considère les joueurs sans statut comme « je passe »
// (maquette BO-8) ; la révélation d'un événement scénarisé maîtrise
// le suspense (spec §4.3 vue Affaires) ; le chrono de pause rythme
// les temps de saisie.

const CHRONO_PAUSE_SECONDS = 600; // pause de jeu : 10 minutes

async function requireAnimatorSession(): Promise<{ sessionId: string }> {
  const session = await auth();
  const role = session?.user?.role;
  if (!session?.user?.sessionId || (role !== "ANIMATOR" && role !== "ADMIN")) {
    throw new Error("Action réservée à l'animateur de la session.");
  }
  return { sessionId: session.user.sessionId };
}

export async function validateCurrentStepAction(): Promise<void> {
  const { sessionId } = await requireAnimatorSession();
  await resolveCurrentStep(sessionId);
  await bumpRevision(sessionId);
  revalidatePath("/animation");
  revalidatePath("/");
}

// Forçage de fin d'étape (maquette BO-8) : les joueurs qui n'ont rendu
// aucun jeton au jalon courant (PENDING ou sans statut) passent à
// « je passe » — les paniers déjà confirmés et les positions prises
// ne sont pas touchés. La barrière affiche alors N/N et l'animateur
// garde la main pour valider (ou non) le calcul.
export async function forceEndOfStepAction(): Promise<void> {
  const { sessionId } = await requireAnimatorSession();
  // Synchronisation (03/12) : le forçage relit le jalon ouvert sous
  // le verrou de session — il ne peut pas s'entrelacer avec une prise
  // de position ni avec une validation d'étape en cours.
  await withSessionLock(sessionId, async (tx) => {
    const clubSession = await tx.clubSession.findUnique({
      where: { id: sessionId },
      include: { sessionSteps: true },
    });
    if (!clubSession) {
      throw new Error("Session introuvable.");
    }
    const step = openStepOf(clubSession.sessionSteps);
    if (step === null) {
      throw new Error("Aucune étape ouverte.");
    }

    await tx.playerStep.updateMany({
      where: {
        membership: { sessionId },
        step,
        status: "PENDING",
      },
      data: { status: "PASSED" },
    });

    // Joueurs sans ligne de statut sur ce jalon (jamais entrés en
    // saisie) : création directe en « je passe ».
    const existing = await tx.playerStep.findMany({
      where: { membership: { sessionId }, step },
      select: { membershipId: true },
    });
    const withStep = new Set(existing.map((row) => row.membershipId));
    const memberships = await tx.membership.findMany({
      where: { sessionId },
      select: { id: true },
    });
    const missing = memberships.filter((m) => !withStep.has(m.id));
    if (missing.length > 0) {
      await tx.playerStep.createMany({
        data: missing.map((m) => ({
          membershipId: m.id,
          step,
          status: "PASSED" as const,
        })),
      });
    }
  });
  await bumpRevision(sessionId);

  revalidatePath("/animation");
  revalidatePath("/animation/projection");
  revalidatePath("/");
}

export async function revealEventAction(eventId: string): Promise<void> {
  const { sessionId } = await requireAnimatorSession();
  // Synchronisation (03/12) : la révélation change les projections et
  // le journal recalculé — sous le verrou, elle ne s'entrelace pas
  // avec une validation d'étape ni avec une prise de position.
  await withSessionLock(sessionId, async (tx) => {
    const event = await tx.gameEvent.findUnique({
      where: { id: eventId },
      include: { deal: true },
    });
    if (!event || event.deal.sessionId !== sessionId) {
      throw new Error("Événement inconnu dans cette session.");
    }
    await tx.gameEvent.update({
      where: { id: event.id },
      data: { isRevealed: true },
    });
  });
  await bumpRevision(sessionId);
  revalidatePath("/animation");
  revalidatePath("/");
}

export async function startChronoAction(): Promise<void> {
  const { sessionId } = await requireAnimatorSession();
  // Synchronisation (03/12) : le chrono change sous le verrou de
  // session, cohérent avec toute validation d'étape concurrente.
  await withSessionLock(sessionId, async (tx) => {
    await tx.clubSession.update({
      where: { id: sessionId },
      data: {
        stepEndsAt: new Date(Date.now() + CHRONO_PAUSE_SECONDS * 1000),
        revision: { increment: 1 },
      },
    });
  });
  revalidatePath("/animation");
  revalidatePath("/");
}

export async function stopChronoAction(): Promise<void> {
  const { sessionId } = await requireAnimatorSession();
  // Synchronisation (03/12) : même garantie que le déclenchement.
  await withSessionLock(sessionId, async (tx) => {
    await tx.clubSession.update({
      where: { id: sessionId },
      data: { stepEndsAt: null, revision: { increment: 1 } },
    });
  });
  revalidatePath("/animation");
  revalidatePath("/");
}

// Réinitialisation de la simulation (outil de démonstration) : remet
// la partie à zéro — jalons réouverts, trésoreries à l'enveloppe de
// départ, positions et journal effacés, événements re-masqués — pour
// rejouer une session complète. Réservée à l'animateur.
export async function resetSimulationAction(): Promise<void> {
  const { sessionId } = await requireAnimatorSession();
  await resetSimulation(sessionId);
  await bumpRevision(sessionId);
  revalidatePath("/animation");
  revalidatePath("/");
  revalidatePath("/portefeuille");
}
