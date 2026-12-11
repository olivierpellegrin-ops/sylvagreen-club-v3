"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  CODE_6_RE,
  deciderActivation,
  normaliserCodeActivation,
} from "@/lib/activation";

// Brique C10 (spec clubs v3.1 §8-ter) : activation d'un code de club
// depuis l'espace vitrine du joueur. TOUTE tentative — réussie ou
// refusée — est journalisée dans ClubActivationUsage (R-CLB-12 :
// qui, quand, quel club, quel résultat), la décision d'éligibilité
// vient du module pur lib/activation.ts (R-CLB-13).

export type ActiverClubEtat = { ok: boolean; message: string };

export async function activerCodeClubAction(
  _prev: ActiverClubEtat,
  formData: FormData,
): Promise<ActiverClubEtat> {
  const code = normaliserCodeActivation(
    formData.get("code")?.toString() ?? "",
  );
  const session = await auth();
  const email = session?.user?.email?.trim().toLowerCase() ?? "";
  if (!email) {
    return { ok: false, message: "Connectez-vous pour activer un code." };
  }
  if (!CODE_6_RE.test(code)) {
    return {
      ok: false,
      message: "Le code d'activation comporte 6 caractères (lettres et chiffres).",
    };
  }

  const journaliser = (
    resultat: "MEMBRE" | "INVITE" | "REFUSE",
    clubId: string | null,
    joueurId: string | null,
    motif: string | null,
  ) =>
    prisma.clubActivationUsage.create({
      data: { clubId, code, email, joueurId, resultat, motif },
    });

  const club = code
    ? await prisma.club.findUnique({ where: { activationCode: code } })
    : null;
  if (!club) {
    await journaliser("REFUSE", null, null, "code inconnu");
    return {
      ok: false,
      message: "Code inconnu. Vérifiez les 6 caractères avec votre animateur.",
    };
  }

  const joueur = await prisma.joueurPotentiel.findUnique({
    where: { email },
  });
  if (!joueur) {
    await journaliser("REFUSE", club.id, null, "compte hors tampon de prospection");
    return {
      ok: false,
      message:
        "Votre compte n'est pas encore éligible à un club — contactez SylvaGreen pour être rattaché.",
    };
  }

  const existant = await prisma.clubMembre.findUnique({
    where: { clubId_joueurId: { clubId: club.id, joueurId: joueur.id } },
  });
  const decision = deciderActivation(
    { id: joueur.id, email: joueur.email, codeDept: joueur.codeDept },
    { id: club.id, codeDept: club.codeDept, nom: club.nom },
    existant
      ? { statut: existant.statut, principal: existant.principal }
      : null,
  );

  if (decision.resultat === "REFUSE") {
    await journaliser("REFUSE", club.id, joueur.id, decision.motif);
    return { ok: false, message: decision.motif };
  }

  if (existant) {
    // Invitation confirmée par le code, ou activation idempotente
    // d'un membre déjà actif : la ligne passe ACTIF, sans toucher au
    // rôle ni au caractère principal.
    await prisma.clubMembre.update({
      where: { id: existant.id },
      data: { statut: "ACTIF" },
    });
  } else {
    await prisma.clubMembre.create({
      data: {
        clubId: club.id,
        joueurId: joueur.id,
        role: "MEMBRE",
        principal: decision.principal,
        statut: "ACTIF",
        rattachePar: "code d'activation",
      },
    });
    // Joueur du département : membre principal → il n'est plus
    // DISPONIBLE dans le tampon de prospection.
    if (decision.principal) {
      await prisma.joueurPotentiel.update({
        where: { id: joueur.id },
        data: { statut: "AFFECTE" },
      });
    }
  }
  await journaliser(
    "MEMBRE",
    club.id,
    joueur.id,
    decision.motif ?? "rattachement par code d'activation",
  );

  revalidatePath("/vitrine");
  revalidatePath("/");
  return {
    ok: true,
    message:
      decision.motif ??
      `Bienvenue au club « ${club.nom} » — votre vitrine s'ouvre.`,
  };
}
