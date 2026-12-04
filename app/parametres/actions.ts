"use server";

import { revalidatePath } from "next/cache";

import { z } from "zod";

import { prisma } from "@/lib/db";
import { requirePlayer } from "@/lib/player";
import {
  parsePreferences,
  PREFERENCE_KEYS,
  togglePreference,
} from "@/lib/preferences";

// Actions des paramètres d'utilisation (maquette FO-7, brique S8) :
// bascule d'une préférence persistée sur le compte (User.preferences).
// Server Action uniquement, aucune API d'écriture ouverte. Les envois
// email qui liront ces préférences arrivent avec la brique T1.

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
