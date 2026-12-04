"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { z } from "zod";

import {
  confirmPlayerStep,
  passPlayerStep,
  removePosition,
  takePosition,
  unlockCurrentStep,
} from "@/lib/orders";
import { requirePlayer } from "@/lib/player";
import { bumpRevision } from "@/lib/realtime";

// Actions de la passation d'ordre (brique S6, spec §4.1) : écran FO-3
// (confirmation d'ordre), panier de l'étape et bouton unique du
// bandeau d'étapes (« Valider / Éditer / Je passe », spec §3.3).
// Server Actions uniquement, aucune API d'écriture ouverte.

const dealIdSchema = z.string().min(1, "Affaire requise.");
// Destination après l'ordre : catalogue par défaut, fiche affaire en
// édition (S10g) — chemins internes uniquement (pas d'URL ouverte).
const redirectToSchema = z
  .string()
  .refine((value) => value === "/" || value.startsWith("/affaires/"));
const percentageSchema = z.coerce
  .number()
  .int()
  // 0 % n'est accepté au transport que pour l'ajustement d'une
  // affaire close par remplissage (libérer tout le complément non
  // validé, règle 03/12) : le moteur refuse 0 % dans tout autre
  // contexte avec le code « part-invalide ».
  .refine(
    (value) => value >= 0 && value <= 100 && value % 10 === 0,
    "Part invalide : pourcentage de 0 % à 100 % par tranches de 10."
  );

function revalidatePlayerPages() {
  revalidatePath("/");
  revalidatePath("/portefeuille");
}

// Confirmation d'ordre (FO-3) : crée la position (le joueur détient
// son jeton de saisie, S6d) et ramène au catalogue (panier visible).
// En édition (S10g), la position existante est mise à jour et le
// joueur revient sur la fiche de l'affaire, position à jour.
export async function takePositionAction(formData: FormData): Promise<void> {
  const parsed = dealIdSchema.safeParse(formData.get("dealId"));
  if (!parsed.success) {
    redirect("/");
  }
  const pct = percentageSchema.safeParse(formData.get("percentage"));
  if (!pct.success) {
    redirect("/affaires/" + parsed.data);
  }
  const next = redirectToSchema.safeParse(formData.get("redirectTo"));
  const { membership } = await requirePlayer();
  const result = await takePosition(membership.id, parsed.data, pct.data);
  await bumpRevision(membership.sessionId);
  revalidatePlayerPages();
  revalidatePath("/affaires/" + parsed.data);
  if (!result.ok) {
    // Synchronisation multi-joueurs (03/12, retour d'Olivier : « Trop
    // tard, la position a été souscrite ») : un refus au moment de la
    // confirmation — la place a été prise par un autre joueur pendant
    // la saisie, ou l'état a changé — SE VOIT. Le joueur reste sur la
    // fiche affaire en état frais (le rendu serveur relit l'affaire),
    // avec le bandeau explicite et le pourcentage restant. Aucun texte
    // libre en paramètre : un code en liste blanche (?refus=…) et le
    // pourcentage (?reste=N).
    const refusParams = new URLSearchParams({ refus: result.code });
    if (result.remainingPct !== null) {
      refusParams.set("reste", String(result.remainingPct));
    }
    redirect(`/affaires/${parsed.data}?${refusParams.toString()}`);
  }
  redirect(next.success ? next.data : "/");
}

// Retrait d'une position du panier (tant que l'étape est ouverte),
// puis retour direct au catalogue : le joueur retouche son panier
// depuis la liste des affaires, pas depuis la fiche.
export async function removePositionAction(formData: FormData): Promise<void> {
  const parsed = dealIdSchema.safeParse(formData.get("dealId"));
  if (!parsed.success) {
    return;
  }
  const { membership } = await requirePlayer();
  await removePosition(membership.id, parsed.data);
  await bumpRevision(membership.sessionId);
  revalidatePlayerPages();
  redirect("/");
}

// « Valider mes positions » : confirmation du panier du joueur sur
// l'étape courante (barrière niveau 1).
export async function confirmStepAction(): Promise<void> {
  const { membership } = await requirePlayer();
  await confirmPlayerStep(membership.id);
  await bumpRevision(membership.sessionId);
  revalidatePlayerPages();
}

// « Je passe cette étape » : action secondaire du bouton unique.
export async function passStepAction(): Promise<void> {
  const { membership } = await requirePlayer();
  await passPlayerStep(membership.id);
  await bumpRevision(membership.sessionId);
  revalidatePlayerPages();
}

// « Éditer mes positions » (déverrouille après confirmation) ou
// « Reprendre mes positions » (après un « Je passe »).
export async function unlockStepAction(): Promise<void> {
  const { membership } = await requirePlayer();
  await unlockCurrentStep(membership.id);
  await bumpRevision(membership.sessionId);
  revalidatePlayerPages();
}
