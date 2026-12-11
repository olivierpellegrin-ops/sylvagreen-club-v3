"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { porteeEntre } from "@/lib/departements";

// Brique C10 (ANIM-1) : actions de l'écran « Mon club » du BO
// animateur. SÉCURITÉ : chaque action vérifie côté serveur que le
// club appartient bien à l'animateur connecté (AnimateurPotentiel
// par email du compte, Club.animateurId) — la page filtre déjà,
// l'action revérifie, rien ne passe par un identifiant de confiance
// client. Style du chantier : retour { ok, message } affiché par
// MonClubActionForm, revalidatePath, échec sans levée.

export type MonClubEtat = { ok: boolean; message: string };

// Récupère l'animateur connecté + le club SI le club lui appartient.
// Null = refus silencieux (garde des écrans S8).
async function contexte(clubId: string) {
  const session = await auth();
  const role = session?.user?.role;
  if (!session?.user?.email || (role !== "ANIMATOR" && role !== "ADMIN")) {
    return null;
  }
  const animateur = await prisma.animateurPotentiel.findUnique({
    where: { email: session.user.email },
  });
  if (!animateur || animateur.statut === "ECARTE") return null;
  const club = await prisma.club.findFirst({
    where: { id: clubId, animateurId: animateur.id },
  });
  if (!club) return null;
  return { animateur, club };
}

// R-CLB-15 : intégration d'une nouvelle affaire au club par
// l'animateur — uniquement READY, département renseigné, et de
// portée LOCALE ou VOISINAGE depuis le club (JAMAIS NATIONALE :
// l'affectation nationale reste du ressort de l'administrateur).
// Idempotente par l'unicité [clubId, affaireId, mode] (R-CLB-4).
export async function integrerAffaireAction(
  _prev: MonClubEtat,
  formData: FormData,
): Promise<MonClubEtat> {
  const clubId = formData.get("clubId")?.toString() ?? "";
  const affaireId = formData.get("affaireId")?.toString() ?? "";
  const ctx = await contexte(clubId);
  if (!ctx) return { ok: false, message: "Action refusée — ce club n'est pas le vôtre." };

  const affaire = await prisma.readyDeal.findUnique({
    where: { id: affaireId },
  });
  if (!affaire || affaire.status !== "READY" || !affaire.departement) {
    return {
      ok: false,
      message: "Affaire indisponible : elle doit être prête et localisée.",
    };
  }
  const portee = porteeEntre(ctx.club.codeDept, affaire.departement);
  if (portee === "NATIONALE") {
    return {
      ok: false,
      message:
        "Affaire hors de votre territoire : un club n'intègre que des affaires locales ou de voisinage (R-CLB-15).",
    };
  }

  await prisma.clubAffaire.upsert({
    where: {
      clubId_affaireId_mode: {
        clubId: ctx.club.id,
        affaireId: affaire.id,
        mode: "SIMULATION",
      },
    },
    create: {
      clubId: ctx.club.id,
      affaireId: affaire.id,
      portee,
      mode: "SIMULATION",
      affectePar: `${ctx.animateur.nom} (animateur)`,
    },
    update: {},
  });

  revalidatePath("/mon-club");
  return {
    ok: true,
    message: `« ${affaire.name} » intégrée au catalogue du club (${portee.toLowerCase()}).`,
  };
}

// R-CLB-4 : retrait d'une affaire — RÉVERSIBLE tant qu'aucune session
// n'a consommé l'affaire (un Deal lié existe) ; sinon refus explicite,
// l'affaire fait partie de l'historique du jeu.
export async function retirerAffaireAction(
  _prev: MonClubEtat,
  formData: FormData,
): Promise<MonClubEtat> {
  const clubId = formData.get("clubId")?.toString() ?? "";
  const affaireId = formData.get("affaireId")?.toString() ?? "";
  const ctx = await contexte(clubId);
  if (!ctx) return { ok: false, message: "Action refusée — ce club n'est pas le vôtre." };

  const consommee = await prisma.deal.findFirst({
    where: { readyDealId: affaireId, session: { clubId: ctx.club.id } },
    select: { id: true },
  });
  if (consommee) {
    return {
      ok: false,
      message:
        "Retrait impossible : une session a déjà consommé cette affaire (R-CLB-4).",
    };
  }

  const res = await prisma.clubAffaire.deleteMany({
    where: { clubId: ctx.club.id, affaireId },
  });
  revalidatePath("/mon-club");
  return res.count > 0
    ? { ok: true, message: "Affaire retirée du club — le retrait reste réversible." }
    : { ok: false, message: "Cette affaire n'est plus affectée au club." };
}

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
