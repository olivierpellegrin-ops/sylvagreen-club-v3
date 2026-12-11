import type { ReactNode } from "react";

import { appVersionLabel } from "@/lib/version";
import { deconnexion } from "@/components/session/deconnexion";

// Cadre commun des écrans du backoffice animateur (maquettes BO-8 à
// BO-13) : bandeau noir « SYLVAGREEN CLUB » avec sous-titre mint et
// zone d'actions à droite, corps clair arrondi. Chaque vue fournit
// son sous-titre (vue + session/étape) et ses actions (bouton
// « + Nouvelle affaire », recherche joueur, bouton d'animation
// « en direct », etc.).

export default function BoShell({
  subtitle,
  actions,
  children,
}: {
  subtitle: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="bo-frame">
      <header className="bo-head">
        <div className="bo-logo">
          SYLVAGREEN CLUB <em>{subtitle}</em>
        </div>
        <div className="bo-head-right">
          <span className="bo-version" title="Version du simulateur">
            {appVersionLabel()}
          </span>
          <form action={deconnexion}>
            <button type="submit" className="session-logout">
              Déconnexion
            </button>
          </form>
          {actions ? <div className="bo-head-actions">{actions}</div> : null}
        </div>
      </header>
      <div className="bo-body">{children}</div>
    </div>
  );
}
