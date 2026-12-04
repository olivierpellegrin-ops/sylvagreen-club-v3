import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";

import { prisma } from "@/lib/db";
import { loginSchema, registerSchema } from "@/lib/schemas";

// Authentification mode simulation (spec §8.2) : email + code
// d'invitation à 6 chiffres de la session de club. Première connexion =
// inscription ; connexions suivantes = reprise de session par email.
// L'authentification renforcée (mot de passe, 2FA) relève du mode réel,
// différé : le champ passwordHash est prêt dans le schéma.

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true,
  session: { strategy: "jwt" },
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
      }
      return session;
    },
  },
});
