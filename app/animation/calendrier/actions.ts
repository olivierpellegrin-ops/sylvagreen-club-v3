"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { requireAnimatorSessionId } from "@/lib/animSession";
import { prisma, withSessionLock } from "@/lib/db";
import { bumpRevision } from "@/lib/realtime";

// Action du calendrier des affaires (maquette BO-13) : déplacer une
// barre d'affaire au glisser change son jalon d'apparition au
// catalogue (appearAtStep, la barre couvre l'échéancier complet qui
// suit l'origine). Réservée à l'animateur, et uniquement pour une
// affaire SANS position prise : dès qu'un joueur a souscrit, le
// déroulé est figé (spec §4.3). Une affaire déplacée au-delà du
// jalon ouvert courant repasse PROGRAMMED : le moteur la rouvrira
// au jalon voulu (brique S7b).

const moveSchema = z.object({
  dealId: z.string().min(1),
  appearAtStep: z.number().int().min(0).max(4),
});

export async function moveDealAction(
  dealId: string,
  appearAtStep: number
): Promise<{ ok: boolean; error?: string }> {
  // Brique C11 : la session à animer vient de l'environnement animateur
  // (lib/animSession), plus du JWT joueur.
  let sessionId: string;
  try {
    sessionId = await requireAnimatorSessionId();
  } catch {
    return { ok: false, error: "Action réservée à l'animateur de la session." };
  }

  const parsed = moveSchema.safeParse({ dealId, appearAtStep });
  if (!parsed.success) {
    return { ok: false, error: "Jalon d'apparition invalide (T0 à T4)." };
  }

  // Synchronisation (03/12) : la relecture de l'affaire, du jalon
  // ouvert et l'écriture du déplacement se jouent sous le verrou de
  // session — le déplacement ne peut s'entrelacer ni avec une prise
  // de position, ni avec une validation d'étape qui ouvrirait le
  // jalon suivant.
  const moved = await withSessionLock(sessionId, async (tx) => {
    const deal = await tx.deal.findUnique({
      where: { id: parsed.data.dealId },
      include: { positions: true },
    });
    if (!deal || deal.sessionId !== sessionId) {
      return { ok: false, error: "Affaire inconnue dans cette session." };
    }
    if (deal.positions.length > 0) {
      return {
        ok: false,
        error: "Affaire déjà souscrite : le déroulé est figé.",
      };
    }
    if (deal.status !== "OPEN" && deal.status !== "PROGRAMMED") {
      return {
        ok: false,
        error: "Affaire en scénario ou close : non déplaçable.",
      };
    }

    // Une affaire d'apparition au jalon ouvert courant (ou passé) est
    // souscriptible ; au-delà, elle reste programmée.
    const openStep = await tx.sessionStep.findFirst({
      where: { sessionId: deal.sessionId, status: "OPEN" },
      orderBy: { step: "asc" },
    });
    const status =
      openStep !== null && parsed.data.appearAtStep <= openStep.step
        ? ("OPEN" as const)
        : ("PROGRAMMED" as const);

    await tx.deal.update({
      where: { id: deal.id },
      data: { appearAtStep: parsed.data.appearAtStep, status },
    });
    return { ok: true };
  });
  if (!moved.ok) {
    return moved;
  }
  await bumpRevision(sessionId);

  revalidatePath("/animation/calendrier");
  revalidatePath("/animation/affaires");
  revalidatePath("/");
  return { ok: true };
}
