"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// Couche temps réel v2 (étude du 02/12, décisions D1-D4) : SSE
// /api/realtime + tampon de révision. Ce composant garde l'interface
// de l'ancien rafraîchissement périodique (S10e) : intervalMs devient
// l'intervalle du REPLI polling (réseau hostile, EventSource en
// échec répété). Les 7 écrans qui l'utilisent n'ont pas changé.
//
// - EventSource : le serveur pousse l'entier de révision à chaque
//   mutation du jeu, latence ≤ 3 s ; reconnexion native en < 1 s
//   après la fermeture propre du stream (plafond Vercel 300 s).
// - Page Visibility : onglet masqué = EventSource fermé, zéro
//   requête ; visible = rebranchage immédiat (un onglet resté ouvert
//   deux jours ne consomme rien pendant qu'il est masqué).
// - Repli : si l'EventSource échoue deux fois en moins de 30 s, on
//   bascule sur le micro-endpoint ?mode=poll à intervalle fixe.

const ERRORS_WINDOW_MS = 30_000;
const FALLBACK_ERROR_THRESHOLD = 2;

export default function AutoRefresh({ intervalMs }: { intervalMs: number }) {
  const router = useRouter();

  useEffect(() => {
    let disposed = false;
    let source: EventSource | null = null;
    let fallbackTimer: ReturnType<typeof setInterval> | null = null;
    let lastRevision: number | null = null;
    const errorTimes: number[] = [];

    const refresh = () => {
      if (!disposed) router.refresh();
    };

    const startFallback = () => {
      if (disposed || fallbackTimer !== null) return;
      if (source) {
        source.close();
        source = null;
      }
      const poll = async () => {
        try {
          const response = await fetch("/api/realtime?mode=poll", {
            cache: "no-store",
          });
          if (!response.ok) return;
          const data = (await response.json()) as { revision?: number };
          if (
            typeof data.revision === "number" &&
            data.revision !== lastRevision
          ) {
            lastRevision = data.revision;
            refresh();
          }
        } catch {
          // Réseau indisponible : nouveau tick au prochain intervalle.
        }
      };
      void poll();
      fallbackTimer = setInterval(poll, intervalMs);
    };

    const connect = () => {
      if (disposed || fallbackTimer !== null || source) return;
      source = new EventSource("/api/realtime");
      source.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data) as { revision?: number };
          if (typeof data.revision === "number") {
            if (lastRevision === null) {
              // Première valeur : simple alignement, pas de refresh
              // (la page vient d'être rendue à cette révision).
              lastRevision = data.revision;
            } else if (data.revision !== lastRevision) {
              lastRevision = data.revision;
              refresh();
            }
          }
        } catch {
          // Trame inattendue : ignorée.
        }
      };
      source.onerror = () => {
        if (disposed || !source) return;
        // EventSource re-tente tout seul MAIS en boucle si le réseau
        // est hostile : après 2 échecs rapprochés, repli polling.
        const now = Date.now();
        errorTimes.push(now);
        while (errorTimes.length > 0 && now - errorTimes[0] > ERRORS_WINDOW_MS) {
          errorTimes.shift();
        }
        if (errorTimes.length >= FALLBACK_ERROR_THRESHOLD) {
          startFallback();
        }
      };
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        // Rebranchage : la révision renvoyée aussitôt rattrape tout
        // ce qui s'est passé pendant l'onglet masqué.
        errorTimes.length = 0;
        connect();
      } else if (source) {
        // Onglet masqué : zéro requête (décision D1).
        source.close();
        source = null;
      }
    };

    connect();
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      if (source) source.close();
      if (fallbackTimer) clearInterval(fallbackTimer);
    };
  }, [intervalMs, router]);

  return null;
}
