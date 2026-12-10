import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";

import BoShell from "@/components/animation/BoShell";
import BoTabs from "@/components/animation/BoTabs";
import CarteClubs, {
  type CarteAffaireItem,
  type CarteAffectationItem,
  type CarteClubItem,
  type CarteJoueurItem,
} from "@/components/animation/CarteClubs";

// Écran CLB-1 « Carte des clubs » (brique C2, chantier « Clubs
// investisseurs », spec v3.1) : vue ADMIN du pilotage départemental.
// La page sert de porte d'entrée réservée aux administrateurs (les
// animateurs restent sur /animation, leur club n'est pas encore
// rattaché — brique C4) et prépare les données sérialisables de la
// carte : clubs (statut, horizon, session liée éventuelle), stock
// d'affaires (localisation C2), joueurs du tampon Zoho (C1) et
// affectations club↔affaire (C1).
//
// LECTURE SEULE en C2 : la carte et son panneau latéral n'offrent
// aucune action, les affectations/rattachements arrivent en C3.

export const dynamic = "force-dynamic";

export default async function ClubsPage() {
  const session = await auth();
  if (!session?.user?.sessionId) {
    redirect("/login");
  }
  if (session.user.role !== "ADMIN") {
    redirect("/animation");
  }

  const [clubs, affaires, joueurs, affectations, membres, sessionsLiees] =
    await Promise.all([
      prisma.club.findMany({
        orderBy: [{ codeDept: "asc" }, { nom: "asc" }],
      }),
      prisma.readyDeal.findMany({
        orderBy: { pushedAt: "desc" },
      }),
      prisma.joueurPotentiel.findMany({
        orderBy: [{ nom: "asc" }, { prenom: "asc" }],
      }),
      prisma.clubAffaire.findMany(),
      prisma.clubMembre.findMany(),
      prisma.clubSession.findMany({
        where: { clubId: { not: null } },
        select: { clubId: true, invitationCode: true },
      }),
    ]);

  // Session de jeu déjà rattachée au club (clubId posé sur la
  // ClubSession), affichée dans le panneau département.
  const sessionParClub = new Map<string, string>();
  for (const s of sessionsLiees) {
    if (s.clubId !== null) {
      sessionParClub.set(s.clubId, s.invitationCode);
    }
  }

  // Club de rattachement de chaque joueur (ClubMembre actif, ni SORTI
  // ni BLOQUE — R-CLB-14).
  const clubParId = new Map(clubs.map((c) => [c.id, c]));
  const clubNomParJoueur = new Map<string, string>();
  for (const m of membres) {
    if (m.statut === "SORTI" || m.statut === "BLOQUE") continue;
    const club = clubParId.get(m.clubId);
    if (club) {
      clubNomParJoueur.set(m.joueurId, club.nom);
    }
  }

  const carteClubs: CarteClubItem[] = clubs.map((c) => ({
    id: c.id,
    nom: c.nom,
    codeDept: c.codeDept,
    // ville nullable côté Prisma : affichage « — » si absente.
    ville: c.ville ?? "—",
    statut: c.statut,
    // horizonAnnee nullable : un club sans année planifiée n'apparaît
    // qu'à l'horizon « Fin 2027 » (visibleClubs filtre <= 2026).
    horizonAnnee: c.horizonAnnee ?? 2027,
    sessionCode: sessionParClub.get(c.id) ?? null,
  }));

  const carteAffaires: CarteAffaireItem[] = affaires.map((a) => ({
    id: a.id,
    name: a.name,
    departement: a.departement,
    ville: a.ville,
    productType: a.productType,
    credibilityNote: a.credibilityNote,
    favourite: a.favourite,
  }));

  const carteJoueurs: CarteJoueurItem[] = joueurs.map((j) => ({
    id: j.id,
    nomComplet: [j.prenom, j.nom].filter(Boolean).join(" "),
    codeDept: j.codeDept,
    ville: j.ville,
    source: j.source,
    statut: j.statut,
    clubNom: clubNomParJoueur.get(j.id) ?? null,
  }));

  const carteAffectations: CarteAffectationItem[] = affectations.map((a) => ({
    clubId: a.clubId,
    affaireId: a.affaireId,
    mode: a.mode,
    portee: a.portee,
  }));

  return (
    <BoShell subtitle="Clubs investisseurs · carte départementale">
      <BoTabs active="clubs" />
      <CarteClubs
        clubs={carteClubs}
        affaires={carteAffaires}
        joueurs={carteJoueurs}
        affectations={carteAffectations}
      />
    </BoShell>
  );
}
