"use client";

import { useActionState } from "react";

import PendingButton from "@/components/PendingButton";
import { activerCodeClubAction } from "@/app/vitrine/actions";

// Brique C10 : encadré « J'ai un code d'activation de club » sur la
// vitrine — le joueur saisit le code à 6 caractères fourni par son
// animateur ; la décision (R-CLB-13) et la traçabilité (R-CLB-12)
// sont côté serveur, ici seul le retour s'affiche.

const ETAT_INITIAL = { ok: true, message: "" };

export default function ActiverClubForm() {
  const [etat, submit, pending] = useActionState(
    activerCodeClubAction,
    ETAT_INITIAL,
  );

  return (
    <div className="activer-club">
      <p className="hero-sub" style={{ margin: "0 0 4px" }}>
        <b>J&apos;ai un code d&apos;activation de club</b> — saisissez les
        6 caractères fournis par votre animateur pour rejoindre votre
        club (R-CLB-13 : clubs de votre département ou clubs qui vous
        ont invité).
      </p>
      <form action={submit}>
        <label className="field" htmlFor="code-activation">
          Code d&apos;activation
          <input
            id="code-activation"
            name="code"
            type="text"
            maxLength={6}
            placeholder="AB12CD"
            autoCapitalize="characters"
            autoComplete="one-time-code"
            style={{ textTransform: "uppercase", letterSpacing: 2 }}
            required
          />
        </label>
        <PendingButton className="btn btn-primary" type="submit">
          {pending ? "Activation..." : "Activer mon code"}
        </PendingButton>
        {etat.message ? (
          <p className={"retour " + (etat.ok ? "ok" : "ko")}>{etat.message}</p>
        ) : null}
      </form>
    </div>
  );
}
