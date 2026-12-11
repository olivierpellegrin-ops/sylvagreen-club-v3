import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";

import { prisma } from "@/lib/db";
import { loginSchema, registerSchema } from "@/lib/schemas";
import { CODE_6_RE } from "@/lib/activation";

// Authentification mode simulation (spec §8.2) : email + code
// d'invitation à 6 chiffres de la session de club. Première connexion =
// inscription ; connexions suivantes = reprise de session par email.
// L'authentification renforcée (mot de passe, 2FA) relève du mode réel,
// différé : le champ passwordHash est prêt dans le schéma.
//
// Brique C10 (spec clubs v3.1 §8-ter) : entrée BO animateur — email +
// code animateur personnel (AnimateurPotentiel.codeAnimateur, généré
// par l'administrateur du BO Zoho). La fiche animateur vient du flux
// n°3 du BO Zoho (balise « Animateur Club ») ; sa première connexion
// ici crée le compte User rôle ANIMATOR (rapprochement par email) et
// ouvre l'écran « Mon club » (ANIM-1), sans session de jeu.

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true,
  session: { strategy: "jwt" },
  // Recette 12/12 : le jeu et le BO Zoho tournent ENSEMBLE sur
  // localhost en dev (ports différents, mais les cookies ignorent
  // les ports) — les deux Auth.js partageaient le nom par défaut
  // « authjs.session-token » : se connecter au jeu écrasait la
  // session du BO (et inversement, « Session expirée » au premier
  // clic dans l'écran Administrateur). Nom dédié au jeu.
  cookies: {
    sessionToken: {
      name: "sgclub.session-token",
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: process.env.NODE_ENV === "production",
      },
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
      },
      authorize: async (raw) => {
        const mode =
          raw?.mode === "register"
            ? "register"
            : raw?.mode === "animator"
              ? "animator"
              : "login";

        // --- Entrée BO animateur (C10) : email + code animateur ---
        // Validation maison : le code animateur est alphanumérique à 6
        // caractères, PAS un code de session à 6 chiffres.
        if (mode === "animator") {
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
            return null;
          }

          // Compte de connexion : créé au premier login animateur,
          // rapproché par email (le compte peut déjà exister s'il joue
          // aussi — son rôle passe alors à ANIMATOR en base).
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
            // sessionId vide, l'écran « Mon club » ne s'en sert pas.
            sessionId: "",
            animateurPotentielId: animateur.id,
          };
        }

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

          const taken = await prisma.user.findUnique({ where: { email } });
          if (taken) return null;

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

        const user = await prisma.user.findUnique({ where: { email } });
        if (!user) return null;

        const membership = await prisma.membership.findUnique({
          where: {
            userId_sessionId: { userId: user.id, sessionId: clubSession.id },
          },
        });
        if (!membership) {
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
