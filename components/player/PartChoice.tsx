"use client";

import type { ReactNode } from "react";
import { useState } from "react";

import { euros } from "@/lib/format";
import { takePositionAction } from "@/app/player-actions";
import PendingButton from "@/components/PendingButton";

// Écran FO-3 (règle S10a, Olivier 01/12) : le joueur choisit sa part
// de l'affaire par tranches de 10 % (10 % → 100 %, plusieurs joueurs
// peuvent se partager une affaire, un joueur peut la prendre entière).
// Dix boutons occupent toute la largeur du cadre ; le récapitulatif et
// la trésorerie après ordre se recalculent en direct côté client à
// partir des projections calculées par le moteur côté serveur (une
// par pourcentage) : les chiffres affichés viennent du même moteur que
// le journal de trésorerie (spec §6.4).

export interface PartOption {
  // Pourcentage choisi : 10, 20, … 100.
  pct: number;
  // Souscription correspondante (flux ACOMPTE du joueur).
  subscriptionCents: number;
  // Encaissements projetés (échéancier courant, événements révélés).
  encaissementsCents: number;
  // Gain net projeté.
  gainCents: number;
  // Mois absolu du dernier flux (sortie projetée), null si aucun.
  lastFlowMonth: number | null;
  // Pourcentage supérieur à ce qui reste à souscrire sur l'affaire.
  disabled: boolean;
}

export default function PartChoice({
  dealId,
  options,
  souscriptionLabel,
  availableCents,
  bottomLinks,
  currentPct = null,
  editing = false,
  finishing = false,
  adjusting = false,
  lockedPct = 0,
  alreadyPaidCents = 0,
}: {
  dealId: string;
  options: PartOption[];
  souscriptionLabel: string;
  availableCents: number;
  bottomLinks?: ReactNode;
  // Passe S10g : pourcentage de la position déjà prise (mode édition).
  currentPct?: number | null;
  editing?: boolean;
  // Passe S10l : finition d'une affaire d'une étape précédente — la
  // position est engagée, elle ne peut que croître, et le joueur ne
  // paie que le COMPLÉMENT de souscription.
  finishing?: boolean;
  // Correctif 03/12 : la finition porte sur une affaire close PAR
  // REMPLISSAGE à 100 % — le joueur AJUSTE sa part (à la hausse ou à
  // la baisse, qui rouvre l'affaire) tant que l'étape n'est pas
  // validée.
  adjusting?: boolean;
  // Règle 03/12 : pourcentage de la souscription ACQUISE (déjà
  // validée au journal) — en ajustement, la tranche choisie
  // s'ajoute à cette part acquise, jamais en dessous.
  lockedPct?: number;
  // Souscription déjà versée au journal pour cette position (0 pour
  // une prise neuve ou une édition du jalon courant).
  alreadyPaidCents?: number;
}) {
  const enabled = options.filter((option) => !option.disabled);
  // En édition, le pourcentage actuel du joueur est présélectionné ;
  // en AJUSTEMENT (règle 03/12), ON REPART DE ZÉRO : aucune tranche
  // présélectionnée, 0 % par défaut = libérer tout le complément non
  // validé ; en finition d'affaire, la première tranche SUPÉRIEURE à
  // sa part actuelle (les tranches inférieures sont interdites).
  const [selectedPct, setSelectedPct] = useState<number>(() => {
    // Règle 03/12 (Olivier, « ajuster à 0 % ») : en ajustement, ON
    // REPART DE ZÉRO — aucune tranche présélectionnée, le complément
    // non validé est par défaut libéré (0 %). Le joueur confirme
    // 0 % ou clique la part qu'il conserve.
    if (adjusting) {
      return 0;
    }
    if (
      editing &&
      currentPct !== null &&
      enabled.some((option) => option.pct === currentPct)
    ) {
      return currentPct;
    }
    return enabled.length > 0 ? enabled[0].pct : 10;
  });
  const selected =
    options.find((option) => option.pct === selectedPct) ?? options[0];

  // Complément dû : souscription de la part choisie MOINS ce qui est
  // déjà au journal (acomptes versés aux étapes précédentes).
  const complementCents =
    selected.subscriptionCents - Math.max(0, alreadyPaidCents);
  const remainingAfterOrder = availableCents - complementCents;
  const insufficient = remainingAfterOrder < 0;
  const sortieAnnees =
    selected.lastFlowMonth !== null
      ? Math.round((selected.lastFlowMonth / 12) * 10) / 10
      : null;

  return (
    <>
      <div className="card">
        <h3 className="card-t">
          {editing
            ? "Modifier ma part"
            : adjusting
              ? "Ajuster ma part"
              : finishing
                ? "Compléter ma part"
                : "Ma part de l'acompte"}
        </h3>
        <div className="part-pct">
          {options
            .filter((option) => option.pct > 0)
            .map((option) => (
              <button
                key={option.pct}
                type="button"
                className={`pct-btn${
                  option.pct === selectedPct ? " on" : ""
                }`}
                disabled={option.disabled}
                onClick={() =>
                  // En ajustement, re-cliquer la tranche sélectionnée
                  // la désélectionne : retour à 0 % (tout libérer).
                  adjusting && option.pct === selectedPct
                    ? setSelectedPct(0)
                    : setSelectedPct(option.pct)
                }
              >
                {option.pct} %
              </button>
            ))}
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>
          {adjusting ? (
            <>
              Votre souscription déjà validée est acquise : elle ne
              peut pas être réduite. Ajustez votre complément non
              validé : sélectionnez la part à conserver — rien de
              sélectionné = 0 %, le complément est entièrement
              libéré et l&apos;affaire se rouvre aux autres joueurs.
            </>
          ) : (
            <>
              Vous choisissez votre part de l&apos;affaire par tranches de
              10 % : un joueur peut prendre de 10 % à 100 % de
              l&apos;acompte, et plusieurs joueurs se partagent
              l&apos;affaire jusqu&apos;à sa complétion à 100 % (elle
              devient alors close).
            </>
          )}
        </p>
      </div>

      <div className="card ordre-recap">
        <h3 className="card-t">Récapitulatif avant confirmation</h3>
        <table className="kv-table">
          <tbody>
            <tr>
              <td>
                {alreadyPaidCents > 0
                  ? `${souscriptionLabel} — dont déjà versé ${euros(Math.max(0, alreadyPaidCents), 2)}`
                  : souscriptionLabel}
              </td>
              <td className="r">
                <b>{euros(selected.subscriptionCents, 2)}</b>
              </td>
            </tr>
            {alreadyPaidCents > 0 ? (
              <tr>
                <td>
                  <b>Complément à verser</b>
                </td>
                <td className="r">
                  <b>{euros(complementCents, 2)}</b>
                </td>
              </tr>
            ) : null}
            <tr>
              <td>
                {adjusting
                  ? "Part de l'affaire (après ajustement)"
                  : "Part de l'affaire"}
              </td>
              <td className="r">
                <b>
                  {adjusting ? lockedPct + selectedPct : selectedPct} %
                </b>
              </td>
            </tr>
            <tr>
              <td>Encaissements projetés (échéancier courant)</td>
              <td className="r">{euros(selected.encaissementsCents, 2)}</td>
            </tr>
            <tr>
              <td>Gain projeté net</td>
              <td className="r">
                <b className="up">{euros(selected.gainCents, 2)}</b>
              </td>
            </tr>
            <tr>
              <td>Ma trésorerie après ordre (provisoire)</td>
              <td className="r">
                <b>{euros(Math.max(0, remainingAfterOrder), 2)}</b>
              </td>
            </tr>
            <tr>
              <td>Sortie projetée</td>
              <td className="r">
                {selected.lastFlowMonth !== null && sortieAnnees !== null
                  ? `mois ${selected.lastFlowMonth} de la simulation (≈ ${sortieAnnees} ans)`
                  : "—"}
              </td>
            </tr>
          </tbody>
        </table>
        <p className="ordre-note">
          Projection calculée par le moteur de simulation sur l&apos;échéancier
          courant : les aléas non révélés peuvent la modifier.
        </p>
      </div>

      {insufficient ? (
        <div className="warn">
          <b>Trésorerie insuffisante.</b>{" "}
          {alreadyPaidCents > 0
            ? `Ce complément exige ${euros(complementCents, 2)} (souscription ${euros(selected.subscriptionCents, 2)} moins les ${euros(Math.max(0, alreadyPaidCents), 2)} déjà versés)`
            : `Cette part exige ${euros(selected.subscriptionCents, 2)} de souscription`}
          , votre enveloppe disponible à cette étape est de{" "}
          {euros(availableCents, 2)}. Choisissez un pourcentage plus
          faible, retirez une position du panier, ou choisissez une
          autre affaire.
        </div>
      ) : null}

      <div className="ordre-final">
        <form action={takePositionAction} suppressHydrationWarning>
          <input type="hidden" name="dealId" value={dealId} />
          <input type="hidden" name="percentage" value={selectedPct} />
          <input type="hidden" name="redirectTo" value="/" />
          <PendingButton type="submit" className="pbtn big" disabled={insufficient}>
            {editing
              ? "Modifier ma position"
              : adjusting
                ? "Ajuster ma position"
                : finishing
                  ? "Compléter ma position"
                  : "Confirmer ma position"}
            ({selectedPct} %)
          </PendingButton>
        </form>
        {bottomLinks}
      </div>
    </>
  );
}
