"use server";

import { signInAnim } from "@/lib/auth";

// Brique C11 fix (retour du 15/12) : connexion ANIMATEUR par action
// serveur. L'assistant signInAnim de l'instance Auth.js dédiée
// (/api/auth-anim) porte TOUT le flux côté serveur, jeton CSRF inclus
// (une action serveur Next est déjà protégée contre la falsification).
// Le client ne fait plus de fetch manuel : chaque échec revient avec un
// message précis, jamais un « Erreur réseau » générique.

export type ResultatConnexionAnimateur = {
  ok: boolean;
  message?: string;
};

export async function connexionAnimateur(
  code: string,
  email: string
): Promise<ResultatConnexionAnimateur> {
  const codeAnim = code.trim().toUpperCase();
  const emailAnim = email.trim().toLowerCase();
  if (codeAnim.length !== 6 || !emailAnim) {
    return {
      ok: false,
      message: "Saisissez votre email et le code animateur à 6 caractères.",
    };
  }

  try {
    // redirect: false : signInAnim RENVOIE l'URL de destination au lieu
    // de rediriger - une URL contenant ?error=... en cas de refus, la
    // destination (/mon-club) en cas de succès.
    const url: string = await signInAnim("credentials", {
      mode: "animator",
      code: codeAnim,
      email: emailAnim,
      redirectTo: "/mon-club",
      redirect: false,
    });
    const erreur = new URL(url).searchParams.get("error");
    if (erreur === "CredentialsSignin") {
      return {
        ok: false,
        message:
          "Code animateur ou email incorrect. Vérifiez le code à 6 caractères affiché dans le back-office (écran Animateurs) et l'email de la fiche.",
      };
    }
    if (erreur) {
      return {
        ok: false,
        message:
          "Connexion refusée par le serveur (erreur " +
          erreur +
          "). Relancez le serveur du jeu puis réessayez.",
      };
    }
    return { ok: true };
  } catch (error) {
    // Une redirection Next (NEXT_REDIRECT) ne doit jamais être avalée
    // ici : elle serait perdue pour le navigateur.
    if (
      typeof error === "object" &&
      error !== null &&
      "digest" in error &&
      String((error as { digest?: unknown }).digest).startsWith(
        "NEXT_REDIRECT"
      )
    ) {
      throw error;
    }
    console.error("[login animateur] échec serveur :", error);
    return {
      ok: false,
      message:
        "La connexion a échoué côté serveur. Regardez la console du serveur du jeu (npm run dev) pour le détail, puis réessayez.",
    };
  }
}
