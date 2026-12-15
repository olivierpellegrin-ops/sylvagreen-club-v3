import Link from "next/link";
import type { ReactNode } from "react";

import AutoRefresh from "@/components/animation/AutoRefresh";
import ResetSentinel from "@/components/player/ResetSentinel";
import { deconnexion } from "@/components/session/deconnexion";

// Cadre applicatif joueur (maquette FO-1) : bandeau SylvaGreen Club,
// identite du joueur, navigation a six onglets, corps de page.
// C8 : l'onglet « Vitrine » ouvre la vitrine régionale CLB-V du club
// auquel le compte est rattaché (spec clubs v3.1 §9).
//
// Brique C11 « séparation des environnements » : le front-office
// joueur ne porte PLUS AUCUN onglet back-office - « Mon club » et
// « Animation » vivent désormais dans l'ENVIRONNEMENT animateur
// (cookie sgclub.anim-token, onglets « Mon club » / « Animation » du
// BoShell). Un compte animateur qui joue reste un joueur comme les
// autres ici ; s'il veut animer, il ouvre la connexion animateur à
// côté (les deux profils coexistent sur le même PC).

export type PlayerTab =
  | "catalogue"
  | "vitrine"
  | "portefeuille"
  | "documents"
  | "guide"
  | "parametres";

const TABS: ReadonlyArray<{ key: PlayerTab; label: string; href: string }> = [
  { key: "catalogue", label: "Catalogue", href: "/" },
  { key: "vitrine", label: "Vitrine", href: "/vitrine" },
  { key: "portefeuille", label: "Mon portefeuille", href: "/portefeuille" },
  { key: "documents", label: "Mes documents", href: "/documents" },
  { key: "guide", label: "Guide du jeu", href: "/guide" },
  { key: "parametres", label: "Paramètres", href: "/parametres" },
];

export default function PlayerShell({
  active,
  userName,
  subtitle,
  children,
}: {
  active: PlayerTab;
  userName: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <div className="app-frame">
      {/* Passe S10e : le front-office vit pendant la séance -
          barrière, catalogues, jauges et révélations arrivent sans
          F5 quand l'animateur agit (polling 10 s ; une vraie couche
          événementielle - SSE/WebSocket - viendra avec la brique
          temps réel). L'état client (choix de part FO-3) survit au
          router.refresh. */}
      <AutoRefresh intervalMs={10000} />
      {/* Passe S10p : reset de la simulation par l'animateur = tous
          les écrans joueur reviennent au catalogue (≤ 10 s). */}
      <ResetSentinel />
      <header className="app-head">
        <div className="logo">
          SylvaGreen <span>Club</span>
        </div>
        <div className="head-center">{subtitle}</div>
        <div className="app-head-right">
          <div className="who">{userName}</div>
          <form action={deconnexion}>
            <button type="submit" className="session-logout">
              Déconnexion
            </button>
          </form>
        </div>
      </header>
      <nav className="app-nav">
        {TABS.map((tab) => (
          <Link
            key={tab.key}
            href={tab.href}
            className={tab.key === active ? "cur" : ""}
          >
            {tab.label}
          </Link>
        ))}
      </nav>
      <div className="app-body">{children}</div>
    </div>
  );
}
