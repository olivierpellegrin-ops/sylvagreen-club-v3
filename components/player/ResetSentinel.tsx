import { requirePlayer } from "@/lib/player";

import ResetRedirect from "@/components/player/ResetRedirect";

// Sentinelle serveur de la passe S10p : lit le marqueur de reset de
// la session du joueur courant et l'entraîne au catalogue si la
// simulation a été réinitialisée depuis son dernier affichage.
// Aucune props à passer : embarqué une fois dans PlayerShell, il
// couvre tous les écrans joueur automatiquement.

export default async function ResetSentinel() {
  const { membership } = await requirePlayer();
  const resetAt = membership.session.resetAt;

  return (
    <ResetRedirect
      sessionId={membership.sessionId}
      resetAtIso={resetAt ? resetAt.toISOString() : null}
    />
  );
}
