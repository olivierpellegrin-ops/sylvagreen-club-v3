import { auth, authAnim } from "@/lib/auth";
import { resolveAnimSessionId } from "@/lib/animSession";
import { sessionRevision } from "@/lib/realtime";
import { clientIp, rateLimit } from "@/lib/rate-limit";

// Endpoint temps réel (étude du 02/12, décisions D1 + D4) : SSE
// maison, aucun service tiers. Le client (EventSource, reconnexion
// native) reçoit la révision de SA session à chaque changement —
// jamais de données du jeu. Mode ?mode=poll : la même révision en
// JSON pour le repli en réseau hostile (l'EventSource en échec
// répété bascule sur ce micro-endpoint).

export const dynamic = "force-dynamic";
// Vercel Hobby Fluid Compute plafonne un stream à 300 s : la
// reconnexion native d'EventSource absorbe la coupure (le client
// se rebranche en < 1 s, la révision est renvoyée aussitôt).
export const maxDuration = 300;

// Latence cible ≤ 3 s (décision D2) : la révision est relue toutes
// les 2 s ; le heartbeat de 20 s garde les proxies actifs.
const CHECK_INTERVAL_MS = 2_000;
const HEARTBEAT_MS = 20_000;
// Le stream se ferme de lui-même à 280 s (marge sous le plafond
// de 300 s) : fermeture propre côté serveur, reconnexion client.
const MAX_STREAM_MS = 280_000;

export async function GET(request: Request): Promise<Response> {
  // Brique C11 : la révision sert aussi aux écrans du back-office
  // animateur (projection, rafraîchis en direct). D'abord la session
  // joueur ; sinon l'environnement animateur (cookie sgclub.anim-token)
  // et la session résolue côté serveur.
  let sessionId: string | null = null;
  const session = await auth();
  sessionId = session?.user?.sessionId ?? null;
  if (!sessionId) {
    const animSession = await authAnim();
    const animRole = animSession?.user?.role;
    if (
      animSession?.user?.email &&
      (animRole === "ANIMATOR" || animRole === "ADMIN")
    ) {
      sessionId = await resolveAnimSessionId(animSession.user.email);
    }
  }
  if (!sessionId) {
    return new Response("Non authentifié.", { status: 401 });
  }

  // Durcissement bêta (phase 3) : brider les ouvertures de stream et
  // le repli polling par utilisateur (un client légitime ouvre ~6
  // flux/heure par sa reconnexion native toutes les 280 s ; un abus
  // est une rafale).
  if (!rateLimit("sse:" + sessionId + ":" + clientIp(request), 20, 60_000)) {
    return new Response("Trop de connexions temps réel.", { status: 429 });
  }

  // Repli polling : une seule lecture JSON, pas de stream.
  const url = new URL(request.url);
  if (url.searchParams.get("mode") === "poll") {
    if (!rateLimit("poll:" + sessionId, 30, 60_000)) {
      return new Response("Trop de requêtes.", { status: 429 });
    }
    const revision = await sessionRevision(sessionId);
    return Response.json({ sessionId, revision });
  }

  const encoder = new TextEncoder();
  let lastRevision: number | null = null;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const startedAt = Date.now();
      let closed = false;
      let checkTimer: ReturnType<typeof setInterval> | undefined;
      let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

      const send = (payload: unknown) => {
        if (closed) return;
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)
        );
      };

      const close = () => {
        if (closed) return;
        closed = true;
        if (checkTimer) clearInterval(checkTimer);
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        try {
          controller.close();
        } catch {
          // Déjà fermé côté client (déchargement de l'onglet).
        }
      };

      // Première révision immédiate (le client repart de la bonne
      // valeur dès la (re)connexion).
      lastRevision = await sessionRevision(sessionId);
      send({ sessionId, revision: lastRevision });

      checkTimer = setInterval(async () => {
        if (closed) return;
        if (Date.now() - startedAt > MAX_STREAM_MS) {
          close();
          return;
        }
        try {
          const revision = await sessionRevision(sessionId);
          if (revision !== lastRevision) {
            lastRevision = revision;
            send({ sessionId, revision });
          }
        } catch {
          // Erreur de lecture ponctuelle : on retente au tick
          // suivant, le stream reste ouvert.
        }
      }, CHECK_INTERVAL_MS);

      heartbeatTimer = setInterval(() => {
        if (closed) return;
        // Commentaire SSE standard (aucune donnée) : maintient la
        // connexion au travers des proxys et des load balancers.
        controller.enqueue(encoder.encode(`: keep-alive\n\n`));
      }, HEARTBEAT_MS);

      request.signal.addEventListener("abort", close);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
