import { prisma } from "@/lib/db";
import { parsePreferences, PREFERENCE_KEYS } from "@/lib/preferences";
import { currentStepOf, requirePlayer } from "@/lib/player";

import LogoutButton from "@/components/LogoutButton";
import PlayerShell from "@/components/player/PlayerShell";

import { togglePreferenceAction } from "./actions";
import PendingButton from "@/components/PendingButton";

// Onglet « Paramètres » (maquette FO-7) : compte de l'investisseur
// (coordonnées réelles, sessions jouées, consentement), mode de
// l'application (simulation ; mode actif verrouillé derrière les
// critères d'apprentissage et les habilitations) et paramètres
// d'utilisation persistés sur le compte (brique S8). Les envois
// email qui liront ces préférences arrivent avec la brique T1.

const PREFERENCE_ROWS: ReadonlyArray<{
  key: (typeof PREFERENCE_KEYS)[number];
  label: string;
}> = [
  {
    key: "orderEmails",
    label: "Email de confirmation à chaque ordre et reconfirmation",
  },
  {
    key: "stepReports",
    label: "Reporting email après chaque étape de simulation",
  },
  {
    key: "screenReminders",
    label: "Rappel à l'écran quand une pause de position s'ouvre",
  },
];

export default async function ParametresPage() {
  const { user, membership } = await requirePlayer();
  const currentStep = currentStepOf(membership);
  const subtitle =
    currentStep === null
      ? `Partie terminée · mode simulation`
      : `Étape ${currentStep + 1}/5 · mode simulation`;

  const account = await prisma.user.findUnique({ where: { id: user.id } });
  const memberships = await prisma.membership.findMany({
    where: { userId: user.id },
    include: { session: true },
    orderBy: { joinedAt: "asc" },
  });
  const positions = await prisma.position.findMany({
    where: { membershipId: membership.id },
    include: { deal: true },
  });

  // Critères d'apprentissage du mode actif (maquette FO-7), calculés
  // depuis l'état réel du compte. « Prendre en main le catalogue »
  // n'est pas traçable clic à clic : il est validé dès qu'une étape
  // a été résolue ou qu'une position a été prise.
  const steps = membership.session.sessionSteps;
  const partieTerminee = currentStep === null;
  const cataloguePrisEnMain =
    positions.length > 0 || steps.some((step) => step.status === "CLOSED");
  const criteres = [
    {
      label: "Créer mon compte et renseigner mes coordonnées",
      done: true,
    },
    {
      label: "Prendre en main le catalogue et les fiches affaires",
      done: cataloguePrisEnMain,
    },
    {
      label: "Confirmer une prise de position (crédit-bail)",
      done: positions.some((position) => position.deal.type === "CREDIT_BAIL"),
    },
    {
      label: "Exécuter le process complet de prise de capital",
      done: positions.some((position) => position.deal.type === "CAPITAL"),
    },
    {
      label: "Mener une simulation complète (T0 → fin de partie)",
      done: partieTerminee,
    },
  ];
  const doneCount = criteres.filter((critere) => critere.done).length;

  const preferences = parsePreferences(account?.preferences);
  const dayFormatter = new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const sessionNames = memberships
    .map((item) => item.session.name)
    .join(", ");

  return (
    <PlayerShell
      active="parametres"
      userName={user.name ?? ""}
      subtitle={subtitle}
    >
      <div className="card">
        <h2 className="card-t">Mon compte</h2>
        <dl className="kv">
          <dt>Prénom · Nom</dt>
          <dd>{user.name ?? ""}</dd>
          <dt>Email (confirmations &amp; reportings)</dt>
          <dd>{user.email}</dd>
          <dt>Téléphone (SMS — requis en mode actif)</dt>
          <dd>
            {account?.phone ? (
              account.phone
            ) : (
              <span className="muted">à renseigner pour les SMS</span>
            )}
          </dd>
          <dt>Sessions jouées</dt>
          <dd>
            {memberships.length}
            {sessionNames ? ` (${sessionNames})` : ""}
          </dd>
          <dt>Règles du jeu acceptées</dt>
          <dd>
            {account?.consentAt
              ? `le ${dayFormatter.format(account.consentAt)}`
              : "—"}
          </dd>
        </dl>
        <div style={{ marginTop: 14 }}>
          <LogoutButton />
        </div>
      </div>

      <div className="card">
        <h2 className="card-t">Mode de l&apos;application</h2>
        <div className="mode-row on">● Simulation (mode par défaut)</div>
        <div className="mode-row locked">🔒 Mode actif</div>
        <div className="encadre" style={{ margin: "10px 0 12px" }}>
          <b>Prêt pour le mode actif : {doneCount}/5 critères</b> — le mode
          réel s&apos;ouvrira quand tous les critères d&apos;apprentissage
          seront validés <b>et</b> les habilitations obtenues (invitation
          SylvaGreen).
        </div>
        <table className="fin-table">
          <tbody>
            {criteres.map((critere) => (
              <tr key={critere.label}>
                <td>{critere.label}</td>
                <td className="r">
                  {critere.done ? (
                    <span className="up">✓</span>
                  ) : (
                    <span className="muted">à faire</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small" style={{ margin: "10px 0 0" }}>
          Déjà familiarisé avec l&apos;application ? Une dérogation peut
          être activée par SylvaGreen sur dossier.
        </p>
      </div>

      <div className="card">
        <h2 className="card-t">Paramètres d&apos;utilisation</h2>
        {PREFERENCE_ROWS.map((row) => (
          <div className="pref-row" key={row.key}>
            <span>{row.label}</span>
            <form action={togglePreferenceAction} suppressHydrationWarning>
              <input type="hidden" name="key" value={row.key} />
              <PendingButton
                type="submit"
                className={`tg ${preferences[row.key] ? "on" : "off"}`}
              >
                {preferences[row.key] ? "Activé ●" : "Désactivé ○"}
              </PendingButton>
            </form>
          </div>
        ))}
        <div className="pref-row">
          <span>Notifications SMS (nouvelles affaires, clôtures)</span>
          <button type="button" className="tg off" disabled>
            Mode actif
          </button>
        </div>
        <p className="muted small" style={{ margin: "10px 0 0" }}>
          D&apos;autres paramètres seront ajoutés au fil des versions
          (affichage, confidentialité du prénom dans les classements,
          etc.).
        </p>
        <p className="muted small" style={{ margin: "6px 0 0" }}>
          Simulation pédagogique · montants fictifs · aucune donnée
          bancaire en mode simulation.
        </p>
      </div>
    </PlayerShell>
  );
}
