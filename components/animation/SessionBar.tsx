import PendingButton from "@/components/PendingButton";

import { choisirSessionAnimationAction, ouvrirSessionParCodeAction } from "@/app/animation/actions";

// Brique C11 : barre de choix de la session de jeu à animer (vue
// Session du back-office animation). L'entrée animateur n'ouvre
// AUCUNE session de jeu : la session se choisit ici - les chips des
// sessions des clubs de l'animateur (la courante surlignée) et,
// pour les sessions de démo sans club rattaché, la saisie de son
// code d'invitation (le code EST la credential, comme à l'entrée
// joueur). Le choix est mémorisé dans un cookie serveur
// (sgclub.anim-session) partagé par toutes les vues /animation/*.

export default function SessionBar({
  sessions,
  sessionId,
}: {
  sessions: ReadonlyArray<{
    id: string;
    name: string;
    invitationCode: string;
    isOpen: boolean;
  }>;
  sessionId: string | null;
}) {
  return (
    <div className="session-bar">
      {sessions.length > 0 ? (
        <div className="session-chips">
          {sessions.map((s) =>
            s.id === sessionId ? (
              <span key={s.id} className="session-chip cur">
                {s.name} · {s.invitationCode}
              </span>
            ) : (
              <form key={s.id} action={choisirSessionAnimationAction.bind(null, s.id)}>
                <PendingButton className="session-chip" type="submit">
                  {s.name} · {s.invitationCode}
                </PendingButton>
              </form>
            )
          )}
        </div>
      ) : null}
      <form action={ouvrirSessionParCodeAction} className="session-code-form">
        <label htmlFor="anim-session-code">
          Autre session par code d&apos;invitation (6 chiffres)
          <input
            id="anim-session-code"
            name="code"
            type="text"
            inputMode="numeric"
            maxLength={6}
            placeholder="123456"
            autoComplete="off"
          />
        </label>
        <PendingButton className="bo-btn" type="submit">
          Ouvrir
        </PendingButton>
      </form>
    </div>
  );
}
