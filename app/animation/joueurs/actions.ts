"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAnimatorSessionId } from "@/lib/animSession";
import { prisma } from "@/lib/db";
import { emailSchema } from "@/lib/schemas";

// Brique « invités de session » (retour recette Olivier 18/12) :
// l'animateur déclare au back-office du jeu les emails AUTORISÉS à
// rejoindre SA session de jeu. Un email absent de la liste ne peut
// ni s'y inscrire ni y entrer (garde double : /api/auth/flow au
// premier écran, lib/auth.ts en dernière ligne). Liste vide =
// inscription libre (sessions de démo).

function joueursHrefErreur(code: string): string {
  return `/animation/joueurs?erreur=${code}`;
}

// Ajoute (ou met à jour : prénom/nom) un email autorisé pour la
// session animée. L'email est normalisé en minuscules, la contrainte
// @@unique([sessionId, email]) fait le reste.
export async function invitePlayerAction(formData: FormData): Promise<void> {
  const sessionId = await requireAnimatorSessionId();
  const emailRaw = formData.get("email");
  const firstNameRaw = formData.get("firstName");
  const lastNameRaw = formData.get("lastName");
  const email =
    typeof emailRaw === "string" ? emailRaw.trim().toLowerCase() : "";
  const firstName =
    typeof firstNameRaw === "string" ? firstNameRaw.trim() : "";
  const lastName =
    typeof lastNameRaw === "string" ? lastNameRaw.trim() : "";

  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) {
    redirect(joueursHrefErreur("email-invalide"));
  }

  await prisma.playerInvite.upsert({
    where: { sessionId_email: { sessionId, email } },
    create: {
      sessionId,
      email,
      firstName: firstName === "" ? null : firstName,
      lastName: lastName === "" ? null : lastName,
    },
    update: {
      firstName: firstName === "" ? null : firstName,
      lastName: lastName === "" ? null : lastName,
    },
  });

  revalidatePath("/animation/joueurs");
  redirect("/animation/joueurs");
}

// Retire un email de la liste. Portée STRICTEMENT la session animée
// (clause sessionId dans le deleteMany) : l'animateur ne peut pas
// toucher aux invitations d'une autre session.
export async function removeInviteAction(inviteId: string): Promise<void> {
  const sessionId = await requireAnimatorSessionId();
  await prisma.playerInvite.deleteMany({
    where: { id: inviteId, sessionId },
  });
  revalidatePath("/animation/joueurs");
}
