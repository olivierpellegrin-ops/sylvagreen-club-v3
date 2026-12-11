"use client";

import { useActionState } from "react";

import PendingButton from "@/components/PendingButton";
import type { MonClubEtat } from "./actions";

// Brique C10 (ANIM-1) : formulaire compact d'une action « Mon club »
// (intégrer / retirer / bloquer). L'action serveur est passée en
// prop (pattern Next : une server action est sérialisable vers un
// composant client), l'état de retour { ok, message } s'affiche à
// côté du bouton. Le champ motif ne s'affiche que pour le blocage
// (R-CLB-14 : blocage motivé).

const ETAT_INITIAL: MonClubEtat = { ok: true, message: "" };

export default function MonClubActionForm({
  action,
  hidden,
  label,
  motifRequis = false,
  confirmation,
  boutonClasse = "btn",
}: {
  action: (prev: MonClubEtat, formData: FormData) => Promise<MonClubEtat>;
  hidden: Record<string, string>;
  label: string;
  motifRequis?: boolean;
  confirmation?: string;
  boutonClasse?: string;
}) {
  const [etat, submit, pending] = useActionState(action, ETAT_INITIAL);

  return (
    <form
      action={submit}
      onSubmit={
        confirmation
          ? (e) => {
              if (!window.confirm(confirmation)) e.preventDefault();
            }
          : undefined
      }
    >
      {Object.entries(hidden).map(([nom, valeur]) => (
        <input key={nom} type="hidden" name={nom} value={valeur} />
      ))}
      {motifRequis ? (
        <input
          type="text"
          name="motif"
          placeholder="Motif du blocage (obligatoire)"
          maxLength={200}
          required
        />
      ) : null}
      <PendingButton className={boutonClasse} type="submit">
        {pending ? "..." : label}
      </PendingButton>
      {etat.message ? (
        <span className={etat.ok ? "muted small" : "error small"}>
          {etat.message}
        </span>
      ) : null}
    </form>
  );
}
