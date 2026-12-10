"use client";

import { useMemo, useState } from "react";

import {
  CARTE_VIEWBOX,
  DEPARTEMENTS,
  departementParCode,
} from "@/lib/departements";

// Écran CLB-1 « Carte des clubs » (brique C2, chantier « Clubs
// investisseurs », spec v3.1 §7) : carte de France par département
// avec les marqueurs clubs (pastille), affaires (losange or) et
// joueurs (points bleus), KPIs de pilotage, segments Mode
// (simulation | actif) et Horizon (aujourd'hui fin 2026 | fin 2027).
//
// LECTURE SEULE en C2 : les actions d'affectation (CLB-2 fiche
// département, CLB-3 fiche club) arrivent avec la brique C3 — aucun
// bouton d'action ici, seulement la sélection d'un département pour
// ouvrir le panneau latéral de synthèse.
//
// Le composant ne touche ni Prisma ni la base : il reçoit des props
// sérialisables préparées par la page serveur
// (app/animation/clubs/page.tsx), il est donc rendu tel quel côté
// client sans hydration surprise.

export type ClubStatutValeur = "PROSPECT" | "ANIME" | "ARCHIVE";
export type JeuModeValeur = "SIMULATION" | "ACTIF";
export type PorteeValeur = "LOCALE" | "VOISINAGE" | "NATIONALE";

export interface CarteClubItem {
  id: string;
  nom: string;
  codeDept: string;
  ville: string;
  statut: ClubStatutValeur;
  // Année d'animation visée (seed : 2026 pour les clubs animés, 2027
  // pour les prospects du plan de déploiement).
  horizonAnnee: number;
  // Code session (invitationCode) si une session du jeu est déjà
  // rattachée au club (brique C4 pour le rattachement propre), null
  // sinon.
  sessionCode: string | null;
}

export interface CarteAffaireItem {
  id: string;
  name: string;
  departement: string | null;
  ville: string | null;
  productType: string | null;
  credibilityNote: number | null;
  favourite: boolean;
}

export interface CarteJoueurItem {
  id: string;
  nomComplet: string;
  codeDept: string | null;
  ville: string | null;
  source: string | null;
  statut: "DISPONIBLE" | "AFFECTE" | "ECARTE";
  // Nom du club dont le joueur est membre (rattaché), null sinon.
  clubNom: string | null;
}

export interface CarteAffectationItem {
  clubId: string;
  affaireId: string;
  mode: JeuModeValeur;
  portee: PorteeValeur;
}

// Horizon « Aujourd'hui » : les clubs visés pour une année passée ou
// en cours. 2026 = année de déploiement en cours (spec v3.1, déc. 2026).
const HORIZON_ACTUEL = 2026;

const TYPE_LABELS: Record<string, string> = {
  CREDIT_BAIL: "Crédit-bail",
  CAPITAL: "Capital",
  PRET_PARTICIPATIF: "Participatif",
};

// Initiales affichées dans la pastille du club : initiales des mots
// signifiants du nom (« Club SylvaGreen Haute-Vienne » → « HV »),
// 2 caractères maximum.
function initialesClub(nom: string): string {
  const mots = nom
    .split(/[\s-]+/)
    .filter((m) => m.length > 0)
    .filter(
      (m) =>
        !["Club", "SylvaGreen", "de", "du", "des", "la", "le", "les", "d'"].includes(m),
    );
  const initiales = mots
    .slice(0, 2)
    .map((m) => m.charAt(0).toUpperCase())
    .join("");
  return initiales || "C";
}

function groupePar<T>(liste: readonly T[], cle: (t: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of liste) {
    const k = cle(item);
    const groupe = map.get(k);
    if (groupe) {
      groupe.push(item);
    } else {
      map.set(k, [item]);
    }
  }
  return map;
}

export default function CarteClubs({
  clubs,
  affaires,
  joueurs,
  affectations,
}: {
  clubs: CarteClubItem[];
  affaires: CarteAffaireItem[];
  joueurs: CarteJoueurItem[];
  affectations: CarteAffectationItem[];
}) {
  const [mode, setMode] = useState<JeuModeValeur>("SIMULATION");
  const [horizon, setHorizon] = useState<"now" | "2027">("now");
  const [selected, setSelected] = useState<string | null>(null);
  const [voirClubs, setVoirClubs] = useState(true);
  const [voirAffaires, setVoirAffaires] = useState(true);
  const [voirJoueurs, setVoirJoueurs] = useState(true);

  // Clubs visibles à l'horizon choisi : les clubs ARCHIVÉS ne
  // figurent jamais sur la carte ; « Aujourd'hui » ne montre que les
  // clubs visés pour 2026 ou avant, « Fin 2027 » les ajoute tous.
  const visibleClubs = useMemo(
    () =>
      clubs.filter(
        (c) =>
          c.statut !== "ARCHIVE" &&
          (horizon === "2027" || c.horizonAnnee <= HORIZON_ACTUEL),
      ),
    [clubs, horizon],
  );

  const clubsParDept = useMemo(() => groupePar(visibleClubs, (c) => c.codeDept), [visibleClubs]);
  // Les affaires sans département (incomplètes côté back-office Zoho,
  // R-CLB-5) ne peuvent pas être posées sur la carte.
  const affairesParDept = useMemo(
    () =>
      groupePar(
        affaires.filter((a) => a.departement !== null),
        (a) => a.departement as string,
      ),
    [affaires],
  );
  const joueursParDept = useMemo(
    () =>
      groupePar(
        joueurs.filter((j) => j.codeDept !== null),
        (j) => j.codeDept as string,
      ),
    [joueurs],
  );

  // ----- KPIs (maquette CLB-1) -----
  const animes = visibleClubs.filter((c) => c.statut === "ANIME").length;
  const prospects = visibleClubs.length - animes;
  const deptsCouverts = new Set(visibleClubs.map((c) => c.codeDept)).size;
  const affairesCompletes = affaires.filter((a) => a.departement !== null);
  // En mode ACTIF, les affaires incomplètes ne sont pas jouables
  // (R-CLB-5) : le KPI ne compte que les affaires localisées.
  const stock = mode === "ACTIF" ? affairesCompletes.length : affaires.length;
  const affectationsMode = affectations.filter((a) => a.mode === mode).length;
  const joueursRattaches = joueurs.filter((j) => j.clubNom !== null).length;
  const incompletes = affaires.length - affairesCompletes.length;

  // ----- Panneau latéral : département sélectionné -----
  const dept = selected !== null ? departementParCode(selected) : undefined;
  const clubsDuDept = selected !== null ? clubsParDept.get(selected) ?? [] : [];
  const affairesDuDept =
    selected !== null ? affaires.filter((a) => a.departement === selected) : [];
  const joueursDuDept = selected !== null ? joueursParDept.get(selected) ?? [] : [];

  // ----- Marqueurs SVG (positions de la maquette CLB-1) -----
  const marqueClubs = voirClubs
    ? DEPARTEMENTS.flatMap((d) => {
        const liste = clubsParDept.get(d.codeDept);
        if (!liste) return [];
        return liste.map((club, i) => {
          const cx = d.mx - 7;
          const cy = d.my - 7 - i * 11;
          const anime = club.statut === "ANIME";
          return (
            <g key={`club-${club.id}`}>
              <circle
                cx={cx}
                cy={cy}
                r={6.5}
                className={anime ? "clb-club-dot" : "clb-club-dot clb-club-pros"}
              />
              <text
                x={cx}
                y={cy + 2.5}
                className={anime ? "clb-club-txt" : "clb-club-txt clb-club-txt-pros"}
              >
                {initialesClub(club.nom)}
              </text>
              {!anime ? (
                <text x={cx} y={cy - 9.5} className="clb-club-horizon">
                  {String(club.horizonAnnee)}
                </text>
              ) : null}
            </g>
          );
        });
      })
    : null;

  const marqueAffaires = voirAffaires
    ? DEPARTEMENTS.flatMap((d) => {
        const liste = affairesParDept.get(d.code);
        if (!liste) return [];
        return liste.map((affaire, j) => {
          const cx = d.mx + 6 + j * 11;
          const cy = d.my + 2;
          return (
            <g key={`aff-${affaire.id}`}>
              <path
                className="clb-aff-tick"
                d={`M ${cx} ${cy - 4.5} L ${cx + 4.5} ${cy} L ${cx} ${cy + 4.5} L ${cx - 4.5} ${cy} Z`}
              />
              <text x={cx} y={cy + 14} className="clb-aff-note">
                {`★ ${affaire.credibilityNote ?? "–"}`}
              </text>
            </g>
          );
        });
      })
    : null;

  const marqueJoueurs = voirJoueurs
    ? DEPARTEMENTS.flatMap((d) => {
        const liste = joueursParDept.get(d.code);
        if (!liste || liste.length === 0) return [];
        const n = liste.length;
        const points = liste.slice(0, 3).map((_, i) => {
          const cx = d.mx - 6 + i * 5.5;
          const cy = d.my + 11;
          return (
            <g key={`jou-${d.code}-${i}`}>
              {n >= 5 ? <circle cx={cx} cy={cy} r={3.7} className="clb-joueur-halo" /> : null}
              <circle cx={cx} cy={cy} r={2.6} className="clb-joueur-dot" />
            </g>
          );
        });
        return [
          <g key={`joug-${d.code}`}>
            {points}
            {n > 3 ? (
              <text x={d.mx - 6 + 3 * 5.5} y={d.my + 13.2} className="clb-joueur-plus">
                {`+${n - 3}`}
              </text>
            ) : null}
          </g>,
        ];
      })
    : null;

  return (
    <div className="clb-wrap">
      <div className="clb-mapcol">
        <div className="clb-modes">
          <span className="clb-seg-label">Mode</span>
          <div className="clb-seg" role="group" aria-label="Mode de jeu">
            <button
              type="button"
              className={mode === "SIMULATION" ? "cur" : ""}
              onClick={() => setMode("SIMULATION")}
            >
              Simulation
            </button>
            <button
              type="button"
              className={mode === "ACTIF" ? "cur" : ""}
              onClick={() => setMode("ACTIF")}
            >
              Actif
            </button>
          </div>
          <span className="clb-seg-label">Horizon</span>
          <div className="clb-seg" role="group" aria-label="Horizon">
            <button
              type="button"
              className={horizon === "now" ? "cur" : ""}
              onClick={() => setHorizon("now")}
            >
              Aujourd&apos;hui (fin 2026)
            </button>
            <button
              type="button"
              className={horizon === "2027" ? "cur" : ""}
              onClick={() => setHorizon("2027")}
            >
              Fin 2027
            </button>
          </div>
          <div className="clb-layers" role="group" aria-label="Calques affichés">
            <button
              type="button"
              className={voirClubs ? "clb-layer on" : "clb-layer"}
              onClick={() => setVoirClubs((v) => !v)}
            >
              Clubs
            </button>
            <button
              type="button"
              className={voirAffaires ? "clb-layer on" : "clb-layer"}
              onClick={() => setVoirAffaires((v) => !v)}
            >
              Affaires
            </button>
            <button
              type="button"
              className={voirJoueurs ? "clb-layer on" : "clb-layer"}
              onClick={() => setVoirJoueurs((v) => !v)}
            >
              Joueurs
            </button>
          </div>
        </div>

        <div className="clb-kpis">
          <div className="clb-kpi">
            <b>{animes}</b>
            <span>clubs animés</span>
          </div>
          <div className="clb-kpi">
            <b>{prospects}</b>
            <span>
              clubs prospects{horizon === "2027" ? " (fin 2027)" : ""}
            </span>
          </div>
          <div className="clb-kpi">
            <b>{deptsCouverts}</b>
            <span>départements couverts</span>
          </div>
          <div className="clb-kpi">
            <b>{stock}</b>
            <span>
              affaires au stock{mode === "ACTIF" ? " (sans incomplètes)" : ""}
            </span>
          </div>
          <div className="clb-kpi">
            <b>{affectationsMode}</b>
            <span>affectations {mode === "ACTIF" ? "actives" : "simulation"}</span>
          </div>
          <div className="clb-kpi">
            <b>{joueurs.length}</b>
            <span>joueurs en tampon</span>
          </div>
          <div className="clb-kpi">
            <b>{joueursRattaches}</b>
            <span>joueurs rattachés</span>
          </div>
        </div>

        <svg
          className="clb-svg"
          viewBox={CARTE_VIEWBOX}
          role="img"
          aria-label="Carte des clubs investisseurs par département"
        >
          {DEPARTEMENTS.map((d) => (
            <path
              key={d.code}
              d={d.path}
              className={
                selected === d.code
                  ? "clb-departement clb-departement-on"
                  : "clb-departement"
              }
              onClick={() => setSelected(selected === d.code ? null : d.code)}
            >
              <title>{`${d.nom} (${d.code})`}</title>
            </path>
          ))}
          <g className="clb-marques">
            {marqueClubs}
            {marqueAffaires}
            {marqueJoueurs}
          </g>
        </svg>

        <div className="clb-legend">
          <span className="clb-lg">
            <i className="clb-mark-club" /> club animé
          </span>
          <span className="clb-lg">
            <i className="clb-mark-pros" /> club prospect (année visée)
          </span>
          <span className="clb-lg">
            <i className="clb-mark-aff" /> affaire (★ note)
          </span>
          <span className="clb-lg">
            <i className="clb-mark-joueur" /> joueur
          </span>
          <span className="clb-lg clb-lg-portees">
            Portées (brique C3)&nbsp;:{" "}
            <span className="clb-pill clb-pill-loc">LOCALE</span>{" "}
            <span className="clb-pill clb-pill-vois">VOISINAGE</span>{" "}
            <span className="clb-pill clb-pill-nat">NATIONALE</span>
          </span>
        </div>
      </div>

      <aside className="clb-side">
        {dept ? (
          <>
            <h3 className="clb-side-titre">
              {dept.code} — {dept.nom}
            </h3>
            <p className="clb-side-region">{dept.region}</p>

            <section className="clb-sect">
              <h4>Clubs ({clubsDuDept.length})</h4>
              {clubsDuDept.length === 0 ? (
                <p className="clb-vide">
                  Aucun club visible sur ce département à cet horizon.
                </p>
              ) : (
                clubsDuDept.map((c) => (
                  <div key={c.id} className="clb-row">
                    <span
                      className={
                        c.statut === "ANIME"
                          ? "clb-pill clb-pill-anime"
                          : "clb-pill clb-pill-pros"
                      }
                    >
                      {c.statut === "ANIME" ? "ANIMÉ" : "PROSPECT"}
                    </span>
                    <div className="clb-row-main">
                      <strong>{c.nom}</strong>
                      <span className="clb-row-sub">
                        {c.ville} · horizon {c.horizonAnnee}
                        {c.sessionCode ? ` · session ${c.sessionCode}` : ""}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </section>

            <section className="clb-sect">
              <h4>Affaires ({affairesDuDept.length})</h4>
              {affairesDuDept.length === 0 ? (
                <p className="clb-vide">Aucune affaire localisée ici.</p>
              ) : (
                affairesDuDept.map((a) => (
                  <div key={a.id} className="clb-row">
                    <span className="clb-aff-mark">◆</span>
                    <div className="clb-row-main">
                      <strong>
                        {a.name}
                        {a.favourite ? <span className="clb-fav"> ★</span> : null}
                      </strong>
                      <span className="clb-row-sub">
                        {(a.ville ?? "ville ?") +
                          " · " +
                          (a.productType ? TYPE_LABELS[a.productType] ?? a.productType : "type ?") +
                          " · " +
                          (a.credibilityNote !== null
                            ? `★ ${a.credibilityNote}/20`
                            : "non notée")}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </section>

            <section className="clb-sect">
              <h4>Joueurs ({joueursDuDept.length})</h4>
              {joueursDuDept.length === 0 ? (
                <p className="clb-vide">Aucun joueur en tampon ici.</p>
              ) : (
                joueursDuDept.map((j) => (
                  <div key={j.id} className="clb-row">
                    <span className="clb-joueur-mark" />
                    <div className="clb-row-main">
                      <strong>{j.nomComplet}</strong>
                      <span className="clb-row-sub">
                        {j.ville ?? "ville ?"}
                        {j.source ? ` · ${j.source}` : ""}
                      </span>
                      <span className={j.clubNom ? "clb-row-club" : "clb-row-libre"}>
                        {j.clubNom
                          ? `membre de ${j.clubNom}`
                          : j.statut === "ECARTE"
                            ? "écarté"
                            : "disponible"}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </section>

            <p className="clb-note">
              Actions d&apos;affectation et de rattachement : brique C3 —
              cette vue est en lecture seule.
            </p>
          </>
        ) : (
          <>
            <h3 className="clb-side-titre">Carte des clubs</h3>
            <p className="clb-hint">
              Cliquez sur un département pour voir ses clubs, ses affaires
              localisées et ses joueurs en tampon.
            </p>
            {incompletes > 0 ? (
              <p className="clb-note">
                {incompletes} affaire
                {incompletes > 1 ? "s" : ""} incomplète
                {incompletes > 1 ? "s" : ""} (département manquant côté
                back-office Zoho) ne figure
                {incompletes > 1 ? "nt" : ""} pas sur la carte.
              </p>
            ) : null}
            <p className="clb-note">
              Actions d&apos;affectation et de rattachement : brique C3 —
              cette vue est en lecture seule.
            </p>
          </>
        )}
      </aside>
    </div>
  );
}
