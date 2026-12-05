"use server";

import { revalidatePath } from "next/cache";

import { type Prisma } from "@prisma/client";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { dealToStockImport, importNewCount } from "@/lib/readyDeals";

// Import d'essai vers le stock tampon (brique G1, spec §3 «
// Alimentation du stock pour l'essai », décision Olivier) : le
// chantier 1 (push Zoho) n'étant pas encore codé, le stock est
// alimenté par COPIE des affaires déjà créées dans le club courant.
// Outil JETABLE : il disparaîtra en mode actif, remplacé par le
// flux Zoho.
//
// Règles :
//   - rejouable sans doublonnage : seules les affaires dont le nom
//     n'existe pas encore au stock sont copiées ;
//   - 2 à 3 affaires volontairement laissées NOUVELLES (les plus
//     récemment modifiées) pour tester le parcours d'édition
//     obligatoire ; les autres arrivent PRÊTES (leurs données sont
//     complètes et valides, issues du catalogue) ;
//   - pas de zohoDealId (l'import ne vient pas de Zoho) ;
//   - le stock est GLOBAL (D-G2 : invisible côté joueurs) : pas de
//     verrou de session ni de bump de révision — aucune donnée du
//     jeu ne bouge.

async function requireAnimatorSessionId(): Promise<string> {
  const session = await auth();
  const role = session?.user?.role;
  if (!session?.user?.sessionId || (role !== "ANIMATOR" && role !== "ADMIN")) {
    throw new Error("Action réservée à l'animateur de la session.");
  }
  return session.user.sessionId;
}

export async function importClubDealsToStockAction(): Promise<void> {
  const sessionId = await requireAnimatorSessionId();

  // Les plus récemment modifiées d'abord : ce sont elles que la
  // règle des NOUVELLES retiendra (affaires fraîches = parcours
  // d'édition le plus réaliste).
  const deals = await prisma.deal.findMany({
    where: { sessionId },
    include: { events: true },
    orderBy: { updatedAt: "desc" },
  });
  if (deals.length === 0) {
    throw new Error("Aucune affaire à importer : le club n'a pas encore d'affaire.");
  }

  const existingNames = new Set(
    (
      await prisma.readyDeal.findMany({
        select: { name: true },
      })
    ).map((readyDeal) => readyDeal.name)
  );
  const toImport = deals.filter((deal) => !existingNames.has(deal.name));
  if (toImport.length === 0) {
    throw new Error(
      "Toutes les affaires du club sont déjà dans le stock d'essai."
    );
  }

  const newCount = importNewCount(toImport.length);
  // Champ Json Prisma : null au SOMMET interdit tel quel (clé omise
  // sans script) ; les null IMBRIQUÉS passent au runtime, le cast
  // satisfait seulement le type InputJsonValue.
  await prisma.readyDeal.createMany({
    data: toImport.map((deal, index) => {
      const { eventScript, ...core } = dealToStockImport(deal);
      return {
        ...core,
        status: index < newCount ? ("NEW" as const) : ("READY" as const),
        ...(eventScript !== null
          ? { eventScript: eventScript as unknown as Prisma.InputJsonValue }
          : {}),
      };
    }),
  });

  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
}
