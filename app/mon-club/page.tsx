import Link from "next/link";
import { redirect } from "next/navigation";

import { requireAnimatorUser, resolveAnimSessionId } from "@/lib/animSession";
import { prisma } from "@/lib/db";
import { departementParCode, porteeEntre } from "@/lib/departements";
import { euros } from "@/lib/format";
import BoShell from "@/components/animation/BoShell";

import {
  bloquerMembreAction,
  integrerAffaireAction,
  retirerAffaireAction,
} from "./actions";
import MonClubActionForm from "./MonClubActionForm";

// Brique C10 (ANIM-1, spec clubs v3.1 §8-ter) : « Mon club », le
// back-office de l'ANIMATEUR de club, sans session de jeu. Filtrage
// 100 % serveur : les données du club viennent de
// Club.animateurId = fiche AnimateurPotentiel du compte connecté —
// aucune route d'administration, aucun accès Zoho, l'animateur ne
// voit QUE ses clubs. Le code d'activation du club est en LECTURE
// seule (sa génération/régénération reste à l'administrateur BO
// Zoho, R-CLB-12) ; le blocage d'un membre est motivé et tracé
// (R-CLB-14) ; le catalogue n'intègre que LOCALE/VOISINAGE
// (R-CLB-15) ; le retrait est réversible tant qu'aucune session
// n'a consommé l'affaire (R-CLB-4).

export default async function MonClubPage({
  searchParams,
}: {
  searchParams: Promise<{ club?: string }>;
}) {
  const animUser = await requireAnimatorUser();
  const email = animUser.email;

  const sp = await searchParams;

  const animateur = await prisma.animateurPotentiel.findUnique({
    where: { email },
  });

  if (!animateur || animateur.statut === "ECARTE") {
    return (
      <BoShell env="mon-club" subtitle="Mon club">
        <div className="card">
          <h2 className="card-t">Aucune fiche animateur</h2>
          <div className="encadre">
            Votre compte n&apos;est pas rattaché à une fiche
            d&apos;animateur SylvaGreen. L&apos;accès à l&apos;écran
            «&nbsp;Mon club&nbsp;» se fait par invitation — contactez
            SylvaGreen si votre fiche est manquante.
          </div>
        </div>
      </BoShell>
    );
  }

  const clubs = await prisma.club.findMany({
    where: { animateurId: animateur.id, statut: { not: "ARCHIVE" } },
    orderBy: { nom: "asc" },
  });

  if (clubs.length === 0) {
    return (
      <BoShell env="mon-club" subtitle="Mon club">
        <div className="card">
          <h2 className="card-t">Aucun club affecté</h2>
          <div className="encadre">
            Bonjour {animateur.nom} — aucun club ne vous est encore
            affecté. L&apos;affectation d&apos;un animateur à un club se
            décide côté SylvaGreen depuis le back-office (écran ADM-1) ;
            dès qu&apos;elle est faite, vos affaires, vos membres et vos
            sessions s&apos;ouvrent ici.
          </div>
        </div>
      </BoShell>
    );
  }

  // Multi-clubs : un animateur peut porter plusieurs clubs (C7) —
  // onglets de sélection, le club demandé sinon le premier.
  const club = clubs.find((c) => c.id === sp.club) ?? clubs[0];

  // --- Affaires affectées (R-CLB-4) ---
  const affectations = await prisma.clubAffaire.findMany({
    where: { clubId: club.id },
    include: { affaire: true },
    orderBy: { affecteAt: "desc" },
  });
  const affecteesIds = new Set(affectations.map((a) => a.affaireId));

  // Sessions du club → affaires déjà consommées par une partie
  // (Deal copié) : retrait définitivement impossible (R-CLB-4).
  const consommees = await prisma.deal.findMany({
    where: { session: { clubId: club.id }, readyDealId: { not: null } },
    select: { readyDealId: true },
  });
  const consommeesIds = new Set(
    consommees.map((d) => d.readyDealId).filter(Boolean) as string[],
  );

  // --- Catalogue éligible (R-CLB-15) : stock READY, localisé, de
  // portée LOCALE ou VOISINAGE depuis le club, pas encore affectée.
  const stock = await prisma.readyDeal.findMany({
    where: { status: "READY", departement: { not: null } },
    orderBy: { pushedAt: "desc" },
  });
  const eligibles = stock.filter((d) => {
    const departement = d.departement;
    if (!departement || affecteesIds.has(d.id)) return false;
    return porteeEntre(club.codeDept, departement) !== "NATIONALE";
  });

  // --- Membres (R-CLB-14) ---
  const membres = await prisma.clubMembre.findMany({
    where: { clubId: club.id },
    include: { joueur: true },
    orderBy: { rattacheAt: "asc" },
  });

  // --- Sessions de jeu du club (codes en lecture) ---
  const sessions = await prisma.clubSession.findMany({
    where: { clubId: club.id },
    orderBy: { createdAt: "desc" },
    take: 10,
  });

  // C12 (Olivier 15/12) : la session EN COURS d'animation figure
  // toujours en tête de la liste — y compris une session de
  // démonstration sans club rattaché, ouverte par son code
  // d'invitation depuis l'écran Animation. « Mes sessions de jeu »
  // ne doit jamais contredire l'écran d'animation.
  const sessionIdEnCours = await resolveAnimSessionId(email);
  if (sessionIdEnCours && !sessions.some((s) => s.id === sessionIdEnCours)) {
    const enCours = await prisma.clubSession.findUnique({
      where: { id: sessionIdEnCours },
    });
    if (enCours) sessions.unshift(enCours);
  }

  const deptNom = departementParCode(club.codeDept)?.nom ?? club.codeDept;

  return (
    <BoShell env="mon-club" subtitle={`Mon club · ${club.nom}`}>
      {clubs.length > 1 ? (
        <div className="mc-onglets">
          {clubs.map((c) => (
            <Link
              key={c.id}
              href={`/mon-club?club=${c.id}`}
              className={"btn" + (c.id === club.id ? " btn-primary" : "")}
            >
              {c.nom}
            </Link>
          ))}
        </div>
      ) : null}

      <div className="mc-grid">
        <div className="mc-col">
        <div className="card">
          <h2 className="card-t">Mon club</h2>
          <dl className="kv">
            <dt>Club</dt>
            <dd>{club.nom}</dd>
            <dt>Territoire</dt>
            <dd>
              {deptNom}
              {club.ville ? ` · ${club.ville}` : ""}
            </dd>
            <dt>Statut</dt>
            <dd>
              {club.statut === "ANIME"
                ? "animé"
                : club.statut === "ARCHIVE"
                  ? "archivé"
                  : "prospect"}
            </dd>
            {club.horizonAnnee ? (
              <>
                <dt>Horizon</dt>
                <dd>création visée {club.horizonAnnee}</dd>
              </>
            ) : null}
            <dt>Code d&apos;activation</dt>
            <dd>
              {club.activationCode ? (
                <>
                  <b>{club.activationCode}</b>{" "}
                  <span className="muted small">
                    — à communiquer aux joueurs du département (en
                    lecture seule ici, sa régénération se fait par
                    SylvaGreen).
                  </span>
                </>
              ) : (
                <span className="muted">
                  pas encore généré — demandez-le à SylvaGreen.
                </span>
              )}
            </dd>
          </dl>
        </div>

        <div className="card">
          <h2 className="card-t">Mes sessions de jeu</h2>
          {sessions.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Aucune session pour le moment — les sessions se créent
              depuis l&apos;écran d&apos;animation.
            </p>
          ) : (
            <table className="fin-table">
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id}>
                    <td>
                      {s.name}
                      <br />
                      <span className="muted small">
                        code d&apos;invitation <b>{s.invitationCode}</b>
                      </span>
                    </td>
                    <td className="r">
                      {s.isOpen ? (
                        <span className="badge b-mine">ouverte</span>
                      ) : (
                        <span className="muted small">clos</span>
                      )}
                      {s.id === sessionIdEnCours ? (
                        <>
                          <br />
                          <span className="muted small">
                            en cours d&apos;animation
                          </span>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        </div>

        <div className="mc-col">
        <div className="card">
          <h2 className="card-t">
            Affaires affectées ({affectations.length})
          </h2>
          {affectations.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Aucune affaire affectée — intégrez-en depuis le catalogue
              éligible ci-dessous.
            </p>
          ) : (
            affectations.map((a) => (
              <div className="mc-ligne" key={a.id}>
                <div>
                  <b>{a.affaire.name}</b>
                  <br />
                  <span className="muted small">
                    {a.affaire.beneficiary ?? "bénéficiaire à préciser"}
                    {a.affaire.departement
                      ? ` · ${a.affaire.departement}`
                      : ""}
                    {a.affaire.targetAmountCents
                      ? ` · cible ${euros(a.affaire.targetAmountCents)}`
                      : ""}
                  </span>
                </div>
                {consommeesIds.has(a.affaireId) ? (
                  <span className="muted small">
                    consommée par une session — retrait impossible
                  </span>
                ) : (
                  <MonClubActionForm
                    action={retirerAffaireAction}
                    hidden={{ clubId: club.id, affaireId: a.affaireId }}
                    label="Retirer"
                    confirmation="Retirer cette affaire du club ? Le retrait reste réversible tant qu'aucune session ne l'a consommée."
                  />
                )}
              </div>
            ))
          )}
        </div>

        <div className="card">
          <h2 className="card-t">
            Catalogue éligible ({eligibles.length})
          </h2>
          <p className="muted small" style={{ margin: "0 0 8px" }}>
            Affaires prêtes du stock, locales ou de voisinage (R-CLB-15) —
            les affaires nationales restent du ressort de SylvaGreen.
          </p>
          {eligibles.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Aucune affaire éligible pour le moment.
            </p>
          ) : (
            eligibles.map((d) => (
              <div className="mc-ligne" key={d.id}>
                <div>
                  <b>{d.name}</b>
                  <br />
                  <span className="muted small">
                    {d.beneficiary ?? "bénéficiaire à préciser"}
                    {d.departement
                      ? ` · ${departementParCode(d.departement)?.nom ?? d.departement}`
                      : ""}
                    {d.targetAmountCents
                      ? ` · cible ${euros(d.targetAmountCents)}`
                      : ""}
                  </span>
                </div>
                <MonClubActionForm
                  action={integrerAffaireAction}
                  hidden={{ clubId: club.id, affaireId: d.id }}
                  label="Intégrer"
                  boutonClasse="btn btn-primary"
                />
              </div>
            ))
          )}
        </div>
        </div>

        <div className="card mc-card-membres">
          <h2 className="card-t">
            Membres du club ({membres.length})
          </h2>
          {membres.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Aucun membre — les joueurs se rattachent par le code
              d&apos;activation ou sur invitation de SylvaGreen.
            </p>
          ) : (
            membres.map((m) => (
              <div className="mc-ligne" key={m.id}>
                <div>
                  <b>{m.joueur.nom}</b>{" "}
                  {m.principal ? (
                    <span className="badge b-mine">principal</span>
                  ) : null}
                  <br />
                  <span className="muted small">
                    {m.joueur.email}
                    {m.joueur.codeDept ? ` · ${m.joueur.codeDept}` : ""}
                    {m.statut === "BLOQUE" && m.bloqueMotif
                      ? ` · bloqué : ${m.bloqueMotif}`
                      : ""}
                  </span>
                </div>
                {m.statut === "ACTIF" || m.statut === "INVITE" ? (
                  <MonClubActionForm
                    action={bloquerMembreAction}
                    hidden={{ clubId: club.id, membreId: m.id }}
                    label="Bloquer"
                    motifRequis
                    confirmation="Bloquer ce membre ? Le motif saisi sera tracé ; seul SylvaGreen pourra le réactiver (R-CLB-14)."
                  />
                ) : (
                  <span className="muted small">
                    {m.statut === "BLOQUE"
                      ? "bloqué — réactivation par SylvaGreen"
                      : m.statut === "SORTI"
                        ? "sorti du club"
                        : "—"}
                  </span>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </BoShell>
  );
}
