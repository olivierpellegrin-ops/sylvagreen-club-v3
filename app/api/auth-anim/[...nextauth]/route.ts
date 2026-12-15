import { animHandlers } from "@/lib/auth";

// Routes de l'instance ANIMATEUR (brique C11) : les actions Auth.js
// (csrf, callback/credentials, signout) vivent sous /api/auth-anim,
// basePath explicite dans lib/auth.ts - les cookies animateur
// (sgclub.anim-*) sont SÉPARÉS de ceux du joueur, les deux profils
// peuvent donc être connectés en même temps sur le même PC.

export const { GET, POST } = animHandlers;
