import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { authAnim } from "@/lib/auth";
import { prisma } from "@/lib/db";

// Brique C11 « séparation des environnements » : gardes du
// back-office animateur (cookie sgclub.anim-token, instance
// Auth.js dédiée). La session de jeu à animer ne vit PLUS dans le
// JWT (l'entrée animateur n'ouvre aucune session de jeu) : elle se
// RÉSOUT côté serveur -
//   1) session choisie par l'animateur (cookie de choix, posé par
//      choisirSessionAnimationAction ou ouvrirSessionParCodeAction) ;
//   2) sinon la plus récente session OUVERTE de ses clubs ;
//   3) sinon sa plus récente session tout court.
// Une session saisie par son code d'invitation (cas des sessions de
// démo sans club rattaché) reste possible : le code EST la
// credential, exactement comme l'entrée joueur.

export const ANIM_SESSION_COOKIE = "sgclub.anim-session";

export type AnimUser = {
  id: string;
  email: string;
  name?: string | null;
  role: string;
  animateurPotentielId?: string;
};

// Email de l'animateur connecté, ou null (actions mon-club : refus
// silencieux, garde des écrans S8).
export async function animEmailOrNull(): Promise<string | null> {
  const session = await authAnim();
  const user = session?.user;
  if (!user || (user.role !== "ANIMATOR" && user.role !== "ADMIN")) {
    return null;
  }
  return user.email?.trim().toLowerCase() || null;
}

// Garde des PAGES « Mon club » : session animateur obligatoire.
export async function requireAnimatorUser(): Promise<AnimUser> {
  const session = await authAnim();
  const user = session?.user;
  if (
    !user ||
    !user.email ||
    (user.role !== "ANIMATOR" && user.role !== "ADMIN")
  ) {
    redirect("/login?profil=animateur");
  }
  return {
    id: user.id,
    email: user.email.trim().toLowerCase(),
    name: user.name,
    role: user.role,
    animateurPotentielId: user.animateurPotentielId,
  };
}

// Session de jeu à animer pour l'animateur connecté (cookie de
// choix, sinon défaut serveur). Null = rien à animer.
export async function resolveAnimSessionId(
  email: string
): Promise<string | null> {
  const jar = await cookies();
  const chosen = jar.get(ANIM_SESSION_COOKIE)?.value;
  if (chosen) {
    const session = await prisma.clubSession.findUnique({
      where: { id: chosen },
      select: { id: true },
    });
    if (session) return session.id;
  }

  const animateur = await prisma.animateurPotentiel.findUnique({
    where: { email },
  });
  if (!animateur) return null;
  const clubs = await prisma.club.findMany({
    where: { animateurId: animateur.id },
    select: { id: true },
  });
  const clubIds = clubs.map((c) => c.id);
  if (clubIds.length === 0) return null;
  const sessions = await prisma.clubSession.findMany({
    where: { clubId: { in: clubIds } },
    orderBy: { createdAt: "desc" },
    select: { id: true, isOpen: true },
  });
  if (sessions.length === 0) return null;
  return (sessions.find((s) => s.isOpen) ?? sessions[0]).id;
}

// Garde des PAGES du back-office animation (/animation/*) :
// session animateur obligatoire, la session de jeu résolue peut
// être null (la vue Session affiche alors la carte « aucune
// session » avec l'entrée par code).
export async function requireAnimationSession(): Promise<{
  animUser: AnimUser;
  sessionId: string | null;
}> {
  const animUser = await requireAnimatorUser();
  const sessionId = await resolveAnimSessionId(animUser.email);
  return { animUser, sessionId };
}

// Garde des ACTIONS serveur du back-office animation : lève une
// erreur explicite (jamais de redirect silencieux côté action).
export async function requireAnimatorSessionId(): Promise<string> {
  const session = await authAnim();
  const user = session?.user;
  if (!user || (user.role !== "ANIMATOR" && user.role !== "ADMIN")) {
    throw new Error("Action réservée à l'animateur de la session.");
  }
  const email = user.email?.trim().toLowerCase() ?? "";
  const sessionId = email ? await resolveAnimSessionId(email) : null;
  if (!sessionId) {
    throw new Error("Aucune session de jeu à animer.");
  }
  return sessionId;
}
