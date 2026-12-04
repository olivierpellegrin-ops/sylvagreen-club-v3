"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// Passe S10p (retour Olivier, 01/12) : quand l'animateur reset la
// simulation, TOUS les écrans de tous les joueurs reviennent en
// position « catalogue ». Ce composant client compare le marqueur
// de reset de la session (resetAt, positionné par resetSimulation)
// à la dernière valeur vue, mémorisée dans localStorage — différent
// = la partie a été remise à zéro depuis le dernier affichage, on
// ramène l'écran au catalogue. Le rafraîchissement périodique
// (AutoRefresh S10e, 10 s) re-rend ce composant côté serveur : la
// redirection arrive en moins de 10 s, sans WebSocket.
// resetAt null = session jamais réinitialisée : aucune redirection,
// le marqueur n'est même pas mémorisé.

export default function ResetRedirect({
  sessionId,
  resetAtIso,
}: {
  sessionId: string;
  resetAtIso: string | null;
}) {
  const router = useRouter();
  const storageKey = `sylvaclub-reset-${sessionId}`;

  useEffect(() => {
    if (resetAtIso === null) {
      return;
    }
    if (window.localStorage.getItem(storageKey) !== resetAtIso) {
      window.localStorage.setItem(storageKey, resetAtIso);
      router.push("/");
    }
  }, [storageKey, resetAtIso, router]);

  return null;
}
