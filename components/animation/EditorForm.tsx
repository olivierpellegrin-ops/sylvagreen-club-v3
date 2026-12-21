"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";

import {
  buildStandardSchedule,
  standardPartCents,
  type StandardDealType,
} from "@/lib/engine/schedule";
import { euros } from "@/lib/format";
import {
  NOTATION_CRITERES,
  NOTATION_TOTAL,
  notationTable,
} from "@/lib/notation";
import { ADMIN_REGIONS } from "@/lib/readyDeals";

// Corps de la pop-up d'édition bloquante (brique G3, maquette BO-10
// v2, spec §6.3) : l'ancienne page « Éditeur » a disparu, ses trois
// encadrés (carte d'identité, calibrage avec dérivés en direct,
// script d'événements E1-E3) et son échéancier en mini-Gantt vivent
// maintenant AU-DESSUS de la vue Affaires, dans une pop-up
// exclusive. Le calibrage et le Gantt se recalculent en direct à la
// saisie ; la pop-up se ferme par Enregistrer ou Annuler (Échap =
// Annuler, géré par le composant ModalEsc).
//
// Le composant ne rend NI l'entête ni les boutons : l'entête (titre,
// pastille d'état NOUVELLE / SIMULÉE / ENGAGÉE) est rendu par la page
// serveur, et le pied de pop-up (Dupliquer, Forcer la clôture,
// Rouvrir, Simuler dans ce club, Annuler, Enregistrer) est passé en
// prop `footer` par la page — il vit DANS le même formulaire pour que
// les boutons d'action soumettent avec formAction et que
// useFormStatus (PendingButton) reflète toute soumission.
//
// Lecture seule (R4, affaire engagée) : le <fieldset disabled> coupe
// tous les champs d'un coup — le journal des joueurs fait foi, la
// sauvegarde est de toute façon refusée côté serveur.

const TYPE_OPTIONS: ReadonlyArray<{
  value: StandardDealType;
  label: string;
}> = [
  { value: "CREDIT_BAIL", label: "Crédit-bail location/cession" },
  { value: "CAPITAL", label: "Prise de capital" },
  { value: "PRET_PARTICIPATIF", label: "Prêt participatif" },
];

const EVENT_TYPES = ["RETARD", "DEFAUT", "SINISTRE", "SUCCES", "SORTIE"] as const;
const TRANSFORMS = ["DELAY", "SUSPEND", "REDUCE", "INCREASE", "CLOSE"] as const;

const TRANSFORM_LABELS: Record<string, string> = {
  DELAY: "décaler (mois)",
  SUSPEND: "suspendre (mois)",
  REDUCE: "réduire (%)",
  INCREASE: "augmenter (%)",
  CLOSE: "clôturer",
};

// Couleur du conteneur dans la liste des événements (retour Olivier
// 07/12, G3.5), même code couleur maquette : orange = aléa
// retardant, rouge = perte ponctuelle, vert = succès / sortie.
const EVENT_ITEM_CLS: Record<string, string> = {
  RETARD: "ev-item--o",
  SUSPEND: "ev-item--o",
  DEFAUT: "ev-item--r",
  SINISTRE: "ev-item--r",
  SUCCES: "ev-item--g",
  SORTIE: "ev-item--g",
};

// Script d'événements en LISTE (retour Olivier 07/12, G3.5) :
// création / modification / suppression au fil de l'eau, bornée à
// E1-E5 (l'ancien éditeur affichait 3 blocs fixes ; en mode actif,
// un autre back-office mettra cette liste à jour automatiquement).
const MAX_EVENTS = 5;

interface EventDraft {
  // Identité interne stable (NON soumise au serveur) : la sélection
  // suit l'événement à travers les tris chronologiques.
  uid: string;
  anchor: string;
  type: string;
  label: string;
  transform: string;
  param: string;
}

let eventUidSeq = 0;
function newEventUid(): string {
  eventUidSeq += 1;
  return `e${eventUidSeq}`;
}

function emptyEvent(anchor: string): EventDraft {
  return {
    uid: newEventUid(),
    anchor,
    type: "",
    label: "",
    transform: "DELAY",
    param: "",
  };
}

// Tri chronologique de la liste (retour Olivier 07/12) : la liste
// est TOUJOURS classée par date d'apparition M+X et la numérotation
// E1, E2, E3... est POSITIONNELLE — si l'ancien « E2 » passe devant,
// il DEVIENT E1. Un mois vide ou non numérique part en fin de
// liste (brouillon à compléter).
function anchorKey(anchor: string): number {
  const n = Number(anchor);
  return anchor.trim() !== "" && Number.isFinite(n) ? n : 1_000_000;
}

function sortEvents(list: EventDraft[]): EventDraft[] {
  return [...list].sort((a, b) => anchorKey(a.anchor) - anchorKey(b.anchor));
}

// Piste du mini-Gantt : une phase de l'échéancier standard.
interface Piste {
  label: string;
  start: number;
  end: number;
  cls: string;
  text?: string;
}

// Événement prérempli de la pop-up : l'édition (affaire du stock ou
// affaire simulée éditable) recharge son script (jusqu'à trois
// transformations, calibrage de l'éditeur).
export interface EditorInitialEvent {
  anchor: string;
  type: string;
  label: string;
  transform: string;
  param: string;
}

// Carte d'identité + calibrage préremplis. La RÉGION est éditable
// depuis la brique G3 (spec §5 : elle pilote le tri du stock, le
// badge doré et les filtres région du club).
export interface EditorInitial {
  name: string;
  beneficiary: string;
  type: StandardDealType;
  activityDescription: string;
  assetDescription: string;
  credibilityNote: number;
  riskProfile: string;
  isCoupDeCoeur: boolean;
  amountEuros: number;
  durationMonths: number;
  expectedTriPercent: number;
  appearAtStep: number;
  region: string | null;
  events: EditorInitialEvent[];
}

export default function EditorForm({
  action,
  initial,
  formId,
  footer,
  readOnly = false,
  stepDurationMonths = 18,
  notationSeed = "",
}: {
  action: (formData: FormData) => Promise<void>;
  // Valeurs de préremplissage : obligatoires en G3 (la pop-up
  // n'édite que des affaires existantes, plus de brouillon vierge).
  initial: EditorInitial;
  // Identifiant du formulaire : la page peut le cibler si besoin.
  formId: string;
  // Pied de pop-up (actions + Annuler + Enregistrer), rendu par la
  // page serveur à l'intérieur du formulaire.
  footer: ReactNode;
  // R4 : affaire engagée = lecture seule (champs coupés d'un coup
  // par le fieldset, Enregistrer désactivé côté page, garde serveur).
  readOnly?: boolean;
  // Pas de la simulation en mois (stepDurationMonths de la session) :
  // cadre les fenêtres T0 → T4 du détail du montage financier.
  stepDurationMonths?: number;
  // Graine du tableau des critères de notation /20 (retour Olivier
  // 06/12) : l'identifiant de l'affaire éditée (ReadyDeal ou Deal),
  // pour une décomposition déterministe par affaire.
  notationSeed?: string;
}) {
  const [type, setType] = useState<StandardDealType>(initial.type);
  const [amountEuros, setAmountEuros] = useState(initial.amountEuros);
  const [durationMonths, setDurationMonths] = useState(
    initial.durationMonths
  );
  const [triPercent, setTriPercent] = useState(initial.expectedTriPercent);
  // Apparition au catalogue : contrôlée pour recalculer le détail du
  // montage financier en direct quand l'animateur change de jalon.
  const [appearAtStep, setAppearAtStep] = useState(initial.appearAtStep);
  // Liste dynamique d'événements (retour Olivier 07/12, G3.5) :
  // plus de blocs fixes E1-E3 — une liste que l'animateur crée,
  // modifie et supprime, bornée à MAX_EVENTS. Un événement sans
  // type n'est pas retenu par le serveur à l'enregistrement.
  // TOUJOURS TRIÉE par date d'apparition M+X : la numérotation
  // E1-E5 est positionnelle et suit l'ordre chronologique.
  const [events, setEvents] = useState<EventDraft[]>(() =>
    sortEvents(
      initial.events.slice(0, MAX_EVENTS).map((event) => ({
        ...event,
        uid: newEventUid(),
      }))
    )
  );
  // Événement sélectionné, suivi PAR IDENTITÉ (uid) : le tri peut
  // déplacer la ligne dans la liste, la sélection la suit — le
  // bloc d'édition UNIQUE en bas de section se rafraîchit dessus.
  const [selectedEventUid, setSelectedEventUid] = useState<string | null>(
    null
  );
  const selectedEventIndex = (() => {
    const i = events.findIndex((event) => event.uid === selectedEventUid);
    return i >= 0 ? i : events.length > 0 ? 0 : -1;
  })();
  const selectedEvent =
    selectedEventIndex >= 0 ? events[selectedEventIndex] : null;

  // Pop-up des critères de notation (retour Olivier 06/12) : la
  // décomposition de la note /20 s'ouvre par-dessus la pop-up
  // d'édition, SANS navigation — le formulaire en cours n'est pas
  // perdu. La valeur saisie est lue à l'ouverture (input non
  // contrôlé), la décomposition est déterministe par (affaire,
  // note) : ré-ouvrir après avoir changé la note recalcule le
  // tableau pour retomber dessus.
  const noteInputRef = useRef<HTMLInputElement>(null);
  const [notationNote, setNotationNote] = useState<number | null>(null);
  const notationRows = useMemo(() => {
    if (notationNote === null) return null;
    const points = notationTable(notationSeed, notationNote);
    return NOTATION_CRITERES.map((critere, index) => ({
      label: critere.label,
      max: critere.max,
      points: points[index],
    }));
  }, [notationSeed, notationNote]);
  const openNotation = () => {
    const saisie = Number(noteInputRef.current?.value);
    const note = Number.isFinite(saisie)
      ? Math.max(0, Math.min(NOTATION_TOTAL, Math.round(saisie)))
      : 0;
    setNotationNote(note);
  };

  // Calibrage moteur (retour Olivier 07/12) : le champ est le MONTANT
  // SOUSCRIT en euros, identique au « Montant souscrit » du FO (acompte
  // du montage en crédit-bail, levée ou prêt sinon) — conversion
  // centimes ×100 pour tous les types.
  const targetCents = Math.round(amountEuros * 100);
  const partCents = standardPartCents(targetCents);
  const miseCents = type === "CREDIT_BAIL" ? partCents * 2 : partCents;

  const schedule = useMemo(
    () =>
      buildStandardSchedule({
        type,
        targetAmountCents: targetCents,
        expectedTriPercent: triPercent,
        durationMonths,
      }),
    [type, targetCents, triPercent, durationMonths]
  );

  // Détail du montage financier (retours Olivier 04/12) : vision
  // BANCAIRE de l'affaire — l'ÉCHÉANCIER GLOBAL des loyers qu'elle
  // va encaisser, cumulés par période de la simulation (T0 → T4 puis
  // 5 → 10 ans). Statique au sens : montants de l'AFFAIRE (pas de la
  // part d'un joueur), hors aléas et hors événements du script. Les
  // flux sont replacés sur l'axe de la session via le jalon
  // d'apparition (affaire entrée en T2 = loyers dès la fenêtre T2),
  // le total des périodes retombe sur les encaissements totaux.
  const detail = useMemo(() => {
    if (schedule.length === 0) return null;
    const souscriptionCents = schedule
      .filter((entry) => entry.phase === "ACOMPTE")
      .reduce((sum, entry) => sum + entry.amountCents, 0);
    const encaissementsCents = schedule
      .filter((entry) => entry.phase !== "ACOMPTE")
      .reduce((sum, entry) => sum + entry.amountCents, 0);
    const gainsCents = encaissementsCents - souscriptionCents;
    const annees = durationMonths / 12;
    const tauxAnnuel =
      souscriptionCents > 0 && annees > 0
        ? Math.round(((gainsCents / souscriptionCents / annees) * 100) * 10) / 10
        : 0;
    const gainPct =
      souscriptionCents > 0
        ? Math.round((gainsCents / souscriptionCents) * 1000) / 10
        : 0;
    // Fenêtres de la SIMULATION : jalons T0 → T4 au pas de la session,
    // puis zone de résolution 5 → 10 ans. L'échéancier est relatif au
    // montage : chaque flux est replacé sur l'axe de la session via
    // le jalon d'apparition — si l'affaire commence en T2, ses loyers
    // commencent dans la fenêtre T2 (règle Olivier 04/12). Les
    // acomptes (décaissés par le club) n'apparaissent pas : la table
    // ne montre que les loyers encaissés par période.
    const origin = appearAtStep * stepDurationMonths;
    const fenetres = [
      ...[0, 1, 2, 3, 4].map((n) => ({
        key: `T${n}`,
        label: `T${n} · mois ${n * stepDurationMonths} à ${(n + 1) * stepDurationMonths - 1}`,
        from: n * stepDurationMonths,
        to: (n + 1) * stepDurationMonths,
      })),
      {
        key: "resolution",
        label: "5 → 10 ans (résolution)",
        from: 5 * stepDurationMonths,
        to: 120,
      },
    ];
    const periodes = fenetres.map((fenetre) => {
      const dans = (entry: { monthIndex: number }) => {
        const mois = origin + entry.monthIndex;
        return mois >= fenetre.from && mois < fenetre.to;
      };
      const encaisseCents = schedule
        .filter((entry) => entry.phase !== "ACOMPTE" && dans(entry))
        .reduce((sum, entry) => sum + entry.amountCents, 0);
      return {
        key: fenetre.key,
        label: fenetre.label,
        encaisseCents,
      };
    });
    // Flux au-delà de l'horizon des 10 ans (montages longs) : une
    // ligne dédiée pour que le total reste exact.
    const auDelaCents = schedule
      .filter(
        (entry) =>
          entry.phase !== "ACOMPTE" && origin + entry.monthIndex >= 120
      )
      .reduce((sum, entry) => sum + entry.amountCents, 0);
    if (auDelaCents > 0) {
      periodes.push({
        key: "au-dela",
        label: "Au-delà de 10 ans",
        encaisseCents: auDelaCents,
      });
    }
    return {
      souscriptionCents,
      encaissementsCents,
      gainsCents,
      tauxAnnuel,
      gainPct,
      periodes,
    };
  }, [schedule, appearAtStep, stepDurationMonths, durationMonths]);

  // G5d (retour Olivier 09/12, spec §6.3.2) : les dérivés du calibrage
  // portent aussi le loyer mensuel estimé et la VR / sortie — chaque
  // montant reste sur la même ligne que son libellé (règle G3.4 :
  // pas de description, le pourcentage reste à côté du montant).
  const loyerMensuelCents =
    schedule.find((entry) => entry.phase === "LOYER")?.amountCents ?? null;
  const vrSortieCents = schedule
    .filter((entry) => entry.phase === "VR" || entry.phase === "SORTIE")
    .reduce((sum, entry) => sum + entry.amountCents, 0);

  // Pistes du mini-Gantt, calculées depuis l'échéancier standard.
  const pistes = useMemo<Piste[]>(() => {
    if (schedule.length === 0) return [];
    const byPhase = (phase: string) =>
      schedule.filter((entry) => entry.phase === phase);
    const extent = (phase: string) => {
      const list = byPhase(phase);
      if (list.length === 0) return null;
      const start = Math.min(...list.map((entry) => entry.monthIndex));
      const end = Math.max(...list.map((entry) => entry.monthIndex)) + 1;
      return { start, end, count: list.length, amount: list[0].amountCents };
    };
    const out: Piste[] = [];
    const acomptes = extent("ACOMPTE");
    if (acomptes) {
      out.push({
        label:
          type === "CREDIT_BAIL"
            ? "Acomptes de fabrication 30/20/20/20/10"
            : type === "CAPITAL"
              ? "Souscription de la levée"
              : "Souscription du prêt",
        start: acomptes.start,
        end: acomptes.end,
        cls: "ph-fab",
        text: `M${acomptes.start}-M${acomptes.end - 1}`,
      });
    }
    const avancement = extent("AVANCEMENT");
    if (avancement) {
      out.push({
        label: "Loyers d'avancement",
        start: avancement.start,
        end: avancement.end,
        cls: "ph-ms",
        text: "sur encours débloqué",
      });
    }
    const loyers = extent("LOYER");
    if (loyers) {
      out.push({
        label:
          type === "PRET_PARTICIPATIF"
            ? `${loyers.count} échéances du prêt`
            : `${loyers.count} loyers pleins`,
        start: loyers.start,
        end: loyers.end,
        cls: "ph-loy",
        text: `${euros(loyers.amount)} /mois (base part 10 % : ${euros(
          Math.round((loyers.amount * partCents) / targetCents)
        )})`,
      });
    }
    const vr = extent("VR") ?? extent("SORTIE");
    if (vr) {
      out.push({
        label:
          type === "CREDIT_BAIL"
            ? "Option de cession (VR ≈ 2 %)"
            : "Sortie à l'échéance",
        start: vr.start,
        end: vr.end,
        cls: "ph-vr",
      });
    }
    return out;
  }, [schedule, partCents, targetCents, type]);

  const loyersPiste = pistes.find((piste) => piste.cls === "ph-loy");
  const evenementsSurLoyers = events.filter((event) => {
    if (!event.type || !loyersPiste) return false;
    const anchor = Number(event.anchor);
    return (
      Number.isFinite(anchor) &&
      anchor >= loyersPiste.start &&
      anchor <= loyersPiste.end
    );
  });

  function updateEvent(index: number, patch: Partial<EventDraft>) {
    // Re-tri à chaque modification : changer le mois d'un événement
    // le déplace dans la liste et renumérote les E en direct.
    setEvents((current) =>
      sortEvents(
        current.map((event, i) =>
          i === index ? { ...event, ...patch } : event
        )
      )
    );
  }

  // Gestion classique de la liste (G3.5) : ajouter à sa place dans
  // l'ordre chronologique, retirer n'importe où — la sélection
  // suit l'ÉVÉNEMENT (uid), pas la position.
  function addEvent() {
    if (events.length >= MAX_EVENTS) return;
    const draft = emptyEvent("52");
    setEvents((current) => sortEvents([...current, draft]));
    setSelectedEventUid(draft.uid);
  }

  function removeEvent(index: number) {
    const removed = events[index];
    if (!removed) return;
    setEvents((current) =>
      current.filter((event) => event.uid !== removed.uid)
    );
    setSelectedEventUid((current) => {
      if (current !== removed.uid) return current;
      // La sélection retombe sur la position voisine (ou la
      // dernière ligne, ou rien si la liste est vide).
      const next = events[Math.min(index, events.length - 2)];
      return next ? next.uid : null;
    });
  }

  const scale = Math.max(durationMonths, 1);
  const pos = (month: number) => (month / scale) * 100;

  return (
    <form action={action} id={formId} className="modal-form">
      <fieldset className="modal-fields" disabled={readOnly}>
        <div className="ed-grid3">
          <section className="card">
            <h2 className="card-t">Carte d&apos;identité</h2>
            <label className="field">
              Nom de l&apos;affaire
              <input name="name" required minLength={3} defaultValue={initial.name} />
            </label>
            <label className="field">
              Bénéficiaire
              <input
                name="beneficiary"
                required
                minLength={3}
                defaultValue={initial.beneficiary}
              />
            </label>
            <label className="field">
              Type de produit
              <select
                name="type"
                value={type}
                onChange={(event) => setType(event.target.value as StandardDealType)}
              >
                {TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Descriptif de l&apos;activité
              <textarea
                name="activityDescription"
                rows={3}
                defaultValue={initial.activityDescription}
              />
            </label>
            <label className="field">
              Descriptif de l&apos;équipement
              <textarea
                name="assetDescription"
                rows={3}
                defaultValue={initial.assetDescription}
              />
            </label>
            <div className="ed-row">
              <label className="field">
                Note de crédibilité /20
                <span className="note-field-row">
                  <input
                    ref={noteInputRef}
                    name="credibilityNote"
                    type="number"
                    min={0}
                    max={20}
                    step={1}
                    required
                    defaultValue={initial.credibilityNote}
                  />
                  {/* Retour Olivier 07/12 : « Détail du calcul » REMONTE
                      au niveau du champ note (plus de rangée dédiée
                      sous Coup de cœur, qui gaspillait la hauteur).
                      Lien (pas un <button>) : il doit rester actif en
                      lecture seule R4 — le fieldset disabled et le
                      pointer-events de l'état 3 ne coupent pas un
                      élément non-formulaire (voir .notation-trigger
                      dans globals.css). */}
                  <a
                    href="#"
                    role="button"
                    tabIndex={0}
                    className="notation-trigger"
                    onClick={(event) => {
                      event.preventDefault();
                      openNotation();
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        openNotation();
                      }
                    }}
                    title="Ouvrir le détail du calcul de la note de crédibilité de cette affaire (lecture seule)."
                  >
                    Détail du calcul
                  </a>
                </span>
              </label>
              <label className="field field-risk">
                Risque
                <select name="riskProfile" defaultValue={initial.riskProfile}>
                  <option value="A">A</option>
                  <option value="B">B</option>
                  <option value="C">C</option>
                </select>
              </label>
              <label className="field field-checkbox">
                Coup de cœur
                <input
                  type="checkbox"
                  name="isCoupDeCoeur"
                  defaultChecked={initial.isCoupDeCoeur}
                />
              </label>
            </div>
            <label className="field">
              Région administrative
              <select name="region" defaultValue={initial.region ?? ""}>
                <option value="">Région inconnue</option>
                {ADMIN_REGIONS.map((region) => (
                  <option key={region} value={region}>
                    {region}
                  </option>
                ))}
              </select>
              <span className="field-hint">
                Préremplie depuis Zoho CRM le cas échéant, modifiable
                ici (elle pilote le tri du stock, le badge doré et
                les filtres région du club).
              </span>
            </label>
          </section>

          <section className="card">
            <h2 className="card-t">Calibrage</h2>
            {/* Retour Olivier 07/12 (G3.4) : libellés courts,
                montant + durée + TRI collés sur UNE ligne,
                apparition au catalogue remonte juste dessous.
                G5f (10/12) : ed-row-cal = jamais de repli — bornes
                Olivier : Montant 8 digits, Durée 3, TRI 4. */}
            <div className="ed-row ed-row-cal">
              <label className="field">
                Montant (€)
                {/* 21/12 : step 100 refusait tout montant non aligné
                    (ex. 642 703, message « valeurs valides les plus
                    proches 642701/642801 ») et bloquait l'arrondi au
                    centime de l'apport (196 204,57 €). any = tout
                    montant exact passe. */}
                <input
                  name="amountEuros"
                  type="number"
                  min={1}
                  step="any"
                  required
                  value={amountEuros}
                  onChange={(event) => setAmountEuros(Number(event.target.value) || 0)}
                />
              </label>
              <label className="field">
                Durée (mois)
                <input
                  name="durationMonths"
                  type="number"
                  min={12}
                  max={360}
                  step={1}
                  required
                  value={durationMonths}
                  onChange={(event) =>
                    setDurationMonths(Number(event.target.value) || 0)
                  }
                />
              </label>
              <label className="field">
                TRI visé (%)
                <input
                  name="expectedTriPercent"
                  type="number"
                  min={0}
                  max={60}
                  step={0.1}
                  required
                  value={triPercent}
                  onChange={(event) => setTriPercent(Number(event.target.value) || 0)}
                />
              </label>
            </div>
            <label className="field">
              Apparition au catalogue
              <select
                name="appearAtStep"
                value={String(appearAtStep)}
                onChange={(event) =>
                  setAppearAtStep(Number(event.target.value))
                }
              >
                <option value="0">É1 — départ de session</option>
                <option value="1">É2 (entrante)</option>
                <option value="2">É3 (programmée)</option>
                <option value="3">É4 (programmée)</option>
                <option value="4">É5 (programmée)</option>
              </select>
            </label>
            {/* Retour Olivier 07/12 (G3.4) : descriptions retirées,
                seul le pourcentage reste à côté des montants. */}
            <table className="fin-table ed-kv-table">
              <tbody>
                <tr>
                  <td>Montant souscrit</td>
                  <td className="r">
                    <b>{euros(targetCents)}</b>
                  </td>
                </tr>
                <tr>
                  <td>Part par souscripteur</td>
                  <td className="r">
                    <b>{euros(partCents)}</b> (10 %)
                  </td>
                </tr>
                <tr>
                  <td>Mise engagée par joueur</td>
                  <td className="r">
                    <b>{euros(miseCents)}</b>{" "}
                    ({type === "CREDIT_BAIL" ? "20" : "10"} %)
                  </td>
                </tr>
                {loyerMensuelCents !== null ? (
                  <tr>
                    <td>
                      {type === "PRET_PARTICIPATIF"
                        ? "Échéance mensuelle estimée"
                        : "Loyer mensuel estimé"}
                    </td>
                    <td className="r">
                      <b>{euros(loyerMensuelCents)}</b> /mois
                    </td>
                  </tr>
                ) : null}
                {vrSortieCents > 0 ? (
                  <tr>
                    <td>
                      {type === "CREDIT_BAIL"
                        ? "Option de cession (VR)"
                        : "Sortie à l'échéance"}
                    </td>
                    <td className="r">
                      <b>{euros(vrSortieCents)}</b>
                    </td>
                  </tr>
                ) : null}
                <tr>
                  <td>Clôture</td>
                  <td className="r">complétion à 100 %</td>
                </tr>
              </tbody>
            </table>

            <h3 className="ed-fin-t">Détail du montage financier</h3>
            {detail ? (
              <>
                <table className="fin-table ed-kv-table">
                  <tbody>
                    <tr>
                      <td>Encaissements totaux</td>
                      <td className="r">
                        <b>{euros(detail.encaissementsCents)}</b>
                      </td>
                    </tr>
                    <tr>
                      <td>Gain net sur la durée</td>
                      <td className="r">
                        <b>{euros(detail.gainsCents)}</b>{" "}
                        ({detail.gainPct} %)
                      </td>
                    </tr>
                    <tr>
                      <td>Taux annuel du crédit</td>
                      <td className="r">
                        <b>{detail.tauxAnnuel} %</b>
                        {type === "CAPITAL" || type === "PRET_PARTICIPATIF"
                          ? " (= TRI visé)"
                          : ""}
                      </td>
                    </tr>
                  </tbody>
                </table>
                {/* Retour Olivier 07/12 (G3.4) : plus de scroller —
                    la table des périodes (T0 → T4 puis 5 → 10 ans et
                    l'au-delà) reste ENTIEREMENT visible en statique,
                    la pop-up défile en bloc. */}
                <table className="fin-table ed-periodes">
                  <thead>
                    <tr>
                      <th>Période</th>
                      <th className="r">
                        {type === "CAPITAL"
                          ? "Encaissements"
                          : "Loyers encaissés"}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.periodes.map((periode) => (
                      <tr key={periode.key}>
                        <td>{periode.label}</td>
                        <td className="r">
                          {periode.encaisseCents > 0
                            ? euros(periode.encaisseCents)
                            : "—"}
                        </td>
                      </tr>
                    ))}
                    <tr className="total">
                      <td>Total</td>
                      <td className="r">{euros(detail.encaissementsCents)}</td>
                    </tr>
                  </tbody>
                </table>
              </>
            ) : (
              <p className="muted small" style={{ margin: "6px 0 0" }}>
                Saisissez un montant et une durée pour voir le détail du
                montage (encaissements, gains, taux annuel, échéancier par
                période).
              </p>
            )}
          </section>

          <section className="card">
            <h2 className="card-t">Script d&apos;événements</h2>
            {/* Retour Olivier 07/12 (G3.5) : gestion classique d'une
                LISTE d'événements (le mode actif la mettra à jour
                automatiquement) — conteneurs cliquables + UN SEUL
                bloc d'édition générique rafraîchi par la sélection.
                Les événements NON sélectionnés restent portés par
                des champs cachés : l'Enregistrer soumet le script
                complet, pas seulement l'événement affiché. */}
            {events.map((event, index) =>
              index === selectedEventIndex ? null : (
                <span key={`ev-hidden-${index}`}>
                  <input
                    type="hidden"
                    name={`ev${index + 1}Anchor`}
                    value={event.anchor}
                  />
                  <input
                    type="hidden"
                    name={`ev${index + 1}Type`}
                    value={event.type}
                  />
                  <input
                    type="hidden"
                    name={`ev${index + 1}Transform`}
                    value={event.transform}
                  />
                  <input
                    type="hidden"
                    name={`ev${index + 1}Param`}
                    value={event.param}
                  />
                  <input
                    type="hidden"
                    name={`ev${index + 1}Label`}
                    value={event.label}
                  />
                </span>
              )
            )}
            <div className="ev-list">
              {events.length === 0 ? (
                <p className="muted small" style={{ margin: "0" }}>
                  Aucun événement dans le script de cette affaire.
                </p>
              ) : (
                events.map((event, index) => (
                  <a
                    href="#"
                    role="button"
                    tabIndex={0}
                    key={`ev-item-${index}`}
                    className={
                      "ev-item " +
                      (EVENT_ITEM_CLS[event.type] ?? "") +
                      (index === selectedEventIndex ? " sel" : "")
                    }
                    onClick={(e) => {
                      e.preventDefault();
                      setSelectedEventUid(event.uid);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedEventUid(event.uid);
                      }
                    }}
                    title="Cliquer pour afficher cet événement dans le bloc de modification ci-dessous."
                  >
                    <span className="ev-item-n">E{index + 1}</span>
                    <span className="ev-item-t">
                      M+{event.anchor || "?"} :{" "}
                      {event.label || event.type || "(à compléter)"}
                    </span>
                  </a>
                ))
              )}
            </div>
            <div className="ev-addrow">
              <button
                type="button"
                className="bo-btn"
                disabled={events.length >= MAX_EVENTS}
                onClick={addEvent}
              >
                + Nouvel événement
              </button>
              {events.length >= MAX_EVENTS ? (
                <span className="muted small">
                  Maximum {MAX_EVENTS} événements.
                </span>
              ) : null}
            </div>
            {selectedEvent ? (
              <div
                className="ed-ev ed-ev-edit"
                key={`ev-edit-${selectedEvent.uid}`}
              >
                <label className="field ed-ev-slot">
                  Événement
                  <select
                    value={String(selectedEventIndex)}
                    onChange={(e) =>
                      setSelectedEventUid(
                        events[Number(e.target.value)]?.uid ?? null
                      )
                    }
                  >
                    {events.map((event, index) => (
                      <option key={index} value={String(index)}>
                        E{index + 1} · M+{event.anchor || "?"}
                        {event.label ? ` : ${event.label.slice(0, 36)}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Mois (M+)
                  <input
                    name={`ev${selectedEventIndex + 1}Anchor`}
                    type="number"
                    min={0}
                    max={360}
                    value={selectedEvent.anchor}
                    onChange={(e) =>
                      updateEvent(selectedEventIndex, {
                        anchor: e.target.value,
                      })
                    }
                  />
                </label>
                <label className="field">
                  Type
                  <select
                    name={`ev${selectedEventIndex + 1}Type`}
                    value={selectedEvent.type}
                    onChange={(e) =>
                      updateEvent(selectedEventIndex, {
                        type: e.target.value,
                      })
                    }
                  >
                    <option value="">(à choisir)</option>
                    {EVENT_TYPES.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Transformation
                  <select
                    name={`ev${selectedEventIndex + 1}Transform`}
                    value={selectedEvent.transform}
                    onChange={(e) =>
                      updateEvent(selectedEventIndex, {
                        transform: e.target.value,
                      })
                    }
                  >
                    {TRANSFORMS.map((value) => (
                      <option key={value} value={value}>
                        {TRANSFORM_LABELS[value]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Paramètre
                  <input
                    name={`ev${selectedEventIndex + 1}Param`}
                    type="number"
                    min={0}
                    max={120}
                    step={1}
                    value={selectedEvent.param}
                    onChange={(e) =>
                      updateEvent(selectedEventIndex, {
                        param: e.target.value,
                      })
                    }
                  />
                </label>
                <label className="field ed-ev-label">
                  Libellé révélé aux joueurs
                  <input
                    name={`ev${selectedEventIndex + 1}Label`}
                    value={selectedEvent.label}
                    onChange={(e) =>
                      updateEvent(selectedEventIndex, {
                        label: e.target.value,
                      })
                    }
                    placeholder="Ex. Le fournisseur annonce un retard de livraison."
                  />
                </label>
                <button
                  type="button"
                  className="bo-btn danger ev-del"
                  onClick={() => removeEvent(selectedEventIndex)}
                  title="Retirer cet événement du script — l'Enregistrer confirme la suppression, l'Annuler restaure le script d'origine."
                >
                  Supprimer cet événement
                </button>
              </div>
            ) : null}
            <p className="muted small" style={{ margin: "8px 0 0" }}>
              Chaque événement est une transformation de l&apos;échéancier
              (décaler / suspendre / réduire / augmenter / clôturer), jamais
              un chiffre brut. Enregistrer valide la création ou la
              modification du script ; Annuler restaure le script
              d&apos;origine.
            </p>
          </section>
        </div>

        <section className="card">
          <h2 className="card-t">
            Échéancier (mini-Gantt) — {durationMonths} mois
          </h2>
          {pistes.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Calibrage incomplet : saisissez un montant et une durée pour
              générer l&apos;échéancier standard.
            </p>
          ) : (
            <div className="gantt">
              {pistes.map((piste) => (
                <div className="g-row" key={piste.label}>
                  <div>
                    {piste.cls === "ph-loy" ? <b>{piste.label}</b> : piste.label}
                    {piste.cls === "ph-loy" && evenementsSurLoyers.length > 0
                      ? " "
                      : ""}
                    {piste.cls === "ph-loy"
                      ? evenementsSurLoyers.map((event, index) => (
                          <span className="ev" key={index}>
                            E{events.indexOf(event) + 1} :{" "}
                            {event.type.toLowerCase()}
                          </span>
                        ))
                      : null}
                  </div>
                  <div className="g-track">
                    <i
                      className={piste.cls}
                      style={{
                        left: `${pos(piste.start)}%`,
                        width: `${Math.max(pos(piste.end) - pos(piste.start), 1.5)}%`,
                      }}
                    >
                      {piste.text ?? ""}
                    </i>
                  </div>
                </div>
              ))}
              <div className="g-months">
                <div></div>
                <div>
                  {[0, 1, 2, 3, 4].map((index) => (
                    <span key={index} style={{ marginLeft: index === 0 ? 0 : "17%" }}>
                      M{Math.round((scale * index) / 4)}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}
          <p className="muted small" style={{ margin: "10px 0 0" }}>
            Une affaire d&apos;apparition au jalon courant est immédiatement
            proposée aux joueurs ; une affaire d&apos;un jalon futur reste
            programmée et s&apos;ouvrira automatiquement le moment venu.
            L&apos;échéancier complet reste ajustable ensuite, affaire par
            affaire — sauf affaire engagée : le journal des joueurs fait foi.
          </p>
        </section>
      </fieldset>
      {/* Pop-up des critères de notation (lecture seule) : par-dessus
          la pop-up d'édition, HORS du fieldset — accessible même sur
          une affaire engagée (R4). Fermeture sans navigation : le
          formulaire en cours n'est pas perdu. */}
      {notationRows !== null ? (
        <div
          className="notation-pop"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setNotationNote(null);
            }
          }}
        >
          <div className="notation-card">
            <div className="notation-head">
              <div className="mt">
                Critères de notation — {initial.name}
              </div>
              <span className="msub">
                lecture seule · décomposition de la note {notationNote} / 20
              </span>
            </div>
            <div className="notation-body">
              <table className="not-table">
                <thead>
                  <tr>
                    <th>Critère</th>
                    <th className="r">Points</th>
                    <th aria-hidden="true"></th>
                  </tr>
                </thead>
                <tbody>
                  {notationRows.map((row, index) => (
                    <tr key={index}>
                      <td>{row.label}</td>
                      <td className="r">
                        <b>{row.points}</b> / {row.max}
                      </td>
                      <td>
                        <span className="nbar">
                          <i
                            style={{
                              width: `${(row.points / row.max) * 100}%`,
                            }}
                          ></i>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tbody>
                  <tr className="total">
                    <td>Note de crédibilité</td>
                    <td className="r">
                      <b>{notationNote}</b> / {NOTATION_TOTAL}
                    </td>
                    <td></td>
                  </tr>
                </tbody>
              </table>
              <p className="muted small">
                Décomposition indicative générée automatiquement pour la
                démonstration : elle sera préremplie par la due diligence
                du back-office Affaires (mode actif), puis figée par
                affaire.
              </p>
            </div>
            <div className="notation-foot">
              <span className="note">
                La note /20 et son détail restent modifiables à l&apos;édition
                de l&apos;affaire.
              </span>
              <button
                type="button"
                className="bo-btn small"
                onClick={() => setNotationNote(null)}
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {footer}
    </form>
  );
}
