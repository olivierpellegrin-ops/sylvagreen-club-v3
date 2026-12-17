import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { registerSchema } from "@/lib/schemas";

// Garde anti-doublon (retour recette 17/12) : l'identité d'un joueur
// est SON EMAIL (pas de mot de passe en mode simulation). Une
// reconnexion saisie avec un email différent tombait dans
// l'inscription et créait silencieusement une SECONDE fiche au même
// prénom/nom — deux lignes « joueurs » pour une même personne,
// enveloppe de départ de 200 000 € comprise. Ce contrôle préalable,
// appelé par le formulaire d'inscription AVANT l'authentification,
// avertit le joueur (« reprenez avec l'email de votre première
// connexion ») ; l'homonyme réel confirme en cliquant de nouveau
// (confirmName), et la garde serveur de lib/auth.ts reste la
// dernière ligne de défense.

const registerCheckSchema = registerSchema.pick({
  code: true,
  email: true,
  firstName: true,
  lastName: true,
});

export async function POST(request: Request) {
  // Même durcissement que /api/auth/flow : le code d'invitation n'a
  // que 6 chiffres, on bride les tentatives par IP.
  if (!rateLimit("register-check:" + clientIp(request), 10, 10 * 60_000)) {
    return NextResponse.json(
      {
        status: "error",
        message: "Trop de tentatives. Réessayez dans quelques minutes.",
      },
      { status: 429 }
    );
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { status: "error", message: "Requête invalide." },
      { status: 400 }
    );
  }

  const parsed = registerCheckSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        status: "error",
        message: parsed.error.issues[0]?.message ?? "Données invalides.",
      },
      { status: 400 }
    );
  }

  const code = parsed.data.code;
  const clubSession = await prisma.clubSession.findUnique({
    where: { invitationCode: code },
  });
  if (!clubSession || !clubSession.isOpen) {
    return NextResponse.json(
      { status: "error", message: "Code d'invitation inconnu ou session fermée." },
      { status: 404 }
    );
  }

  const homonyme = await prisma.user.findFirst({
    where: {
      firstName: {
        equals: parsed.data.firstName,
        mode: "insensitive",
      },
      lastName: {
        equals: parsed.data.lastName,
        mode: "insensitive",
      },
      memberships: { some: { sessionId: clubSession.id } },
    },
    select: { id: true },
  });

  return NextResponse.json({
    status: homonyme !== null ? "name-exists" : "ok",
  });
}
