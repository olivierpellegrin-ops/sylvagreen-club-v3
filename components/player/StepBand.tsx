import PendingButton from "@/components/PendingButton";
import {
  confirmStepAction,
  passStepAction,
  unlockStepAction,
} from "@/app/player-actions";

// Bandeau d'étapes T0 -> T4 + résolution (maquettes FO-1 / FO-4,
// barrière à deux niveaux, spec §3.2 bis) : statut de chaque jalon de
// session et bouton unique d'état du joueur — « Valider mes
// positions » quand la saisie est en cours, « Éditer mes positions »
// une fois confirmé (reprise du jeton de saisie : le joueur repasse
// « en cours » et devra re-valider pour rendre le jeton), « Je passe
// cette étape » en action secondaire. Le bouton se fige quand
// l'étape passe en calcul.

export interface StepBandProps {
  steps: ReadonlyArray<{ step: number; status: string }>;
  currentStep: number | null;
  playerStatus: "PENDING" | "CONFIRMED" | "PASSED" | null;
  positionsCount: number;
  // Jalon courant figé (calcul en cours) : saisie et éditions bloquées.
  stepFrozen?: boolean;
  // Horodatage de la dernière confirmation du joueur sur l'étape.
  confirmedAt?: Date | null;
}

const timeFormatter = new Intl.DateTimeFormat("fr-FR", {
  hour: "2-digit",
  minute: "2-digit",
});

export default function StepBand({
  steps,
  currentStep,
  playerStatus,
  positionsCount,
  stepFrozen = false,
  confirmedAt = null,
}: StepBandProps) {
  const ordered = steps.slice().sort((a, b) => a.step - b.step);

  return (
    <div className="stepband">
      {ordered.map((step, index) => (
        <span key={step.step}>
          {index > 0 ? <span className="sep">›</span> : null}{" "}
          {step.status === "CLOSED" ? (
            <span className="sb done">T{step.step} ✓</span>
          ) : step.step === currentStep ? (
            <span className="sb cur">T{step.step} · en cours</span>
          ) : (
            <span className="sb">T{step.step}</span>
          )}{" "}
        </span>
      ))}
      <span className="sep">›</span>{" "}
      <span className="sb reso">5 → 10 ans</span>
      <div className="me">
        {currentStep === null ? (
          <small>Partie terminée</small>
        ) : stepFrozen ? (
          <small>Étape en calcul — positions figées</small>
        ) : playerStatus === "CONFIRMED" ? (
          <>
            <small>
              Validé à {confirmedAt ? timeFormatter.format(confirmedAt) : "—"}
            </small>
            <form action={unlockStepAction} suppressHydrationWarning>
              <PendingButton type="submit" className="pbtn ghost">
                Éditer mes positions ({positionsCount})
              </PendingButton>
            </form>
          </>
        ) : playerStatus === "PASSED" ? (
          <>
            <small>étape passée</small>
            <form action={unlockStepAction} suppressHydrationWarning>
              <PendingButton type="submit" className="pbtn ghost">
                Reprendre mes positions
              </PendingButton>
            </form>
          </>
        ) : (
          <>
            <form action={confirmStepAction} suppressHydrationWarning>
              <PendingButton type="submit" className="pbtn">
                Valider mes positions ({positionsCount})
              </PendingButton>
            </form>
            <form action={passStepAction} suppressHydrationWarning>
              <PendingButton type="submit" className="pbtn ghost">
                Je passe cette étape
              </PendingButton>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
