import type { DefaultSession } from "next-auth";

// Augmentation des types Auth.js pour les champs du chantier :
// rôle du compte et session de club active.

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      role: string;
      sessionId: string;
    } & DefaultSession["user"];
  }

  interface User {
    role: string;
    sessionId: string;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    role: string;
    sessionId: string;
  }
}
