import Link from "next/link";
import type { Prisma } from "@prisma/client";

import { euros, percent } from "@/lib/format";
import { maxSubscribers } from "@/lib/engine/projection";

// Carte affaire du catalogue (maquette FO-1) : note de crédibilité,
// titre et badges, descriptif, jauge de souscription, TRI et risque.
// Brique S6 : « Prendre position » ouvre la fiche affaire (FO-2), qui
// mène à l'écran d'ordre (FO-3) — trois clics au total.

type DealWithCount = Prisma.DealGetPayload<{
  include: { _count: { select: { positions: true } } };
}>;

const TYPE_LABELS: Record<string, { label: string; badgeClass: string }> = {
  CREDIT_BAIL: { label: "Crédit-bail", badgeClass: "b-cb" },
  CAPITAL: { label: "Capital", badgeClass: "b-cap" },
  PRET_PARTICIPATIF: { label: "Prêt participatif", badgeClass: "b-cap" },
};

export default function DealCard({
  deal,
  positionTaken = false,
  isNew = false,
  souscritCents = null,
  complete = false,
}: {
  deal: DealWithCount;
  positionTaken?: boolean;
  // Affaire apparue au catalogue au jalon courant (spec §3.3 :
  // l'apparition d'une nouvelle affaire est annoncée au groupe).
  isNew?: boolean;
  // Cumul des souscriptions en euros (règle S10a) : présent quand la
  // page fournit les positions ; sinon retombe sur le décompte des
  // positions (une position = une tranche de 10 %).
  souscritCents?: number | null;
  // Affaire COMPLÈTE par le cumul (correctif 03/12) : remplie à
  // 100 % à l'epsilon d'arrondi près, même si son statut est resté
  // OPEN pour quelques centimes de dérive — elle s'affiche comme
  // une fermée (grisée, « Affaire close — voir la fiche »), plus
  // aucun état « mi-actif » ni bouton « Prendre position ».
  complete?: boolean;
}) {
  const type = TYPE_LABELS[deal.type] ?? {
    label: deal.type,
    badgeClass: "b-cap",
  };

  // Complétion de l'affaire en pourcentage du montant cible (S10a) :
  // cumul des souscriptions, une tranche de 10 % par défaut.
  const maxSubs = maxSubscribers(
    deal.targetAmountCents,
    deal.partPerSubscriberCents
  );
  const subscribers = deal._count.positions;
  const souscrit =
    souscritCents !== null && souscritCents !== undefined
      ? souscritCents
      : subscribers * deal.partPerSubscriberCents;
  const ratio =
    deal.targetAmountCents > 0
      ? Math.min(100, Math.round((souscrit / deal.targetAmountCents) * 100))
      : 0;
  const full = ratio >= 100;

  const closed =
    deal.status === "CLOSED" ||
    deal.status === "SCENARIO_RUNNING" ||
    complete;

  return (
    <article className={closed ? "deal closed" : "deal"}>
      <div className="note">{deal.credibilityNote}</div>
      <div>
        <div className="t">
          {deal.name}
          <span className={`badge ${type.badgeClass}`}>{type.label}</span>
          {isNew && deal.status === "OPEN" && !complete ? (
            <span className="badge b-new">Nouveauté</span>
          ) : null}
          {deal.isCoupDeCoeur ? (
            <span className="badge b-coup">★ Coup de cœur</span>
          ) : null}
        </div>
        <div className="s">
          {deal.beneficiary}. {deal.activityDescription}{" "}
          {deal.assetDescription}
        </div>
        <div className="meta">
          Part par souscripteur : {euros(deal.partPerSubscriberCents)} ·
          durée {deal.durationMonths} mois
        </div>
      </div>
      <div className="deal-jauge">
        <div className="jw">
          Souscription : <b>{ratio} %</b>
        </div>
        <div className={full ? "jauge full" : "jauge"}>
          <i style={{ width: `${ratio}%` }} />
        </div>
        <div className="meta" style={{ marginTop: "5px" }}>
          TRI visé {percent(deal.expectedTriPercent)} · risque{" "}
          {deal.riskProfile}
        </div>
      </div>
      <div className="deal-actions" style={{ textAlign: "right" }}>
        {complete || deal.status === "CLOSED" ? (
          <Link className="deal-closed-btn" href={`/affaires/${deal.id}`}>
            Affaire close · voir la fiche
          </Link>
        ) : deal.status === "SCENARIO_RUNNING" ? (
          <Link className="deal-closed-btn" href={`/affaires/${deal.id}`}>
            Scénario en cours · voir la fiche
          </Link>
        ) : deal.status === "OPEN" ? (
          positionTaken ? (
            <Link className="deal-taken" href={`/affaires/${deal.id}`}>
              ✓ Position prise · voir la fiche
            </Link>
          ) : (
            <Link className="pbtn" href={`/affaires/${deal.id}`}>
              Prendre position
            </Link>
          )
        ) : (
          <span className="deal-closed-label">
            Programmée · étape T{deal.appearAtStep}
          </span>
        )}
      </div>
    </article>
  );
}
