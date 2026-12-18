import Link from "next/link";
import { redirect } from "next/navigation";

import { requireAnimationSession } from "@/lib/animSession";
import { prisma } from "@/lib/db";
import {
  buildClubSignals,
  type SignalMembership,
} from "@/lib/animation";
import { positionFlows, positionGainsCents } from "@/lib/engine/flows";
import { euros } from "@/lib/format";
import {
  HORIZON_MONTHS,
  INITIAL_CASH_CENTS,
  toEngineDeal,
  toEngineEntry,
  toEngineEvent,
} from "@/lib/simulation";

import BoShell from "@/components/animation/BoShell";
import BoTabs from "@/components/animation/BoTabs";
import AutoRefresh from "@/components/animation/AutoRefresh";
import PlayerSheetButton from "@/components/animation/PlayerSheetButton";

import { invitePlayerAction, removeInviteAction } from "./actions";

// Vue « Joueurs » du backoffice animateur (maquette BO-11, spec
// §4.3), disposition fidèle à la maquette : un joueur par ligne —
// trésorerie, gains encaissés vs potentiels (mêmes métriques
// NETTES du capital engagé que le portefeuille joueur, règle S7f),
// positions, alertes en pastilles (enveloppe presque épuisée ou
// très peu engagée, absence de position, panier non confirmé,
// absent, zéro coup de cœur) et boutons Portefeuille / Relancer.
// Le champ de recherche du bandeau filtre la liste (GET ?q=).
// Les relances individuelles par email arriveront avec la brique
// T1.

const SEUIL_ENVELOPPE_BASSE = 0.15;
const SEUIL_ENVELOPPE_DORMANTE = 0.6;

interface Alerte {
  label: string;
  // Niveau maquette : « mid » = pastille orange, texte orange ;
  // « hot » = pastille orange, texte rouge ; « soft » = pastille
  // grise, texte discret.
  cls: "al-mid" | "al-hot" | "al-soft";
}

export default async function JoueursPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[]; erreur?: string }>;
}) {
  const { animUser, sessionId } = await requireAnimationSession();
  if (!sessionId) {
    redirect("/animation");
  }
  const params = await searchParams;
  const queryRaw = params.q;
  const query = (Array.isArray(queryRaw) ? queryRaw[0] : queryRaw ?? "").trim().toLowerCase();
  // Bandeau des refus de la liste d'invités (email invalide).
  const erreurInvite =
    typeof params.erreur === "string" && params.erreur !== ""
      ? params.erreur
      : null;

  const clubSession = await prisma.clubSession.findUnique({
    where: { id: sessionId },
    include: {
      sessionSteps: true,
      memberships: {
        include: {
          user: {
            include: { memberships: { select: { id: true } } },
          },
          playerSteps: true,
        },
      },
      deals: { include: { scheduleEntries: true, events: true, positions: true } },
    },
  });
  if (!clubSession) {
    redirect("/login");
  }

  // Brique « invités de session » (retour recette 18/12) : emails
  // autorisés à rejoindre la session, déclarés par l'animateur. Un
  // email absent de la liste ne peut ni s'inscrire ni entrer.
  const invites = await prisma.playerInvite.findMany({
    where: { sessionId },
    orderBy: { invitedAt: "asc" },
  });
  // Statut « inscrit ✓ » : un membre de la session dont l'email
  // correspond (insensible à la casse) à une invitation.
  const emailsMembres = new Set(
    clubSession.memberships.map((membership) =>
      membership.user.email.trim().toLowerCase()
    )
  );

  const duration = clubSession.stepDurationMonths;
  const currentStepNumber =
    clubSession.sessionSteps
      .filter((step) => step.status === "OPEN")
      .sort((a, b) => a.step - b.step)[0]?.step ?? null;
  const nowMonth =
    currentStepNumber === null ? HORIZON_MONTHS : currentStepNumber * duration;

  // Gains par joueur, recalculés depuis les flux moteur (journal
  // rejoué depuis l'origine à chaque validation : les flux passés =
  // le journal). Une seule passe sur les positions de la session.
  // « Gains encaissés » (RÈGLE DÉFINITIVE v6, Olivier 03/12) :
  // recettes échues en entier, closing net de la souscription,
  // netting des positions jamais closes à la fin de partie
  // (positionGainsCents, jamais négatif).
  const encaissePar = new Map<string, number>();
  const potentielPar = new Map<string, number>();
  // Positions par joueur pour l'affichage (nom, coup de cœur, jalon).
  const positionsPar = new Map<
    string,
    Array<{ dealId: string; dealName: string; isCoupDeCoeur: boolean; takenAtStep: number }>
  >();

  for (const deal of clubSession.deals) {
    const engineDeal = toEngineDeal(deal);
    const entries = deal.scheduleEntries.map(toEngineEntry);
    const revealed = deal.events
      .filter((event) => event.isRevealed)
      .map(toEngineEvent);

    for (const position of deal.positions) {
      const mid = position.membershipId;
      const list = positionsPar.get(mid) ?? [];
      list.push({
        dealId: deal.id,
        dealName: deal.name,
        isCoupDeCoeur: deal.isCoupDeCoeur,
        takenAtStep: position.takenAtStep,
      });
      positionsPar.set(mid, list);

      const flows = positionFlows(
        engineDeal,
        entries,
        revealed,
        duration,
        position.takenAtStep,
        // Règle S10a : quote-part réelle du joueur.
        position.investedCents
      );
      let futureSigned = 0;
      let nonDebite = 0;
      let vivante = false;
      for (const flow of flows) {
        if (flow.month >= nowMonth) {
          vivante = true;
          futureSigned += flow.direction * flow.amountCents;
          if (flow.direction < 0) {
            nonDebite += flow.amountCents;
          }
        }
      }
      // Règle v6 (03/12) : recettes échues en entier, closing net
      // de la souscription, jamais négatif.
      encaissePar.set(
        mid,
        (encaissePar.get(mid) ?? 0) +
          positionGainsCents(
            flows,
            position.investedCents,
            nowMonth,
            nowMonth >= HORIZON_MONTHS
          )
      );
      // Gains potentiels NETS du capital engagé (règle S7f) sur les
      // positions actives vivantes uniquement.
      if (position.status === "ACTIVE" && vivante) {
        const engage = position.investedCents - nonDebite;
        potentielPar.set(mid, (potentielPar.get(mid) ?? 0) + futureSigned - engage);
      }
    }
  }

  // Signaux de saisie au jalon courant : alimentent les alertes
  // (absent, panier non confirmé) et le bandeau de comptage.
  const signalsInput: SignalMembership[] = clubSession.memberships.map(
    (membership) => ({
      id: membership.id,
      user: {
        firstName: membership.user.firstName,
        lastName: membership.user.lastName,
      },
      playerSteps: membership.playerSteps.map((step) => ({
        step: step.step,
        status: step.status,
        confirmedAt: step.confirmedAt,
      })),
      positions: (positionsPar.get(membership.id) ?? []).map((position) => ({
        takenAtStep: position.takenAtStep,
        deal: { name: position.dealName },
      })),
    })
  );
  const { signals } = buildClubSignals(signalsInput, currentStepNumber);
  const signalParId = new Map(signals.map((signal) => [signal.membershipId, signal]));

  // Coup de cœur encore souscriptible : alerte pour les joueurs qui
  // n'y ont pas pris de position (maquette : « zéro coup de cœur »).
  const coupDeCoeur = clubSession.deals.find(
    (deal) => deal.isCoupDeCoeur && deal.status === "OPEN"
  );

  const rows = clubSession.memberships
    .map((membership) => {
      const signal = signalParId.get(membership.id);
      const positions = positionsPar.get(membership.id) ?? [];
      const encaisse = encaissePar.get(membership.id) ?? 0;
      const potentiel = potentielPar.get(membership.id) ?? 0;

      // Alertes calculées (maquette BO-11) : aucune alerte = « — ».
      const alertes: Alerte[] = [];
      if (signal?.signalClass === "sig-absent") {
        alertes.push({ label: "absent", cls: "al-hot" });
      }
      if (signal?.signalClass === "sig-edit" && signal.statusLabel === "en saisie") {
        alertes.push({ label: "panier non confirmé", cls: "al-mid" });
      }
      if (membership.cashCents < INITIAL_CASH_CENTS * SEUIL_ENVELOPPE_BASSE) {
        alertes.push({ label: "enveloppe presque épuisée", cls: "al-hot" });
      } else if (
        membership.cashCents > INITIAL_CASH_CENTS * SEUIL_ENVELOPPE_DORMANTE
      ) {
        alertes.push({ label: "enveloppe très peu engagée", cls: "al-mid" });
      }
      if (positions.length === 0) {
        alertes.push({ label: "aucune position depuis le début", cls: "al-hot" });
      } else if (
        currentStepNumber !== null &&
        !positions.some((p) => p.takenAtStep === currentStepNumber)
      ) {
        alertes.push({ label: "aucune position à l'étape courante", cls: "al-soft" });
      }
      if (
        coupDeCoeur &&
        !positions.some((p) => p.dealId === coupDeCoeur.id)
      ) {
        alertes.push({ label: "zéro coup de cœur", cls: "al-mid" });
      }

      const positionsLabel =
        positions.length === 0
          ? "aucune"
          : positions.length > 2
            ? `${positions
                .slice(0, 2)
                .map((p) => (p.isCoupDeCoeur ? `${p.dealName} ★` : p.dealName))
                .join(" · ")} +${positions.length - 2}`
            : positions
                .map((p) => (p.isCoupDeCoeur ? `${p.dealName} ★` : p.dealName))
                .join(" · ");

      return {
        membershipId: membership.id,
        fullName: `${membership.user.lastName} ${membership.user.firstName}`,
        cashCents: membership.cashCents,
        encaisse,
        potentiel,
        positionsLabel,
        statutLabel: signal?.statusLabel ?? "—",
        alertes,
        // Fiche joueur en pop-up (S10e) : identité complète du joueur
        // en mode simulation — email, téléphone, entrée, consentement.
        email: membership.user.email,
        phone: membership.user.phone ?? "",
        createdAt: membership.joinedAt.toISOString(),
        consentAt:
          membership.user.consentAt instanceof Date
            ? membership.user.consentAt.toISOString()
            : membership.user.consentAt,
        sessionsJouees: membership.user.memberships.length,
      };
    })
    .sort((a, b) => a.fullName.localeCompare(b.fullName));

  const rowsFiltres = query
    ? rows.filter(
        (row) =>
          row.fullName.toLowerCase().includes(query) ||
          row.positionsLabel.toLowerCase().includes(query)
      )
    : rows;

  const nbConfirmes = signals.filter(
    (signal) => signal.signalClass === "sig-ok"
  ).length;

  return (
    <main className="anim-page bo-host">
      {/* Passe S10e : le tableau vit pendant la séance — les
          confirmations des joueurs arrivent sans F5. */}
      <AutoRefresh intervalMs={10000} />
      <BoShell
        subtitle={`Vue Joueurs — ${rows.length} joueurs · ${
          currentStepNumber === null
            ? "partie terminée"
            : `étape ${currentStepNumber + 1}/5`
        }`}
      >
        <BoTabs active="joueurs" />

        {erreurInvite !== null ? (
          <p
            style={{
              margin: "0 0 16px",
              padding: "10px 14px",
              borderRadius: 10,
              border: "1px solid #d9534f",
              background: "#fdecea",
              color: "#8a1f1f",
              fontSize: 13.5,
              fontWeight: 600,
            }}
          >
            Email invalide : vérifiez l&apos;adresse saisie (ex.
            prenom.nom@email.fr).
          </p>
        ) : null}

        {/* G5g (10/12) : recherche descendue entre les onglets et le
            tableau (retour Olivier : mal située en haut à droite dans
            le bandeau, hors de la section joueurs). */}
        <form
          action="/animation/joueurs"
          method="get"
          className="bo-search bo-search-row"
        >
          <input
            name="q"
            type="search"
            placeholder="Rechercher un joueur…"
            defaultValue={query}
          />
        </form>

        <table className="fin-table bo-table">
          <thead>
            <tr>
              <th>Joueur</th>
              <th className="r">Trésorerie</th>
              <th className="r">Gains encaissés</th>
              <th className="r">Gains potentiels</th>
              <th>Positions</th>
              <th>Alertes</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rowsFiltres.length === 0 ? (
              <tr>
                <td colSpan={7} className="muted">
                  {rows.length === 0
                    ? "Aucun joueur inscrit pour l'instant : les inscriptions arrivent avec le code d'invitation de la session."
                    : "Aucun joueur ne correspond à cette recherche."}
                </td>
              </tr>
            ) : (
              rowsFiltres.map((row) => (
                <tr key={row.membershipId}>
                  <td>
                    <Link href={`/animation/joueurs/${row.membershipId}`}>
                      {row.fullName}
                    </Link>
                  </td>
                  <td className="r">{euros(row.cashCents)}</td>
                  <td className="r">
                    <span className={row.encaisse > 0 ? "up" : "neutral"}>
                      {euros(row.encaisse)}
                    </span>
                  </td>
                  <td className="r">
                    <span
                      className={
                        row.potentiel > 0
                          ? "up"
                          : row.potentiel < 0
                            ? "down"
                            : "neutral"
                      }
                    >
                      {euros(row.potentiel)}
                    </span>
                  </td>
                  <td>{row.positionsLabel}</td>
                  <td>
                    {row.alertes.length === 0 ? (
                      <span className="neutral">—</span>
                    ) : (
                      row.alertes.map((alerte) => (
                        <span
                          key={alerte.label}
                          className={`alerte ${alerte.cls}`}
                        >
                          <span
                            className={`dot ${
                              alerte.cls === "al-soft" ? "r" : "o"
                            }`}
                          ></span>
                          {alerte.label}
                        </span>
                      ))
                    )}
                  </td>
                  <td>
                    <Link
                      href={`/animation/joueurs/${row.membershipId}`}
                      className="bo-btn ghost small"
                    >
                      Portefeuille
                    </Link>
                    <PlayerSheetButton
                      sheet={{
                        fullName: row.fullName,
                        email: row.email,
                        phone: row.phone,
                        createdAt: row.createdAt,
                        consentAt: row.consentAt,
                        statutLabel: row.statutLabel,
                        cashCents: row.cashCents,
                        positionsLabel: row.positionsLabel,
                        sessionsJouees: row.sessionsJouees,
                        alertes: row.alertes.map((a) => a.label),
                      }}
                    />
                  </td>
                </tr>
              ))
            )}
            {rows.length > 0 ? (
              <tr>
                <td colSpan={7} className="muted small">
                  {nbConfirmes} confirmé{nbConfirmes > 1 ? "s" : ""} ·{" "}
                  {rows.length - nbConfirmes} en saisie / réédite / absent ·
                  gains potentiels nets du capital engagé, même définition que
                  le portefeuille joueur.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        <p className="muted small" style={{ margin: "12px 0 0" }}>
          Le nom d&apos;un joueur ou son bouton Portefeuille ouvrent la
          consultation de son portefeuille.
        </p>

        {/* Brique « invités de session » (retour recette Olivier
            18/12) : l'email de référence du joueur est celui déclaré
            ICI par l'animateur. Liste vide = inscription libre ;
            liste non vide = seuls ces emails peuvent rejoindre la
            session, tout autre email est refusé dès l'écran de
            connexion. */}
        <div style={{ marginTop: 30 }}>
          <h3>
            Joueurs autorisés — liste d&apos;invitation de la session
          </h3>
          <form
            action={invitePlayerAction}
            className="bo-search bo-search-row"
            style={{ flexWrap: "wrap", gap: 8, alignItems: "center" }}
          >
            <input
              name="email"
              type="email"
              placeholder="email@exemple.fr"
              required
              style={{ flex: "1 1 240px" }}
            />
            <input
              name="firstName"
              type="text"
              placeholder="Prénom (facultatif)"
              style={{ flex: "0 1 150px" }}
            />
            <input
              name="lastName"
              type="text"
              placeholder="Nom (facultatif)"
              style={{ flex: "0 1 150px" }}
            />
            <button type="submit" className="bo-btn small">
              Autoriser cet email
            </button>
          </form>
          {invites.length === 0 ? (
            <p className="muted small" style={{ margin: "10px 0 0" }}>
              Liste vide : l&apos;inscription reste libre (tout email
              inconnu peut créer un compte). Ajoutez les emails
              autorisés pour verrouiller l&apos;entrée de la session : un
              email absent de la liste sera refusé au login.
            </p>
          ) : (
            <table className="fin-table bo-table" style={{ marginTop: 12 }}>
              <thead>
                <tr>
                  <th>Email autorisé</th>
                  <th>Joueur</th>
                  <th>Statut</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {invites.map((invite) => {
                  const inscrit = emailsMembres.has(
                    invite.email.trim().toLowerCase()
                  );
                  return (
                    <tr key={invite.id}>
                      <td>{invite.email}</td>
                      <td>
                        {invite.firstName !== null || invite.lastName !== null
                          ? `${invite.firstName ?? ""} ${invite.lastName ?? ""}`.trim()
                          : null}
                      </td>
                      <td>
                        {inscrit ? (
                          <span className="st-open">inscrit ✓</span>
                        ) : (
                          <span className="muted">
                            invité, pas encore connecté
                          </span>
                        )}
                      </td>
                      <td className="r">
                        <form action={removeInviteAction.bind(null, invite.id)}>
                          <button type="submit" className="bo-btn danger small">
                            Retirer
                          </button>
                        </form>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </BoShell>
    </main>
  );
}
