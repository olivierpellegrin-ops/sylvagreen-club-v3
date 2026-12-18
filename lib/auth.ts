import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";

import { prisma } from "@/lib/db";
import { loginSchema, registerSchema } from "@/lib/schemas";
import { CODE_6_RE } from "@/lib/activation";

// Brique C11 « séparation des environnements » : le joueur et
// l'animateur vivent désormais dans DEUX sessions Auth.js distinctes,
// portées par DEUX cookies différents - on peut donc être connecté
// joueur ET animateur À LA FOIS sur le même PC (l'animateur qui joue
// reste un joueur à part entière, cf. recette du 12/12).
//
//   - Instance JOUEUR : cookie « sgclub.player-token », routes par
//     défaut /api/auth/* (login + inscription, code d'invitation de
//     session à 6 chiffres + email).
//   - Instance ANIMATEUR : cookie « sgclub.anim-token », routes
//     dédiées /api/auth-anim/* (email + code animateur personnel
//     AnimateurPotentiel.codeAnimateur, entrée BO de C10). L'écran
//     d'accueil de l'animateur est /mon-club, le back-office
//     d'animation vit sous /animation.
//
// Le cookie joueur historique « sgclub.session-token » (C10.2)
// disparaît : une reconnexion unique est demandée à tout le monde.
// Les cookies CSRF et callbackUrl sont eux aussi séparés par profil,
// sinon la connexion à l'un écraserait le jeton de l'autre (leçon
// C10.2 : les cookies ignorent les ports, seul le NOM les isole).
//
// L'authentification renforcée (mot de passe, 2FA) relève du mode
// actif réel, différé : le champ passwordHash est prêt dans le schéma.

const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  path: "/",
  secure: process.env.NODE_ENV === "production",
} as const;

// ---------------------------------------------------------------------------
// Instance JOUEUR (front-office du jeu)
// ---------------------------------------------------------------------------

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true,
  session: { strategy: "jwt" },
  cookies: {
    sessionToken: {
      name: "sgclub.player-token",
      options: cookieOptions,
    },
    csrfToken: {
      name: "sgclub.player.csrf-token",
      options: cookieOptions,
    },
    callbackUrl: {
      name: "sgclub.player.callback-url",
      options: cookieOptions,
    },
  },
  pages: { signIn: "/login" },
  providers: [
    Credentials({
      credentials: {
        mode: {},
        code: {},
        email: {},
        firstName: {},
        lastName: {},
        phone: {},
        consent: {},
        confirmName: {},
      },
      authorize: async (raw) => {
        const mode = raw?.mode === "register" ? "register" : "login";

        const base = loginSchema.safeParse({
          code: raw?.code,
          email: raw?.email,
        });
        if (!base.success) return null;
        const code = base.data.code;
        const email = base.data.email.trim().toLowerCase();

        const clubSession = await prisma.clubSession.findUnique({
          where: { invitationCode: code },
        });
        if (!clubSession || !clubSession.isOpen) return null;

        if (mode === "register") {
          const parsed = registerSchema.safeParse({
            code,
            email,
            firstName: raw?.firstName,
            lastName: raw?.lastName,
            phone: raw?.phone ?? "",
            consent: raw?.consent === "true" || raw?.consent === true,
          });
          if (!parsed.success) return null;

          // Recherche insensible à la casse : l'email est
          // normalisé en minuscules ici, mais une fiche ancienne
          // peut rester avec des majuscules en base.
          const taken = await prisma.user.findFirst({
            where: { email: { equals: email, mode: "insensitive" } },
          });
          if (taken) return null;

          // Sécurité « invités de session » (retour recette 18/12) :
          // l'endpoint flow refuse déjà, ici on ne fait confiance à
          // personne — si la session a une liste d'invités, l'email
          // DOIT y figurer pour créer un compte dedans.
          const nbInvites = await prisma.playerInvite.count({
            where: { sessionId: clubSession.id },
          });
          if (nbInvites > 0) {
            const invite = await prisma.playerInvite.findFirst({
              where: {
                sessionId: clubSession.id,
                email: { equals: email, mode: "insensitive" },
              },
              select: { id: true },
            });
            if (!invite) {
              console.warn(
                "[inscription] refus pour " +
                  email +
                  " : email absent de la liste des invités de la session."
              );
              return null;
            }
          }

          // Garde anti-doublon (retour recette 17/12) : l'identité
          // d'un joueur est SON EMAIL (pas de mot de passe en mode
          // simulation). Une reconnexion saisie avec un email
          // différent (faute de frappe, remplissage automatique de
          // la tablette) tombait dans l'inscription et créait une
          // SECONDE fiche au même prénom/nom — deux lignes joueurs
          // au back-office, enveloppe 200 000 € neuve comprise.
          // Refus sauf confirmation explicite « je suis une autre
          // personne » (homonyme réel) passée par le formulaire
          // après avertissement (confirmName).
          const homonyme = await prisma.user.findFirst({
            where: {
              firstName: {
                equals: parsed.data.firstName,
                mode: "insensitive",
              },
              lastName: {
                equals: parsed.data.lastName,
                mode: "insensitive",
              },
              memberships: { some: { sessionId: clubSession.id } },
            },
            select: { id: true },
          });
          if (homonyme !== null && raw?.confirmName !== "true") {
            console.warn(
              "[inscription] refus pour " +
                email +
                " : un joueur au même prénom/nom (" +
                parsed.data.firstName +
                " " +
                parsed.data.lastName +
                ") est déjà membre de la session — probable reconnexion avec un email différent."
            );
            return null;
          }

          const user = await prisma.user.create({
            data: {
              email,
              firstName: parsed.data.firstName,
              lastName: parsed.data.lastName,
              phone: parsed.data.phone === "" ? null : parsed.data.phone,
              role: "PLAYER",
              consentAt: new Date(),
            },
          });
          await prisma.membership.create({
            data: { userId: user.id, sessionId: clubSession.id },
          });
          return {
            id: user.id,
            email: user.email,
            name: user.firstName + " " + user.lastName,
            role: user.role,
            sessionId: clubSession.id,
          };
        }

        // Reprise de session : lookup insensible à la casse (fiche
        // ancienne à majuscules possible en base).
        const user = await prisma.user.findFirst({
          where: { email: { equals: email, mode: "insensitive" } },
        });
        if (!user) return null;

        const membership = await prisma.membership.findUnique({
          where: {
            userId_sessionId: { userId: user.id, sessionId: clubSession.id },
          },
        });
        if (!membership) {
          // Sécurité « invités de session » (retour recette 18/12) :
          // un compte CONNU qui n'est pas encore membre ne peut
          // entrer que si la session l'a invité (liste vide = entrée
          // libre, comportement historique). Un membre existant passe
          // toujours (contrôlé AVANT, via la recherche ci-dessus).
          const nbInvites = await prisma.playerInvite.count({
            where: { sessionId: clubSession.id },
          });
          if (nbInvites > 0) {
            const invite = await prisma.playerInvite.findFirst({
              where: {
                sessionId: clubSession.id,
                email: { equals: email, mode: "insensitive" },
              },
              select: { id: true },
            });
            if (!invite) {
              console.warn(
                "[connexion] refus pour " +
                  email +
                  " : email absent de la liste des invités de la session."
              );
              return null;
            }
          }
          // Entrée dans une nouvelle session : l'enveloppe de départ
          // (200 000,00 €) est créditée par défaut à la création.
          await prisma.membership.create({
            data: { userId: user.id, sessionId: clubSession.id },
          });
        }
        return {
          id: user.id,
          email: user.email,
          name: user.firstName + " " + user.lastName,
          role: user.role,
          sessionId: clubSession.id,
        };
      },
    }),
  ],
  callbacks: {
    jwt({ token, user }) {
      if (user) {
        token.role = user.role;
        token.sessionId = user.sessionId;
        token.animateurPotentielId = user.animateurPotentielId;
      }
      return token;
    },
    session({ session, token }) {
      if (session.user) {
        session.user.id = token.sub ?? "";
        // Selon la version d'Auth.js, les champs additionnels du JWT
        // restent typés unknown : cast explicite.
        session.user.role = token.role as string;
        session.user.sessionId = token.sessionId as string;
        session.user.animateurPotentielId =
          token.animateurPotentielId as string | undefined;
      }
      return session;
    },
  },
});

// ---------------------------------------------------------------------------
// Instance ANIMATEUR (back-office « Mon club » + « Animation »)
// ---------------------------------------------------------------------------

// Entrée BO animateur (C10, spec clubs v3.1 §8-ter) : email + code
// animateur personnel (généré par l'administrateur du BO Zoho). La
// fiche animateur vient du flux n°3 du BO Zoho (balise « Animateur
// Club ») ; sa première connexion ici crée le compte User rôle
// ANIMATOR (rapprochement par email) et ouvre l'écran « Mon club »
// (ANIM-1), sans session de jeu - la session de jeu animée se
// résout côté serveur depuis ses clubs (lib/animSession.ts).
export const {
  handlers: animHandlers,
  auth: authAnim,
  signIn: signInAnim,
  signOut: signOutAnim,
} = NextAuth({
  trustHost: true,
  // Routes dédiées : montées dans
  // app/api/auth-anim/[...nextauth]/route.ts. Le basePath est
  // EXPPLICITE : @auth/core dérive l'action (csrf, callback,
  // signout…) en retirant CE préfixe du chemin de la requête.
  basePath: "/api/auth-anim",
  session: { strategy: "jwt" },
  cookies: {
    sessionToken: {
      name: "sgclub.anim-token",
      options: cookieOptions,
    },
    csrfToken: {
      name: "sgclub.anim.csrf-token",
      options: cookieOptions,
    },
    callbackUrl: {
      name: "sgclub.anim.callback-url",
      options: cookieOptions,
    },
  },
  pages: { signIn: "/login" },
  providers: [
    Credentials({
      credentials: {
        mode: {},
        code: {},
        email: {},
      },
      authorize: async (raw) => {
        const emailAnim = (raw?.email ?? "").toString().trim().toLowerCase();
        const codeAnim = (raw?.code ?? "").toString().trim().toUpperCase();
        if (!emailAnim || !CODE_6_RE.test(codeAnim)) return null;

        const animateur = await prisma.animateurPotentiel.findUnique({
          where: { email: emailAnim },
        });
        // Fiche inconnue, code non généré, code différent ou
        // animateur écarté : refus identique, sans indice.
        if (
          !animateur ||
          !animateur.codeAnimateur ||
          animateur.codeAnimateur !== codeAnim ||
          animateur.statut === "ECARTE"
        ) {
          // Trace serveur (console du npm run dev) : la raison EXACTE
          // du refus, pour diagnostiquer un login animateur qui échoue.
          // Le client continue de recevoir le même refus, sans indice.
          const raison = !animateur
            ? "fiche animateur absente de la base du jeu"
            : !animateur.codeAnimateur
              ? "aucun code généré pour cette fiche (BO, écran Animateurs)"
              : animateur.codeAnimateur !== codeAnim
                ? "code différent de celui attendu en base"
                : "animateur écarté";
          console.warn(
            "[login animateur] refus pour " + emailAnim + " : " + raison
          );
          return null;
        }

        // Compte de connexion : créé au premier login animateur,
        // rapproché par email (le compte peut déjà exister s'il joue
        // aussi - son rôle passe alors à ANIMATOR en base).
        let user = await prisma.user.findUnique({ where: { email: emailAnim } });
        if (!user) {
          const morceaux = animateur.nom.split(/\s+/).filter(Boolean);
          const prenom = morceaux[0] ?? animateur.nom;
          const reste = morceaux.slice(1).join(" ");
          user = await prisma.user.create({
            data: {
              email: emailAnim,
              firstName: prenom,
              lastName: reste === "" ? animateur.nom : reste,
              role: "ANIMATOR",
            },
          });
        } else if (user.role === "PLAYER") {
          user = await prisma.user.update({
            where: { id: user.id },
            data: { role: "ANIMATOR" },
          });
        }
        return {
          id: user.id,
          email: user.email,
          name: user.firstName + " " + user.lastName,
          role: "ANIMATOR",
          // L'entrée BO animateur n'ouvre AUCUNE session de jeu :
          // sessionId vide, la session animée se résout autrement
          // (lib/animSession.ts).
          sessionId: "",
          animateurPotentielId: animateur.id,
        };
      },
    }),
  ],
  callbacks: {
    jwt({ token, user }) {
      if (user) {
        token.role = user.role;
        token.sessionId = user.sessionId;
        token.animateurPotentielId = user.animateurPotentielId;
      }
      return token;
    },
    session({ session, token }) {
      if (session.user) {
        session.user.id = token.sub ?? "";
        session.user.role = token.role as string;
        session.user.sessionId = token.sessionId as string;
        session.user.animateurPotentielId =
          token.animateurPotentielId as string | undefined;
      }
      return session;
    },
  },
});
