// Brique C10 (spec clubs v3.1 §8-ter, R-CLB-12/R-CLB-13) : codes
// d'activation de club. Un club possède un code unique à 6 caractères
// alphanumériques majuscules (Club.activationCode, généré par le BO
// Zoho) ; le joueur le saisit sur son espace vitrine pour rejoindre
// le club. Module PUR, sans base ni réseau : toute la règle
// d'éligibilité est décidée ici, testable hors ligne (activation.test.ts).

// Format d'un code d'activation : 6 caractères alphanumériques
// majuscules (lettres et chiffres — PAS le format du code
// d'invitation de session, qui est 6 chiffres).
export const CODE_6_RE = /^[A-Z0-9]{6}$/;

// Normalisation de la saisie joueur : espaces retirés, majuscules.
// Un code copié-collé « ab12cd  » devient « AB12CD ».
export function normaliserCodeActivation(saisi: string | null | undefined): string {
  return (saisi ?? "").trim().toUpperCase();
}

export interface JoueurActivation {
  id: string;
  email: string;
  codeDept: string | null;
}

export interface ClubActivation {
  id: string;
  codeDept: string;
  nom: string;
}

export interface MembreExistant {
  statut: "INVITE" | "ACTIF" | "SORTI" | "BLOQUE";
  principal: boolean;
}

export type ResultatActivation =
  | { resultat: "MEMBRE"; motif: string | null; principal: boolean }
  | { resultat: "REFUSE"; motif: string };

// R-CLB-13 — un joueur n'active que les codes des clubs de SON
// département (il devient alors MEMBRE principal) ou des clubs qui
// l'ont INVITÉ (l'activation confirme l'invitation, membre non
// principal). Tout autre code est REFUSÉ avec un message explicite.
// R-CLB-14 — un membre BLOQUE ne se réactive pas par code : seul
// l'administrateur du BO Zoho retire ou réactive.
export function deciderActivation(
  joueur: JoueurActivation,
  club: ClubActivation,
  membre: MembreExistant | null,
): ResultatActivation {
  if (membre) {
    if (membre.statut === "BLOQUE") {
      return {
        resultat: "REFUSE",
        motif:
          "Vous êtes bloqué sur le club « " +
          club.nom +
          " ». Seul SylvaGreen peut réactiver votre accès.",
      };
    }
    if (membre.statut === "ACTIF") {
      // Déjà membre : l'activation est idempotente, sans effet.
      return {
        resultat: "MEMBRE",
        motif: "Déjà membre du club — le code ne change rien.",
        principal: membre.principal,
      };
    }
    if (membre.statut === "SORTI") {
      return {
        resultat: "REFUSE",
        motif:
          "Vous avez quitté le club « " +
          club.nom +
          " ». Seul SylvaGreen peut vous y rattacher à nouveau.",
      };
    }
    // INVITE : le code confirme l'invitation — le joueur devient
    // membre ACTIF, non principal (R-CLB-8 : club principal unique).
    return {
      resultat: "MEMBRE",
      motif: "Invitation confirmée par le code — bienvenue au club.",
      principal: false,
    };
  }

  // Pas encore rattaché à ce club.
  if (!joueur.codeDept) {
    return {
      resultat: "REFUSE",
      motif:
        "Votre département n'est pas renseigné — complétez votre fiche auprès de SylvaGreen avant d'activer un code.",
    };
  }
  if (joueur.codeDept === club.codeDept) {
    // Club de son département : membre principal (R-CLB-6).
    return { resultat: "MEMBRE", motif: null, principal: true };
  }
  return {
    resultat: "REFUSE",
    motif:
      "Le club « " +
      club.nom +
      " » est hors de votre département (" +
      joueur.codeDept +
      ") et vous n'y êtes pas invité — l'appartenance à un club se décide avec SylvaGreen.",
  };
}
