"use server";

import { revalidatePath } from "next/cache";

import { z } from "zod";

import { prisma } from "@/lib/db";
import { ibanValide, normaliserIban } from "@/lib/kyc";
import { requirePlayer } from "@/lib/player";
import {
  parsePreferences,
  PREFERENCE_KEYS,
  togglePreference,
} from "@/lib/preferences";

// Actions des paramètres (maquette FO-7) : bascule d'une préférence
// persistée sur le compte (User.preferences, brique S8) et, depuis
// la brique C8, soumission du parcours KYC (R-CLB-10 : IBAN de
// simulation). Server Action uniquement, aucune API d'écriture
// ouverte. Les envois email qui liront ces préférences arrivent avec
// la brique T1.

const keySchema = z.enum(PREFERENCE_KEYS);

export async function togglePreferenceAction(
  formData: FormData
): Promise<void> {
  const parsed = keySchema.safeParse(formData.get("key"));
  if (!parsed.success) {
    return;
  }
  const { user } = await requirePlayer();
  const account = await prisma.user.findUnique({ where: { id: user.id } });
  if (!account) {
    return;
  }
  const next = togglePreference(
    parsePreferences(account.preferences),
    parsed.data
  );
  await prisma.user.update({
    where: { id: account.id },
    data: { preferences: next },
  });
  revalidatePath("/parametres");
}

// C8 (R-CLB-10) : soumission de l'IBAN de simulation du parcours
// KYC. Garde triple, en style S8 (échec silencieux : la carte KYC
// rafraîchie montre le statut réel, l'utilisateur voit que ça
// n'a pas avancé) : IBAN bien formé, parcours pas déjà validé,
// compte rattaché à un club — le KYC ne s'ouvre qu'aux membres,
// l'invite « sans relâche » ne commence qu'au rattachement.
const ibanSchema = z
  .string()
  .trim()
  .refine(ibanValide, "IBAN invalide.");

export async function soumettreKycAction(
  formData: FormData
): Promise<void> {
  const parsed = ibanSchema.safeParse(formData.get("iban"));
  if (!parsed.success) {
    return;
  }
  const { user } = await requirePlayer();
  const account = await prisma.user.findUnique({ where: { id: user.id } });
  if (!account || account.kycStatut === "VALIDE") {
    return;
  }
  // Même chaîne de rapprochement que la vitrine C8 : email →
  // JoueurPotentiel → ClubMembre ACTIF.
  const potentiel = user.email
    ? await prisma.joueurPotentiel.findUnique({
        where: { email: user.email },
      })
    : null;
  if (!potentiel) {
    return;
  }
  const membre = await prisma.clubMembre.findFirst({
    where: { joueurId: potentiel.id, statut: "ACTIF" },
  });
  if (!membre) {
    return;
  }
  await prisma.user.update({
    where: { id: account.id },
    data: {
      kycIban: normaliserIban(parsed.data),
      kycStatut: "SOUMIS",
      kycSoumisAt: new Date(),
    },
  });
  revalidatePath("/parametres");
}
