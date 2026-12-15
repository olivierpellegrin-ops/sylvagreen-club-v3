import Link from "next/link";

// Brique C11 : navigation d'ENVIRONNEMENT du back-office animateur -
// deux onglets, « Mon club » (ANIM-1 : toutes les informations du
// club) et « Animation » (le back-office de la session de jeu :
// Session, Joueurs, Affaires, Classement, Calendrier + écrans
// projetables). Le sous-onglet Animation reste BoTabs (5 vues).

export type AnimEnvKey = "mon-club" | "animation";

const ENV_TABS: ReadonlyArray<{ key: AnimEnvKey; label: string; href: string }> = [
  { key: "mon-club", label: "Mon club", href: "/mon-club" },
  { key: "animation", label: "Animation", href: "/animation" },
];

export default function EnvTabs({ active }: { active: AnimEnvKey }) {
  return (
    <nav className="anim-tabs env-tabs" aria-label="Environnement animateur">
      {ENV_TABS.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          className={tab.key === active ? "cur" : ""}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
