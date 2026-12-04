import { removePositionAction } from "@/app/player-actions";

import { euros } from "@/lib/format";
import PendingButton from "@/components/PendingButton";

// Panier de l'étape (brique S6, spec §4.1 « panier multi-positions ») :
// positions prises au jalon courant. Jeton de saisie (S6d) : les
// retraits ne sont possibles que tant que le joueur détient son
// jeton ; après « Valider mes positions », le panier est figé
// jusqu'à « Éditer mes positions » dans le bandeau. Passe S10n : un
// COMPLÉMENT posé au jalon courant sur une affaire d'un jalon
// antérieur compte pour une position du panier — il est listé
// « complément » et ne peut pas être retiré (position engagée).

export interface PanierRow {
  dealId: string;
  dealName: string;
  typeLabel: string;
  investedCents: number;
  // Ligne « complément » : position d'un jalon antérieur complétée
  // au jalon courant (engagée, ni retirable ni modifiable à la
  // baisse).
  complement?: boolean;
}

export default function Panier({
  positions,
  editable,
  lockedNote,
}: {
  positions: PanierRow[];
  editable: boolean;
  lockedNote?: string | null;
}) {
  return (
    <section className="card">
      <h2 className="card-t">Mon panier — étape en cours</h2>
      {positions.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Aucune position saisie pour cette étape. Vous pouvez investir,
          ou déclarer « Je passe cette étape ».
        </p>
      ) : (
        <>
          {!editable && lockedNote ? (
            <p className="muted small" style={{ marginBottom: "10px" }}>
              {lockedNote}
            </p>
          ) : null}
          {positions.map((position) => (
            <div className="panier-row" key={position.dealId}>
              <span className="pr-name">{position.dealName}</span>
              <span className="badge b-cap">{position.typeLabel}</span>
              {position.complement ? (
                <span className="badge b-coup">Complément</span>
              ) : null}
              <span className="pr-invested">
                {position.complement
                  ? `${euros(position.investedCents)} après complément`
                  : `${euros(position.investedCents)} engagés`}
              </span>
              {editable && !position.complement ? (
                <form action={removePositionAction} suppressHydrationWarning>
                  <input type="hidden" name="dealId" value={position.dealId} />
                  <PendingButton type="submit" className="pbtn ghost tiny">
                    Retirer
                  </PendingButton>
                </form>
              ) : null}
            </div>
          ))}
        </>
      )}
    </section>
  );
}
