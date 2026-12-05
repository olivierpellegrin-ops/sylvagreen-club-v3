import { timingSafeEqual } from "crypto";

import { type Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { gamePushSchema, mapGamePushToReadyDeal } from "@/lib/readyDeals";

// Endpoint d'entrée du stock tampon (brique G1, spec §8, reco D-G1 :
// PUSH AUTHENTIFIÉ) : le back-office « Affaires Zoho » (chantier 1)
// pousse ici une affaire prête à simuler. Le flux d'entrée du jeu
// devient ce push ; l'affaire arrive NOUVELLE et sera complétée à
// l'édition obligatoire (R2/R3).
//
// Garanties :
//   - authentification par secret partagé GAME_PUSH_SECRET (en-tête
//     x-game-push-secret, comparaison à temps constant) ; aucun
//     credential Zoho côté jeu ;
//   - idempotence R5 : zohoDealId unique, un push déjà connu est
//     IGNORÉ (jamais dupliqué) — le chantier 1 peut rejouer ses
//     envois ;
//   - anti-D-G1bis : rate-limité via lib/rate-limit.ts, aucune
//     lecture exposée (POST seul, jamais de GET).

export const dynamic = "force-dynamic";

// Comparaison du secret à temps constant (les deux longueurs sont
// comparées d'abord : timingSafeEqual jette sur des tailles
// différentes).
function secretOk(provided: string | null): boolean {
  const expected = process.env.GAME_PUSH_SECRET;
  if (!expected || !provided) {
    return false;
  }
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request): Promise<Response> {
  if (!secretOk(request.headers.get("x-game-push-secret"))) {
    return Response.json({ error: "Secret invalide." }, { status: 401 });
  }

  // Un même client légitime pousse quelques affaires par jour : 30
  // par minute laisse tout le replay du chantier 1 passer et coupe
  // les rafales.
  if (!rateLimit("game-push:" + clientIp(request), 30, 60_000)) {
    return Response.json({ error: "Trop de requêtes." }, { status: 429 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Corps JSON invalide." }, { status: 400 });
  }

  const parsed = gamePushSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "Payload invalide.", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  // R5 — idempotence : relire d'abord (le cas courant), puis
  // rattraper la course improbable de deux pushes simultanés du
  // même zohoDealId sur la contrainte unique (P2002 = ignoré).
  const existing = await prisma.readyDeal.findUnique({
    where: { zohoDealId: parsed.data.zohoDealId },
    select: { id: true },
  });
  if (existing) {
    return Response.json({ status: "ignored" });
  }

  try {
    // Champ Json Prisma : null au SOMMET n'est pas accepté tel quel
    // (JsonNull/DbNull à part), on omet donc la clé sans script ;
    // les null IMBRIQUÉS (transformationParam) passent très bien au
    // runtime, le cast ne fait que satisfaire le type InputJsonValue
    // qui les exclut.
    const { eventScript, ...core } = mapGamePushToReadyDeal(parsed.data);
    await prisma.readyDeal.create({
      data: {
        ...core,
        ...(eventScript !== null
          ? { eventScript: eventScript as unknown as Prisma.InputJsonValue }
          : {}),
      },
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "P2002"
    ) {
      return Response.json({ status: "ignored" });
    }
    throw error;
  }

  return Response.json({ status: "created" }, { status: 201 });
}
