import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  CARTE_VIEWBOX,
  DEPARTEMENTS,
  departementParCode,
  regionDe,
  voisinsDe,
  type Departement,
} from "@/lib/departements";
import { euros } from "@/lib/format";
import PlayerShell from "@/components/player/PlayerShell";
import ActiverClubForm from "@/components/player/ActiverClubForm";

// Vitrine régionale du club (C8, spec clubs v3.1 §9, écran CLB-V) :
// l'écran public du club auquel le compte est rattaché — carte de la
// région (même dataset que la carte CLB-1 du BO Zoho), clubs de la
// région, affaires en cours de souscription et prochaine session.
// PAS de requirePlayer ici : le compte est authentifié mais vit
// aussi HORS d'une partie — le JWT survit à la fermeture d'une
// session de jeu, la vitrine reste accessible.
// R-CLB-10 : même chaîne de rapprochement que le KYC (email →
// JoueurPotentiel → ClubMembre ACTIF d'abord, sinon INVITE) ; non
// rattaché = encadré d'attente, le rattachement se décide côté BO
// Zoho.

export default async function VitrinePage() {
  const session = await auth();
  if (!session?.user) {
    redirect("/login");
  }
  const user = session.user;

  const potentiel = user.email
    ? await prisma.joueurPotentiel.findUnique({
        where: { email: user.email },
      })
    : null;
  const membre = potentiel
    ? await prisma.clubMembre.findFirst({
        where: {
          joueurId: potentiel.id,
          statut: { in: ["ACTIF", "INVITE"] },
        },
        // Tri par l'ordre de l'enum (INVITE puis ACTIF) : DESC met
        // bien l'adhésion ACTIVE devant l'invitation.
        orderBy: { statut: "desc" },
        include: { club: true },
      })
    : null;

  const subtitleBase = "Vitrine régionale";

  if (!membre) {
    return (
      <PlayerShell
        active="vitrine"
        userName={user.name ?? ""}
        subtitle={subtitleBase}
      >
        <div className="card">
          <h2 className="card-t">Vitrine régionale</h2>
          <div className="encadre">
            Votre compte n&apos;est pas encore rattaché à un club
            SylvaGreen. Le rattachement est décidé par SylvaGreen
            depuis le back-office du chantier clubs — dès qu&apos;il est
            fait, la vitrine de votre région s&apos;ouvre ici : carte du
            club, affaires en cours de souscription et prochaine
            session.
          </div>
          {/* C10 : activation directe par code (R-CLB-12/13). */}
          <ActiverClubForm />
        </div>
      </PlayerShell>
    );
  }

  const club = membre.club;
  const region = regionDe(club.codeDept);
  const deptsRegion = region
    ? DEPARTEMENTS.filter((d) => d.region === region)
    : [];
  const codesRegion = deptsRegion.map((d) => d.code);

  // C10.3 (retour Olivier 12/12) : la carte ne dessine PLUS toute la
  // région — une grande région (Nouvelle-Aquitaine) rapetissait tout
  // et les limitrophes restaient invisibles quand le club touche la
  // bordure. Elle montre le département du club ET ses limitrophes
  // (la zone « voisinage » R-CLB-1), zoomés par un viewBox calé sur
  // ce voisinage.
  const deptMine = departementParCode(club.codeDept);
  const deptsCarte: Departement[] = [];
  if (deptMine) {
    deptsCarte.push(deptMine);
    for (const code of voisinsDe(club.codeDept)) {
      const d = departementParCode(code);
      if (d) deptsCarte.push(d);
    }
  }
  // ViewBox du voisinage : la boîte des points de repère (posés au
  // centre des départements), élargie d'une marge pour englober les
  // tracés complets.
  const MARGE = 42;
  const xs = deptsCarte.map((d) => d.mx);
  const ys = deptsCarte.map((d) => d.my);
  const viewBoxCarte = deptsCarte.length
    ? `${Math.min(...xs) - MARGE} ${Math.min(...ys) - MARGE} ` +
      `${Math.max(...xs) - Math.min(...xs) + MARGE * 2} ` +
      `${Math.max(...ys) - Math.min(...ys) + MARGE * 2}`
    : CARTE_VIEWBOX;

  const clubsRegion = await prisma.club.findMany({
    where: { codeDept: { in: codesRegion }, statut: { not: "ARCHIVE" } },
    orderBy: { nom: "asc" },
  });
  // Le club du joueur toujours en tête de liste.
  const clubsTries = [
    ...clubsRegion.filter((c) => c.id === club.id),
    ...clubsRegion.filter((c) => c.id !== club.id),
  ];

  // Affaires en cours de souscription régionale : affectations des
  // clubs de la région, une ligne par affaire — une fédérée peut être
  // affectée à plusieurs clubs (R-CLB-9), le badge apparaît alors.
  const affectations = await prisma.clubAffaire.findMany({
    where: { clubId: { in: clubsRegion.map((c) => c.id) } },
    include: { affaire: true },
    orderBy: { affecteAt: "asc" },
  });
  const parAffaire = new Map<
    string,
    {
      nom: string;
      beneficiaire: string;
      federee: boolean;
      cibleCents: number | null;
    }
  >();
  for (const a of affectations) {
    const precedent = parAffaire.get(a.affaireId);
    parAffaire.set(a.affaireId, {
      nom: a.affaire.name,
      beneficiaire: a.affaire.beneficiary ?? "",
      federee: (precedent?.federee ?? false) || a.federee,
      cibleCents: a.affaire.targetAmountCents,
    });
  }

  // Taux de remplissage global de chaque affaire : la base unique des
  // souscriptions (R-CLB-9) est lue en miroir de la fedbox du back-
  // office — 0 € en mode simulation.
  const souscriptions = await prisma.souscription.groupBy({
    by: ["affaireId"],
    _sum: { montantCents: true },
    where: { affaireId: { in: [...parAffaire.keys()] } },
  });
  const souscritPar = new Map<string, number>(
    souscriptions.map(
      (s) => [s.affaireId, s._sum.montantCents ?? 0] as const
    )
  );

  const prochaineSession = await prisma.clubSession.findFirst({
    where: { clubId: club.id, isOpen: true },
    orderBy: { createdAt: "desc" },
  });

  const subtitle = region ? `${subtitleBase} · ${region}` : subtitleBase;

  return (
    <PlayerShell
      active="vitrine"
      userName={user.name ?? ""}
      subtitle={subtitle}
    >
      {/* C10.3 (retour Olivier 12/12) : « Mon club » réduit au TIERS
          de la page à gauche, la carte sur les DEUX TIERS à droite,
          TOUTE LA HAUTEUR — plus haute que large, le voisinage se
          lit enfin. */}
      <div className="vit-duo">
        <div className="card">
          <h2 className="card-t">Mon club</h2>
          <dl className="kv">
            <dt>Club</dt>
            <dd>{club.nom}</dd>
            <dt>Département</dt>
            <dd>
              {departementParCode(club.codeDept)?.nom ?? club.codeDept}
              {club.ville ? ` · ${club.ville}` : ""}
            </dd>
            <dt>Région</dt>
            <dd>{region ?? "—"}</dd>
            <dt>Ma place</dt>
            <dd>
              {membre.statut === "ACTIF" ? "membre actif" : "invité"}
              {membre.principal ? " · contact principal" : ""}
            </dd>
            <dt>Prochaine session</dt>
            <dd>
              {prochaineSession ? (
                <>
                  {prochaineSession.name} · code d&apos;invitation{" "}
                  <b>{prochaineSession.invitationCode}</b>
                </>
              ) : (
                <span className="muted">
                  aucune session ouverte pour le moment
                </span>
              )}
            </dd>
          </dl>
        </div>

        <div className="card">
          <h2 className="card-t">Le club et ses voisins</h2>
          <svg
            className="vit-map"
            viewBox={viewBoxCarte}
            role="img"
            aria-label={`Carte du ${deptMine?.nom ?? club.codeDept} et des départements limitrophes`}
          >
            {deptsCarte.map((d) => (
              <path
                key={d.code}
                d={d.path}
                className={d.code === club.codeDept ? "vit-dept mine" : "vit-dept"}
              />
            ))}
            {deptsCarte.map((d) => (
              <text
                key={`nom-${d.code}`}
                x={d.mx}
                y={d.my}
                className={
                  d.code === club.codeDept
                    ? "vit-dept-nom sur-mine"
                    : "vit-dept-nom"
                }
              >
                {d.nom}
              </text>
            ))}
          </svg>
          <p className="muted small" style={{ margin: "8px 0 0" }}>
            Département du club en vert, limitrophes en clair — la zone
            « voisinage » des affaires du club (R-CLB-1).
          </p>
        </div>
      </div>

      <div className="card">
        <h2 className="card-t">Les clubs de la région</h2>
        <table className="fin-table">
          <tbody>
            {clubsTries.map((c) => (
              <tr key={c.id}>
                <td>
                  {c.nom}
                  {c.id === club.id ? (
                    <span className="badge b-mine">le mien</span>
                  ) : null}
                </td>
                <td className="r muted">
                  {departementParCode(c.codeDept)?.nom ?? c.codeDept}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2 className="card-t">Affaires en cours de souscription</h2>
        {parAffaire.size === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            Aucune affaire affectée aux clubs de la région pour
            l&apos;instant.
          </p>
        ) : (
          <table className="fin-table">
            <tbody>
              {[...parAffaire.entries()].map(([affaireId, a]) => {
                const souscrit = souscritPar.get(affaireId) ?? 0;
                return (
                  <tr key={affaireId}>
                    <td>
                      {a.nom}
                      {a.federee ? (
                        <span className="badge b-fed">fédérée</span>
                      ) : null}
                      <br />
                      <span className="muted small">{a.beneficiaire}</span>
                    </td>
                    <td className="r">
                      souscrit {euros(souscrit)}
                      {a.cibleCents ? ` / cible ${euros(a.cibleCents)}` : ""}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="muted small" style={{ margin: "10px 0 0" }}>
          En mode simulation, les souscriptions restent à 0 € — la
          vitrine montre le dispositif ; les souscriptions réelles
          suivront la bascule actif (R-CLB-9).
        </p>
      </div>

      {membre.statut === "INVITE" ? (
        <div className="card">
          <h2 className="card-t">Confirmer mon invitation</h2>
          {/* C10 : l'invitation se confirme en activant le code du
              club (R-CLB-8/13) — la place devient alors définitive. */}
          <ActiverClubForm />
        </div>
      ) : null}
    </PlayerShell>
  );
}
