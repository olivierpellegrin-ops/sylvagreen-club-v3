import Link from "next/link";

// Navigation interne du backoffice animateur : une vue par maquette
// BO-8 (Session), BO-11 (Joueurs), BO-9 (Affaires), BO-10 (éditeur
// d'affaires), BO-12 (Classement) et BO-13 (Calendrier des
// affaires). Les écrans projetables (/animation/projection et
// /animation/projection/classement) sont hors navigation : pages
// plein écran.

export type BoTabKey =
  | "session"
  | "joueurs"
  | "affaires"
  | "editeur"
  | "classement"
  | "calendrier";

const BO_TABS: ReadonlyArray<{
  key: BoTabKey;
  label: string;
  href: string;
}> = [
  { key: "session", label: "Session", href: "/animation" },
  { key: "joueurs", label: "Joueurs", href: "/animation/joueurs" },
  { key: "affaires", label: "Affaires", href: "/animation/affaires" },
  { key: "editeur", label: "Éditeur", href: "/animation/affaires/editeur" },
  { key: "classement", label: "Classement", href: "/animation/classement" },
  { key: "calendrier", label: "Calendrier", href: "/animation/calendrier" },
];

export default function BoTabs({ active }: { active: BoTabKey }) {
  return (
    <nav className="anim-tabs">
      {BO_TABS.map((tab) => (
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
