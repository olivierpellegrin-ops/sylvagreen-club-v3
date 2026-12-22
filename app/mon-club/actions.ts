"use server";

import { revalidatePath } from "next/cache";

import { animEmailOrNull } from "@/lib/animSession";
import { prisma } from "@/lib/db";

// Brique C10 (ANIM-1) : actions de l'écran « Mon club » du BO
// animateur. SÉCURITÉ : chaque action vérifie côté serveur que le
// club appartient bien à l'animateur connecté (AnimateurPotentiel
// par email du compte, Club.animateurId) — la page filtre déjà,
// l'action revérifie, rien ne passe par un identifiant de confiance
// client. Style du chantier : retour { ok, message } affiché par
// MonClubActionForm, revalidatePath, échec sans levée.
//
// R-AFF (22/12, arbitrage Olivier) : l'animateur n'a PLUS aucun
// pouvoir d'affectation — les anciennes actions
// integrerAffaireAction / retirerAffaireAction (R-CLB-15, abrogée)
// sont supprimées : la Console des clubs du BO Zoho administrateur
// est la seule source des affectations club ↔ affaire (verrou 1) ;
// l'animateur utilise les affaires affectées (verrou 2, la garde
// serveur de simulateReadyDealAction fait foi). Il ne reste ici
// que le blocage motivé d'un membre (R-CLB-14).

export type MonClubEtat = { ok: boolean; message: string };

// Récupère l'animateur connecté + le club SI le club lui appartient.
// Null = refus silencieux (garde des écrans S8).
async function contexte(clubId: string) {
  const email = await animEmailOrNull();
  if (!email) {
    return null;
  }
  const animateur = await prisma.animateurPotentiel.findUnique({
    where: { email },
  });
  if (!animateur || animateur.statut === "ECARTE") return null;
  const club = await prisma.club.findFirst({
    where: { id: clubId, animateurId: animateur.id },
  });
  if (!club) return null;
  return { animateur, club };
}

// R-AFF (22/12) : integrerAffaireAction et retirerAffaireAction
// (ancienne règle R-CLB-15) sont SUPPRIMÉES — l'affectation des
// affaires au club relève de l'ADMINISTRATEUR (Console des clubs du
// BO Zoho), l'animateur ne crée ni ne retire d'affectation.

// R-CLB-14 : blocage d'un membre — MOTIVÉ (motif obligatoire),
// daté et signé dans la ligne (bloqueMotif/bloqueAt/bloquePar).
// Le membre n'est NI retiré NI supprimé : la ligne passe BLOQUE et
// seul l'administrateur du BO Zoho peut réactiver ou retirer.
export async function bloquerMembreAction(
  _prev: MonClubEtat,
  formData: FormData,
): Promise<MonClubEtat> {
  const clubId = formData.get("clubId")?.toString() ?? "";
  const membreId = formData.get("membreId")?.toString() ?? "";
  const motif = (formData.get("motif")?.toString() ?? "").trim();
  const ctx = await contexte(clubId);
  if (!ctx) return { ok: false, message: "Action refusée — ce club n'est pas le vôtre." };

  if (motif.length < 2) {
    return {
      ok: false,
      message: "Le motif du blocage est obligatoire (R-CLB-14) — 2 caractères minimum.",
    };
  }

  const membre = await prisma.clubMembre.findFirst({
    where: { id: membreId, clubId: ctx.club.id },
  });
  if (!membre) return { ok: false, message: "Membre introuvable dans ce club." };
  if (membre.statut === "BLOQUE") {
    return { ok: false, message: "Ce membre est déjà bloqué — la réactivation se fait par SylvaGreen." };
  }
  if (membre.role === "ANIMATEUR") {
    return {
      ok: false,
      message: "Le rôle d'animateur se gère côté SylvaGreen, pas depuis le club.",
    };
  }

  await prisma.clubMembre.update({
    where: { id: membre.id },
    data: {
      statut: "BLOQUE",
      bloqueMotif: motif,
      bloqueAt: new Date(),
      bloquePar: ctx.animateur.email,
    },
  });

  revalidatePath("/mon-club");
  return {
    ok: true,
    message: "Membre bloqué — le motif est tracé ; SylvaGreen pourra le réactiver.",
  };
}
