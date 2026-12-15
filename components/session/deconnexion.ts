"use server";

import { signOut, signOutAnim } from "@/lib/auth";

// Brique C11 « séparation des environnements » : DEUX déconnexions,
// une par profil. Chaque bouton n'efface QUE le cookie de son
// profil - se déconnecter animateur ne déconnecte pas le joueur
// connecté sur le même PC (et inversement).

// Déconnexion JOUEUR (cookie sgclub.player-token) - bandeau du
// front-office (PlayerShell).
export async function deconnexion(): Promise<void> {
  await signOut({ redirectTo: "/login" });
}

// Déconnexion ANIMATEUR (cookie sgclub.anim-token) - bandeau du
// back-office (BoShell : Mon club + Animation).
export async function deconnexionAnimateur(): Promise<void> {
  await signOutAnim({ redirectTo: "/login?profil=animateur" });
}
