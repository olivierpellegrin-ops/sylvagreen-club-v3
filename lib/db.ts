import { PrismaClient, type Prisma } from "@prisma/client";

// Client Prisma singleton : évite d'ouvrir un pool de connexions par requête
// en développement (rechargement à chaud de Next.js).
const globalForPrisma = globalThis as unknown as { prisma: PrismaClient | undefined };

export const prisma = globalForPrisma.prisma ?? new PrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
// ---------------------------------------------------------------------------
// Verrou de session (synchronisation multi-joueurs, 03/12)
// ---------------------------------------------------------------------------

// Toute mutation de l'état de jeu d'une session de club (prise ou
// retrait de position, jeton de saisie, validation d'étape, révélation
// d'événement, création/édition/clôture d'affaire, déplacement au
// calendrier, reset, chrono) s'exécute à l'intérieur de ce verrou :
// un SELECT ... FOR UPDATE sur la ligne ClubSession, pris en tête
// d'une transaction interactive, puis toutes les lectures et
// écritures de la mutation se font sur le client de transaction.
//
// Pourquoi un verrou de session plutôt qu'un verrou par affaire : à
// l'échelle d'un club (10-20 joueurs, une session = une partie), il
// sérialise proprement toutes les mutations de la partie, y compris la
// course « un joueur prend une position pendant que l'animateur valide
// l'étape » (la validation réécrit le journal depuis l'état des
// positions : une position glissée au milieu du calcul casserait la
// cohérence trésorerie/journal). Un seul verrou, toujours le même,
// jamais imbriqué : aucun interblocement possible par construction.
//
// RÈGLE ABSOLUE : ne jamais appeler withSessionLock (ni une fonction
// qui l'utilise en interne) depuis l'intérieur d'une exécution de
// withSessionLock — deux transactions interactives vivent sur deux
// connexions, la seconde attendrait indéfiniment un verrou détenu par
// la première (interblocement de soi-même). Les fonctions verrouillées
// ne s'appellent donc jamais entre elles.
export async function withSessionLock<T>(
  sessionId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      // Verrou pessimiste sur la ligne de session : tout autre
      // withSessionLock de la même session (autre joueur, animateur,
      // autre instance serveur — le verrou vit dans PostgreSQL)
      // attend ici quelques millisecondes, puis relit un état frais.
      await tx.$queryRaw`SELECT id FROM "ClubSession" WHERE id = ${sessionId} FOR UPDATE`;
      return fn(tx);
    },
    // La validation d'étape réécrit le journal complet de la session
    // dans la même transaction : marge confortable au-delà des 5 s
    // par défaut.
    { timeout: 15_000, maxWait: 10_000 }
  );
}
