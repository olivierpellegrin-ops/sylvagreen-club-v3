import PendingButton from "@/components/PendingButton";
import { redirect } from "next/navigation";

import { requireAnimationSession } from "@/lib/animSession";
import { prisma } from "@/lib/db";
import { buildClubSignals } from "@/lib/animation";

import Chrono from "@/components/player/Chrono";
import BoShell from "@/components/animation/BoShell";
import BoTabs from "@/components/animation/BoTabs";
import SessionBar from "@/components/animation/SessionBar";
import AutoRefresh from "@/components/animation/AutoRefresh";

import {
  forceEndOfStepAction,
  resetSimulationAction,
  revealEventAction,
  startChronoAction,
  stopChronoAction,
  validateCurrentStepAction,
} from "./actions";

// Vue « Session » du backoffice animateur (maquette BO-8, spec §4.3).
// La barrière d'étape reste à deux niveaux : (1) attente des
// confirmations du club, (2) validation par l'animateur seul, qui
// fige les éditions et lance le calcul global. Disposition fidèle à
// la maquette : bandeau d'étape sombre (date simulée, pas de temps,
// horloge de pause, confirmations, boutons de barrière), encadré
// pédagogique, matrice des confirmations avec pastilles et lignes
// surlignées, barre de signaux verticale, écran projetable et
// déroulé de séance.

const STEP_LABELS = ["T0", "T1", "T2", "T3", "T4"];
const MODULES = [
  "Module 1 · accueil",
  "Module 2 · lecture d'affaire",
  "Module 3 · risque & incidents",
];

// Pastille de statut de saisie (maquette : .dot g/o/r).
const DOT_OF: Record<string, string> = {
  "sig-ok": "g",
  "sig-edit": "o",
  "sig-off": "r",
  "sig-absent": "r",
};

// Barre verticale de signaux (maquette : .vbar .vb i.v-*).
const VBAR_OF: Record<string, string> = {
  "sig-ok": "v-ok",
  "sig-edit": "v-edit",
  "sig-off": "v-saisie",
  "sig-absent": "v-abs",
};

// Messages d'erreur du choix de session (brique C11) : les actions
// choisirSessionAnimationAction et ouvrirSessionParCodeAction
// redirgent ici avec ?erreur=<code> au lieu de lever une erreur
// serveur (crash de la page en dev).
const ERREURS_SESSION: Record<string, string> = {
  "code-invalide":
    "Code d'invitation invalide : le code d'une session comporte 6 chiffres (celui affiché sur l'onglet Mon club). Ce n'est pas le code d'activation du club.",
  "session-introuvable":
    "Aucune session ouverte ne correspond à ce code d'invitation.",
  "session-non-rattachee":
    "Cette session n'appartient pas à l'un de vos clubs.",
  animateur: "Action réservée à l'animateur connecté.",
};

function SessionErreur({ code }: { code: string }) {
  const message = ERREURS_SESSION[code] ?? "Impossible d'ouvrir cette session.";
  return (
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
      {message}
    </p>
  );
}

export default async function AnimationPage({
  searchParams,
}: {
  searchParams: Promise<{ erreur?: string | string[] }>;
}) {
  const params = await searchParams;
  const erreurCode = typeof params.erreur === "string" ? params.erreur : null;
  const { animUser, sessionId } = await requireAnimationSession();

  // Sessions des clubs de l'animateur (brique C11) : elles alimentent
  // la barre de choix de session ; l'entrée animateur n'ouvre aucune
  // session de jeu par défaut.
  const animateur = await prisma.animateurPotentiel.findUnique({
    where: { email: animUser.email },
    select: { id: true },
  });
  const clubs = animateur
    ? await prisma.club.findMany({
        where: { animateurId: animateur.id },
        select: { id: true },
      })
    : [];
  const animSessions =
    clubs.length > 0
      ? await prisma.clubSession.findMany({
          where: { clubId: { in: clubs.map((club) => club.id) } },
          orderBy: { createdAt: "desc" },
          select: { id: true, name: true, invitationCode: true, isOpen: true },
        })
      : [];

  // C12 (Olivier 15/12) : la session en cours d'animation figure
  // toujours dans la barre de choix, chip active — y compris une
  // session de démonstration sans club rattaché, ouverte par son
  // code d'invitation.
  if (sessionId && !animSessions.some((s) => s.id === sessionId)) {
    const enCours = await prisma.clubSession.findUnique({
      where: { id: sessionId },
      select: { id: true, name: true, invitationCode: true, isOpen: true },
    });
    if (enCours) animSessions.unshift(enCours);
  }

  if (!sessionId) {
    return (
      <BoShell subtitle="Animation" env="animation">
        <div className="panel">
          <h2>Aucune session à animer</h2>
          <p>
            Choisissez une session de l&apos;un de vos clubs ci-dessous, ou
            saisissez le code d&apos;invitation d&apos;une session de
            démonstration. Le choix reste mémorisé pour vos prochaines visites.
          </p>
        </div>
        {erreurCode ? <SessionErreur code={erreurCode} /> : null}
        <SessionBar sessions={animSessions} sessionId={null} />
      </BoShell>
    );
  }

  const clubSession = await prisma.clubSession.findUnique({
    where: { id: sessionId },
    include: {
      sessionSteps: true,
      memberships: {
        include: {
          user: true,
          playerSteps: true,
          positions: { include: { deal: true } },
        },
      },
      deals: { include: { events: true, positions: true } },
    },
  });
  if (!clubSession) {
    // Session résolue mais introuvable en base (supprimée entre les
    // deux lectures) : retour au choix de session, jamais au login.
    redirect("/animation");
  }

  const duration = clubSession.stepDurationMonths;
  const openSteps = clubSession.sessionSteps
    .filter((step) => step.status === "OPEN")
    .sort((a, b) => a.step - b.step);
  const currentStep = openSteps[0] ?? null;
  const lastStep = Math.max(...clubSession.sessionSteps.map((s) => s.step));
  const partieTerminee = currentStep === null;

  // Signaux du club au jalon courant (matrice + barre projetable).
  const { signals, confirmedCount, pendingCount } = buildClubSignals(
    clubSession.memberships,
    currentStep?.step ?? null
  );

  // Dates simulées de la fenêtre du jalon courant : l'horloge de la
  // session part de sa création (même règle que le front-office).
  const sessionStart = clubSession.createdAt;
  const simDate = (month: number): string =>
    new Intl.DateTimeFormat("fr-FR", {
      month: "short",
      year: "numeric",
    }).format(
      new Date(sessionStart.getFullYear(), sessionStart.getMonth() + month, 1)
    );

  const deadline = clubSession.stepEndsAt;
  const chronoActive = deadline !== null && deadline.getTime() > Date.now();

  const pendingEvents = clubSession.deals.flatMap((deal) =>
    deal.events
      .filter((event) => !event.isRevealed)
      .map((event) => ({ dealName: deal.name, event }))
  );

  const animatorName = animUser.name ?? "";

  // Déroulé de séance (maquette BO-1 : modules et pauses, l'étape
  // courante en orange avec les confirmations en direct).
  const statusOfStep = (step: number): string =>
    clubSession.sessionSteps.find((row) => row.step === step)?.status ??
    "TODO";
  const deroule: Array<{ label: string; etat: string; detail?: string }> = [];
  for (let index = 0; index <= lastStep; index++) {
    const pauseFaite = statusOfStep(index) === "CLOSED";
    const pauseEnCours = statusOfStep(index) === "OPEN";
    if (index < MODULES.length) {
      deroule.push({
        label: MODULES[index],
        etat:
          partieTerminee ||
          pauseFaite ||
          (pauseEnCours && currentStep !== null && index <= currentStep.step)
            ? "fait"
            : "todo",
      });
    }
    deroule.push({
      label: `Pause ${index + 1} · étape ${index + 1}`,
      etat: partieTerminee
        ? "fait"
        : pauseFaite
          ? "fait"
          : pauseEnCours
            ? "encours"
            : "todo",
      detail: pauseEnCours ? `${confirmedCount}/${signals.length}` : undefined,
    });
  }

  return (
    <main className="anim-page bo-host">
      {/* Passe S10e : la barre de signaux et la matrice des
          confirmations vivent pendant la pause — les joueurs qui
          confirment depuis leur appareil apparaissent sans F5. */}
      <AutoRefresh intervalMs={10000} />
      <BoShell
        subtitle={`Backoffice animateur — ${clubSession.name}`}
        actions={
          <span className="bo-live">
            Anim. : {animatorName} · <b>● en direct</b>
          </span>
        }
      >
        <BoTabs active="session" />

        {erreurCode ? <SessionErreur code={erreurCode} /> : null}
        <SessionBar sessions={animSessions} sessionId={sessionId} />

        <div className="bo-step">
          {partieTerminee ? (
            <span>
              Partie <b>terminée</b> — résolution calculée
            </span>
          ) : currentStep ? (
            <span>
              Étape <b>{currentStep.step + 1}/5</b> — pause de position
            </span>
          ) : null}
          <span>
            Date simulée :{" "}
            <b>
              {currentStep
                ? currentStep.step >= lastStep
                  ? `${simDate(currentStep.step * duration)} → 10 ans`
                  : `${simDate(currentStep.step * duration)} → ${simDate(
                      (currentStep.step + 1) * duration
                    )}`
                : "—"}
            </b>
          </span>
          <span>
            Pas de temps : <b>{duration} mois</b>
          </span>
          <span className="bo-step-chrono">
            Horloge de pause :{" "}
            {chronoActive && deadline ? (
              <span className="bo-chrono">
                <Chrono deadline={deadline.toISOString()} />
              </span>
            ) : (
              <b>—</b>
            )}
          </span>
          <span>
            Confirmations :{" "}
            <b className="bo-step-count">
              {confirmedCount}/{signals.length}
            </b>
          </span>
          <span className="bo-step-actions">
            {currentStep ? (
              <>
                <form action={validateCurrentStepAction}>
                  <PendingButton
                    type="submit"
                    className="bo-btn small"
                    disabled={confirmedCount < signals.length}
                    title={
                      confirmedCount < signals.length
                        ? `Active à ${signals.length}/${signals.length} : les joueurs éditent et confirment, l'animateur garde la main.`
                        : "Fige les éditions et lance le calcul global de l'étape."
                    }
                  >
                    Valider les choix → calcul ({signals.length}/
                    {signals.length} requis)
                  </PendingButton>
                </form>
                <form action={forceEndOfStepAction}>
                  <PendingButton type="submit" className="bo-btn ghost small">
                    Forcer la fin d&apos;étape
                  </PendingButton>
                </form>
              </>
            ) : null}
            {chronoActive && deadline ? (
              <form action={stopChronoAction}>
                <PendingButton type="submit" className="bo-btn ghost small">
                  Arrêter le chrono
                </PendingButton>
              </form>
            ) : (
              <form action={startChronoAction}>
                <PendingButton type="submit" className="bo-btn ghost small">
                  Lancer une pause de 10 min
                </PendingButton>
              </form>
            )}
          </span>
        </div>

        {currentStep ? (
          <div className="encadre" style={{ margin: "0 0 14px" }}>
            <b>Tous confirmés n&apos;est pas l&apos;étape lancée.</b> Une fois
            la barrière {signals.length}/{signals.length} atteinte, le bouton
            de validation s&apos;active : l&apos;animateur peut d&apos;abord
            discuter avec le club (« tout le monde a-t-il compris le montage
            ? »). Les joueurs éditent leurs positions et reconfirment si
            besoin ; la barre de signaux repasse à l&apos;orange à chaque
            édition. <b>La validation de l&apos;animateur fige les éditions
            et lance le calcul global.</b>
          </div>
        ) : (
          <div className="encadre" style={{ margin: "0 0 14px" }}>
            <b>Partie terminée.</b> Toutes les étapes sont validées et la
            résolution est calculée (historiques définitifs, positions
            soldées). Réinitialisez la simulation pour rejouer une séance.
          </div>
        )}

        <div className="bo-split">
          <div>
            <section className="card">
              <h2 className="card-t">
                Confirmations de l&apos;étape en cours ({signals.length}{" "}
                joueurs)
              </h2>
              {signals.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  Aucun joueur inscrit pour l&apos;instant : les inscriptions
                  arrivent avec le code d&apos;invitation de la session.
                </p>
              ) : (
                <div className="journal-wrap">
                  <table className="fin-table">
                    <thead>
                      <tr>
                        <th>Joueur</th>
                        <th>Statut</th>
                        <th>Ordres</th>
                        <th>Confirmé à</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {signals.map((signal) => (
                        <tr
                          key={signal.membershipId}
                          className={
                            signal.signalClass === "sig-edit" ||
                            signal.signalClass === "sig-absent"
                              ? "tr-hot"
                              : undefined
                          }
                        >
                          <td>{signal.fullName}</td>
                          <td>
                            <span className={`dot ${DOT_OF[signal.signalClass] ?? "r"}`}></span>
                            {signal.statusLabel}
                            {signal.detail &&
                            signal.signalClass === "sig-edit" ? (
                              <span className="muted small">
                                {" "}
                                {signal.detail}
                              </span>
                            ) : null}
                          </td>
                          <td>{signal.ordersLabel}</td>
                          <td className="j-date" style={{ width: "auto" }}>
                            {signal.confirmedAt
                              ? new Intl.DateTimeFormat("fr-FR", {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                }).format(signal.confirmedAt)
                              : "—"}
                          </td>
                          <td>
                            {signal.signalClass === "sig-edit" ||
                            signal.signalClass === "sig-absent"
                              ? "—"
                              : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="muted small" style={{ margin: "10px 0 0" }}>
                Un joueur confirmé peut éditer ses prises de position puis
                reconfirmer : la barre de signaux repasse à l&apos;orange le
                temps de l&apos;édition. Au forçage de fin d&apos;étape, les
                joueurs absents sont considérés « je passe ».
              </p>
            </section>

            <section className="card">
              <h2 className="card-t">
                Événements scénarisés ({pendingEvents.length} non révélé
                {pendingEvents.length > 1 ? "s" : ""})
              </h2>
              {pendingEvents.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>
                  Tous les événements de la session sont révélés.
                </p>
              ) : (
                <ul className="anim-events">
                  {pendingEvents.map(({ dealName, event }) => (
                    <li key={event.id}>
                      <div>
                        <b>{dealName}</b> — {event.label}
                        <br />
                        <span className="muted small">
                          ancre mois {event.anchorMonth} · {event.transformation}
                          {event.transformationParam
                            ? ` ${event.transformationParam}`
                            : ""}{" "}
                          · type {event.type}
                        </span>
                      </div>
                      <form action={revealEventAction.bind(null, event.id)}>
                        <PendingButton type="submit" className="bo-btn ghost small">
                          Révéler
                        </PendingButton>
                      </form>
                    </li>
                  ))}
                </ul>
              )}
              <p className="muted small">
                Révéler appliquera la transformation à l&apos;échéancier à la
                prochaine validation d&apos;étape (recalcul du journal) : le
                moteur propose, l&apos;animateur dispose.
              </p>
            </section>

            <section className="card">
              <h2 className="card-t">Réinitialisation de la simulation</h2>
              <p>
                Remet la partie à zéro pour rejouer une session de
                démonstration : jalons <b>T0 → T4 réouverts</b>, trésoreries
                des joueurs <b>remises à l&apos;enveloppe de départ</b>,{" "}
                <b>positions et paniers effacés</b>, journal de trésorerie
                vidé, affaires closes par remplissage <b>rouvertes</b> et
                événements scénarisés <b>re-masqués</b> (le chrono est
                arrêté). Les échéanciers et les affaires du seed ne sont pas
                modifiés.
              </p>
              <form action={resetSimulationAction}>
                <PendingButton type="submit" className="btn btn-danger">
                  Réinitialiser la simulation (retour à T0)
                </PendingButton>
              </form>
            </section>
          </div>

          <div>
            <section className="card">
              <h2 className="card-t">Barre de signaux du club</h2>
              <div className="vbar">
                {signals.map((signal) => (
                  <div
                    key={signal.membershipId}
                    className={`vb ${
                      signal.signalClass === "sig-edit" ? "vb-hot" : ""
                    }`}
                  >
                    <i className={VBAR_OF[signal.signalClass] ?? "v-saisie"}></i>
                    {signal.firstName}
                    <small>{signal.statusLabel}</small>
                  </div>
                ))}
              </div>
              <p className="muted small" style={{ margin: "6px 0 0" }}>
                <span className="dot g"></span> confirmé ·{" "}
                <span className="dot o"></span> édite / en saisie ·{" "}
                <span className="dot r"></span> absent / je passe — colonne
                projetable en fin de pause.
              </p>
            </section>

            <section className="card">
              <h2 className="card-t">Écran projetable</h2>
              <p className="muted small" style={{ margin: "0 0 10px" }}>
                Grand écran du groupe : barre de signaux, classement
                et jauges d&apos;affaires en direct (rafraîchissement
                10 s).
              </p>
              <div className="bo-proj">
                <a
                  className="bo-btn small"
                  href="/animation/projection"
                  target="_blank"
                  rel="noreferrer"
                >
                  Projeter barre de signaux
                </a>
                <a
                  className="bo-btn small"
                  href="/animation/projection/classement"
                  target="_blank"
                  rel="noreferrer"
                >
                  Projeter classement
                </a>
                <a
                  className="bo-btn small"
                  href="/animation/projection/jauges"
                  target="_blank"
                  rel="noreferrer"
                >
                  Projeter jauges d&apos;affaires
                </a>
              </div>
            </section>

            <section className="card">
              <h2 className="card-t">Déroulé</h2>
              <table className="fin-table">
                <tbody>
                  {deroule.map((row) => (
                    <tr key={row.label}>
                      <td>
                        {row.etat === "encours" ? <b>{row.label}</b> : row.label}
                      </td>
                      <td
                        className={
                          row.etat === "fait"
                            ? "up"
                            : row.etat === "encours"
                              ? "bo-encours"
                              : "neutral"
                        }
                      >
                        {row.etat === "fait" ? (
                          "fait"
                        ) : row.etat === "encours" ? (
                          <b>
                            en cours {row.detail ? `${row.detail}` : ""}
                          </b>
                        ) : (
                          "à venir"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>
        </div>
      </BoShell>
    </main>
  );
}
