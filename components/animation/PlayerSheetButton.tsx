"use client";

import { useRef } from "react";

import { euros } from "@/lib/format";

// Fiche joueur en pop-up (vue Joueurs BO-11, passe S10e, demande
// d'Olivier 01/12) : l'animateur doit voir qui joue, avec quel email,
// quel téléphone, la date d'entrée et le consentement pédagogique —
// sans quitter le tableau. Dialog natif HTML (fermeture par le
// bouton, la touche Échap ou le clic sur le fond).

export interface PlayerSheet {
  fullName: string;
  email: string;
  phone: string;
  createdAt: string;
  consentAt: string | null;
  statutLabel: string;
  cashCents: number;
  positionsLabel: string;
  sessionsJouees: number;
  alertes: string[];
}

function dateFr(iso: string): string {
  return new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date(iso));
}

export default function PlayerSheetButton({
  sheet,
}: {
  sheet: PlayerSheet;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  return (
    <>
      <button
        type="button"
        className="bo-btn small"
        onClick={() => dialogRef.current?.showModal()}
        title="Fiche du joueur"
      >
        Fiche
      </button>
      <dialog
        ref={dialogRef}
        className="sheet-dialog"
        onClick={(event) => {
          // Clic sur le fond (l'élément dialog lui-même) : fermer.
          if (event.target === dialogRef.current) {
            dialogRef.current?.close();
          }
        }}
      >
        <div className="sheet-head">
          <b>{sheet.fullName}</b>
          <span className="sheet-sub">mode simulation</span>
        </div>
        <div className="sheet-body">
          <dl className="sheet-kv">
            <dt>Email</dt>
            <dd>{sheet.email}</dd>
            <dt>Téléphone</dt>
            <dd>
              {sheet.phone ? sheet.phone : "à renseigner pour les SMS (mode actif)"}
            </dd>
            <dt>Entré dans le club</dt>
            <dd>{dateFr(sheet.createdAt)}</dd>
            <dt>Consentement pédagogique</dt>
            <dd>
              {sheet.consentAt ? `donné le ${dateFr(sheet.consentAt)}` : "absent"}
            </dd>
            <dt>Sessions jouées</dt>
            <dd>{sheet.sessionsJouees}</dd>
            <dt>Statut de saisie (étape en cours)</dt>
            <dd>{sheet.statutLabel}</dd>
            <dt>Trésorerie</dt>
            <dd>{euros(sheet.cashCents)}</dd>
            <dt>Positions</dt>
            <dd>{sheet.positionsLabel || "aucune"}</dd>
          </dl>
          {sheet.alertes.length > 0 ? (
            <p className="sheet-alertes">⚠ {sheet.alertes.join(" · ")}</p>
          ) : null}
          <div className="sheet-actions">
            <button
              type="button"
              className="bo-btn ghost small"
              onClick={() => dialogRef.current?.close()}
            >
              Fermer
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
