import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { loginSchema } from "@/lib/schemas";

// Étape 1 du front office FO0 : le joueur saisit le code d'invitation
// de la session et son email. Cette route indique s'il s'agit d'une
// connexion (compte connu) ou d'une inscription (première connexion),
// sans créer rien : la création effective passe par l'authentification
// (lib/auth.ts), qui revalide tout.

export async function POST(request: Request) {
  // Durcissement bêta (phase 3) : le code d'invitation n'a que 6
  // chiffres, on bride les tentatives par IP (10 essais / 10 min).
  if (!rateLimit("login:" + clientIp(request), 10, 10 * 60_000)) {
    return NextResponse.json(
      { status: "error", message: "Trop de tentatives. Réessayez dans quelques minutes." },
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

  const parsed = loginSchema.safeParse(body);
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
  const email = parsed.data.email.trim().toLowerCase();

  const clubSession = await prisma.clubSession.findUnique({
    where: { invitationCode: code },
  });
  if (!clubSession || !clubSession.isOpen) {
    return NextResponse.json(
      { status: "error", message: "Code d'invitation inconnu ou session fermée." },
      { status: 404 }
    );
  }

  // Lookup insensible à la casse (retour recette 17/12) : une fiche
  // ancienne peut rester avec des majuscules en base.
  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
  });
  // Un joueur DÉJÀ membre de la session passe toujours : son
  // adhésion fait foi, la liste d'invités ne le concerne plus.
  const dejaMembre =
    user !== null
      ? await prisma.membership.findFirst({
          where: { userId: user.id, sessionId: clubSession.id },
          select: { id: true },
        })
      : null;

  // Sécurité « invités de session » (retour recette Olivier 18/12) :
  // si l'animateur a établi la liste des emails autorisés, un email
  // absent de la liste ne peut NI s'inscrire NI entrer — l'email de
  // référence est celui déclaré au back-office, pas ce que le joueur
  // tape. Liste vide = entrée libre (sessions de démo).
  if (dejaMembre === null) {
    const nbInvites = await prisma.playerInvite.count({
      where: { sessionId: clubSession.id },
    });
    if (nbInvites > 0) {
      const invite = await prisma.playerInvite.findFirst({
        where: {
          sessionId: clubSession.id,
          email: { equals: email, mode: "insensitive" },
        },
        select: { id: true },
      });
      if (!invite) {
        return NextResponse.json(
          {
            status: "error",
            message:
              "Cet email n'est pas autorisé pour cette session. Vérifiez votre email auprès de l'animateur du club.",
          },
          { status: 403 }
        );
      }
    }
  }

  if (!user) {
    return NextResponse.json({
      status: "register",
      sessionName: clubSession.name,
    });
  }

  return NextResponse.json({
    status: "login",
    sessionName: clubSession.name,
  });
}
