"use server";

import { signOut } from "@/lib/auth";

// Recette 12/12 (retour d'Olivier) : il manquait un bouton
// « Déconnexion » à côté de l'identité — sans lui, impossible de
// changer de profil (joueur ↔ animateur) pendant la recette.
// Efface le cookie de session du jeu et ramène à l'écran /login.
export async function deconnexion(): Promise<void> {
  await signOut({ redirectTo: "/login" });
}
