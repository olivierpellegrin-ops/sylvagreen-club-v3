import type { DefaultSession } from "next-auth";

// Augmentation des types Auth.js pour les champs du chantier :
// rôle du compte, session de club active et, pour l'entrée BO
// animateur (C10), la fiche AnimateurPotentiel rattachée.

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      role: string;
      sessionId: string;
      animateurPotentielId?: string;
    } & DefaultSession["user"];
  }

  interface User {
    role: string;
    sessionId: string;
    animateurPotentielId?: string;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    role: string;
    sessionId: string;
    animateurPotentielId?: string;
  }
}
