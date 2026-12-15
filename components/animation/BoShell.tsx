import type { ReactNode } from "react";

import { appVersionLabel } from "@/lib/version";
import { deconnexionAnimateur } from "@/components/session/deconnexion";
import EnvTabs, { type AnimEnvKey } from "@/components/animation/EnvTabs";

// Cadre commun des écrans du backoffice animateur (maquettes BO-8 à
// BO-13) : bandeau noir « SYLVAGREEN CLUB » avec sous-titre mint et
// zone d'actions à droite, corps clair arrondi. Chaque vue fournit
// son sous-titre (vue + session/étape) et ses actions (bouton
// « + Nouvelle affaire », recherche joueur, bouton d'animation
// « en direct », etc.).
//
// Brique C11 « séparation des environnements » : le BO animateur
// est un environnement à part (cookie sgclub.anim-token), avec DEUX
// onglets d'environnement - « Mon club » (ANIM-1) et « Animation »
// (back-office de la session de jeu). La déconnexion n'efface QUE
// le cookie animateur : le joueur connecté sur le même PC reste
// dans sa partie.

export default function BoShell({
  subtitle,
  env = "animation",
  actions,
  children,
}: {
  subtitle: string;
  env?: AnimEnvKey;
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
          <form action={deconnexionAnimateur}>
            <button type="submit" className="session-logout">
              Déconnexion
            </button>
          </form>
          {actions ? <div className="bo-head-actions">{actions}</div> : null}
        </div>
      </header>
      <div className="bo-body">
        <EnvTabs active={env} />
        {children}
      </div>
    </div>
  );
}
