import type { PlayerSignal } from "@/lib/animation";

// Barre de signaux du club (maquette BO-8) : une tuile par joueur,
// couleur du statut de saisie au jalon courant. Partagée entre le
// cockpit animateur et l'écran projetable (variante « big » pour la
// projection au groupe).

export default function SignalsGrid({
  signals,
  big = false,
}: {
  signals: PlayerSignal[];
  big?: boolean;
}) {
  return (
    <div className={big ? "sig-grid sig-big" : "sig-grid"}>
      {signals.map((signal) => (
        <div
          key={signal.membershipId}
          className={`sig ${signal.signalClass}`}
        >
          <span className="sig-name">{signal.firstName}</span>
          <span className="sig-status">{signal.statusLabel}</span>
          {signal.detail ? (
            <span className="sig-detail">{signal.detail}</span>
          ) : null}
        </div>
      ))}
    </div>
  );
}
