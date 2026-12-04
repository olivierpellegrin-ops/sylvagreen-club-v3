import { prisma } from "@/lib/db";

// Couche temps réel v2 (étude de synchronisation du 02/12, décision D1) :
// un ENTIER de révision par session de club, incrémenté par toute
// server action mutatrice du jeu. Les clients branchés sur
// /api/realtime (SSE) comparent cet entier : changé = un seul
// router.refresh(). Aucune donnée du jeu ne transite — juste un
// nombre, la page serveur reste l'unique source de vérité.

// Incrément de la révision d'une session : appelé par chaque action
// mutatrice APRÈS l'écriture (la valeur ne fait qu'augmenter, un
// bump légèrement retardé retarde le rafraîchissement de quelques
// millisecondes au pire — pas d'incohérence possible).
export async function bumpRevision(sessionId: string): Promise<void> {
  await prisma.clubSession.update({
    where: { id: sessionId },
    data: { revision: { increment: 1 } },
  });
}

// Révision courante d'une session (repli polling : micro-endpoint
// ?mode=poll de /api/realtime, SSE côté serveur).
export async function sessionRevision(sessionId: string): Promise<number> {
  const session = await prisma.clubSession.findUnique({
    where: { id: sessionId },
    select: { revision: true },
  });
  return session?.revision ?? 0;
}
