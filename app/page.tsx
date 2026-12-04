import { prisma } from "@/lib/db";
import { currentStepOf, playerStepOf, requirePlayer } from "@/lib/player";
import {
  estComplete,
  panierComplementsOf,
  provisionalAvailableCents,
  stepStartedAtOf,
  stepStatusOf,
} from "@/lib/orders";
import { euros } from "@/lib/format";
import {
  gainsEncaissesCents,
  gainsPotentielsCents,
} from "@/lib/simulation";

import Chrono from "@/components/player/Chrono";
import DealCard from "@/components/player/DealCard";
import Panier from "@/components/player/Panier";
import PlayerShell from "@/components/player/PlayerShell";
import StepBand from "@/components/player/StepBand";

// Écran FO-1 (maquette) : catalogue des affaires de l'étape courante.
// Brique S6 : le panier de l'étape et le bouton unique du bandeau
// sont actifs — prise et retrait de position, confirmation (« prêt »
// pour la barrière du club), « Je passe », édition après validation.

const TYPE_LABELS: Record<string, string> = {
  CREDIT_BAIL: "Crédit-bail",
  CAPITAL: "Capital",
  PRET_PARTICIPATIF: "Prêt participatif",
};

export default async function CataloguePage() {
  const { user, membership } = await requirePlayer();

  const currentStep = currentStepOf(membership);
  const stepStatus = stepStatusOf(
    membership.session.sessionSteps,
    currentStep
  );
  const stepFrozen = stepStatus !== null && stepStatus !== "OPEN";
  const stepOpen = stepStatus === "OPEN";

  const playerStep = await playerStepOf(membership.id, currentStep);

  // Jeton de saisie (S6d) : PENDING/null = saisie ouverte ;
  // CONFIRMED/PASSED = jeton remis à l'animateur, panier figé
  // jusqu'à « Éditer mes positions » / « Reprendre mes positions ».
  const saisieOuverte =
    stepOpen &&
    (playerStep === null || playerStep.status === "PENDING");
  const lockedNote = !stepOpen
    ? "Étape en calcul : la saisie est fermée."
    : playerStep?.status === "CONFIRMED"
      ? "Positions validées : « Éditer mes positions » dans le bandeau pour les reprendre."
      : playerStep?.status === "PASSED"
        ? "« Reprendre mes positions » dans le bandeau pour investir."
        : null;

  // Panier : positions prises au jalon courant, éditables tant que
  // le jalon est ouvert ET que le joueur détient son jeton de saisie.
  // Passe S10n : les COMPLÉMENTS posés au jalon courant sur des
  // positions d'un jalon antérieur comptent aussi dans le panier
  // (une complétion de 10 % = 10 % de plus dans le panier, pas
  // zéro) — compteur du bandeau et lignes du panier.
  const stepStart = stepStartedAtOf(membership.session, currentStep ?? 0);
  const panier =
    currentStep === null
      ? []
      : await prisma.position.findMany({
          where: { membershipId: membership.id, takenAtStep: currentStep },
          include: { deal: true },
          orderBy: { confirmedAt: "asc" },
        });
  const panierComplements =
    currentStep === null
      ? []
      : await panierComplementsOf(
          membership.id,
          currentStep,
          stepStart
        );

  // Marque des cartes : affaires déjà souscrites par le joueur.
  const taken = await prisma.position.findMany({
    where: { membershipId: membership.id },
    select: { dealId: true },
  });
  const takenDealIds = new Set(taken.map((position) => position.dealId));

  const gainsEncaisses = await gainsEncaissesCents(
    membership.id,
    currentStep,
    membership.session.stepDurationMonths
  );
  const gainsPotentiels = await gainsPotentielsCents(
    membership.id,
    currentStep,
    membership.session.stepDurationMonths
  );

  // Trésorerie réelle (passe S10d/S10l) : l'enveloppe MOINS toute
  // souscription encore due (engagée mais pas encore débitée par le
  // journal). Si le joueur a pris 7 200 € + 50 000 €, il doit voir
  // 142 800 €, pas 200 000 €.
  const tresoDispo = await provisionalAvailableCents(
    membership.id,
    membership.cashCents
  );

  // Catalogue : affaires apparues à l'étape courante. Le TRI métier
  // (par niveau de souscription, Olivier 03/12) est fait ci-dessous
  // en mémoire ; l'orderBy de la requête ne sert plus que de base
  // stable.
  // Passe S10s (Olivier 02/12) : en fin de partie, TOUTES les
  // affaires apparues restent au catalogue (trace complète de la
  // simulation, y compris les affaires entrées à un jalon
  // ultérieur) — l'ancien `lte: currentStep ?? 0` ne gardait que
  // les affaires du départ et faisait disparaître les autres dès la
  // résolution. Les PROGRAMMED jamais apparues restent masquées.
  const deals = await prisma.deal.findMany({
    where: {
      sessionId: membership.sessionId,
      ...(currentStep === null
        ? { status: { not: "PROGRAMMED" } }
        : { appearAtStep: { lte: currentStep } }),
    },
    orderBy: [{ credibilityNote: "desc" }, { name: "asc" }],
    include: {
      _count: { select: { positions: true } },
      positions: { select: { investedCents: true } },
    },
  });

  // Tri du catalogue (Olivier, 03/12) : FAVORISER LA SOUSCRIPTION,
  // pas l'ordre d'apparition. Une affaire peu souscrite remonte en
  // haut du conteneur pour être fermée plus vite qu'une affaire
  // presque finie. Règle :
  //   1. les affaires OUVERTES d'abord, par pourcentage souscrit
  //      CROISSANT (30 % avant 60 %) ;
  //   2. à pourcentage identique, par date d'apparition (la plus
  //      ancienne d'abord : elle est ouverte depuis plus longtemps) ;
  //   3. les affaires FERMÉES sous les ouvertes, de la fermeture la
  //      plus RÉCENTE en haut à la plus VIEILLE tout en bas du
  //      scroller (updatedAt = date de fermeture : rien ne met à
  //      jour une affaire close, une réouverture repasse le statut
  //      OPEN et re-sort l'affaire du groupe fermé).
  // Correctif 03/12 (retour d'Olivier) : une affaire COMPLÈTE par le
  // cumul (100 % à l'epsilon d'arrondi près, même si son statut est
  // resté OPEN pour quelques centimes de dérive des projections)
  // est traitée EXACTEMENT comme une fermée : grisée, « Affaire
  // close — voir la fiche », et triée dans le groupe des fermées —
  // plus d'état « mi-actif » à 100 % au catalogue.
  const souscritCentsOf = (deal: (typeof deals)[number]) =>
    deal.positions.reduce((sum, position) => sum + position.investedCents, 0);
  const catalogue = [...deals].sort((a, b) => {
    const aClosed =
      a.status === "CLOSED" ||
      estComplete(souscritCentsOf(a), a.targetAmountCents);
    const bClosed =
      b.status === "CLOSED" ||
      estComplete(souscritCentsOf(b), b.targetAmountCents);
    if (aClosed !== bClosed) {
      return aClosed ? 1 : -1;
    }
    if (aClosed && bClosed) {
      // Plus récemment fermée en haut, plus vieille en bas.
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    }
    // Ouvertes : pourcentage souscrit croissant, en produits croisés.
    const left = souscritCentsOf(a) * b.targetAmountCents;
    const right = souscritCentsOf(b) * a.targetAmountCents;
    if (left !== right) {
      return left - right;
    }
    // Égalité de souscription : date d'apparition (la plus ancienne
    // d'abord), puis création, puis nom (stabilité totale).
    if (a.appearAtStep !== b.appearAtStep) {
      return a.appearAtStep - b.appearAtStep;
    }
    if (a.createdAt.getTime() !== b.createdAt.getTime()) {
      return a.createdAt.getTime() - b.createdAt.getTime();
    }
    return a.name.localeCompare(b.name);
  });

  const subtitle =
    currentStep === null
      ? `Partie terminée · mode simulation`
      : `Étape ${currentStep + 1}/5 · mode simulation`;

  const deadline = membership.session.stepEndsAt?.toISOString() ?? null;
  const canAnimate = user.role === "ANIMATOR" || user.role === "ADMIN";

  return (
    <PlayerShell
      active="catalogue"
      userName={user.name ?? ""}
      subtitle={subtitle}
      canAnimate={canAnimate}
    >
      <StepBand
        steps={membership.session.sessionSteps}
        currentStep={currentStep}
        playerStatus={
          playerStep === null
            ? currentStep === null
              ? null
              : "PENDING"
            : playerStep.status
        }
        positionsCount={panier.length + panierComplements.length}
        stepFrozen={stepFrozen}
        confirmedAt={playerStep?.confirmedAt ?? null}
      />
      <div className="encadre">
        <b>Constituez votre panier</b> puis validez-le : votre confirmation
        signale « prêt » à l&apos;animateur (barrière du club). Vous restez
        libre d&apos;éditer vos positions et de reconfirmer jusqu&apos;à ce
        que l&apos;animateur valide l&apos;étape du club — vos positions sont
        alors gelées pour le calcul global.
      </div>
      <div className="fond-top">
        <div className="kpis">
          <div className="kpi">
            <div className="l">Ma trésorerie</div>
            <div className="v">{euros(tresoDispo)}</div>
            <div className="d neutral">
              {tresoDispo !== membership.cashCents
                ? "positions engagées déduites"
                : "réinvestissable"}
            </div>
          </div>
          <div className="kpi">
            <div className="l">Gains potentiels</div>
            <div className="v">{euros(gainsPotentiels)}</div>
            <div className="d neutral">nets du capital engagé</div>
          </div>
          <div className="kpi">
            <div className="l">Gains encaissés</div>
            <div className="v">{euros(gainsEncaisses)}</div>
            <div className={gainsEncaisses > 0 ? "d up" : "d neutral"}>
              recettes échues en entier, closing net de la souscription
            </div>
          </div>
        </div>
        {deadline ? <Chrono deadline={deadline} /> : null}
      </div>
      <Panier
        positions={[
          ...panier.map((position) => ({
            dealId: position.dealId,
            dealName: position.deal.name,
            typeLabel: TYPE_LABELS[position.deal.type] ?? position.deal.type,
            investedCents: position.investedCents,
          })),
          ...panierComplements.map((position) => ({
            dealId: position.dealId,
            dealName: position.deal.name,
            typeLabel: TYPE_LABELS[position.deal.type] ?? position.deal.type,
            investedCents: position.investedCents,
            complement: true,
          })),
        ]}
        editable={saisieOuverte}
        lockedNote={lockedNote}
      />
      {deals.length === 0 ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            Aucune affaire au catalogue pour cette étape.
          </p>
        </div>
      ) : (
        catalogue.map((deal) => (
          <DealCard
            key={deal.id}
            deal={deal}
            positionTaken={takenDealIds.has(deal.id)}
            isNew={currentStep !== null && deal.appearAtStep === currentStep}
            souscritCents={souscritCentsOf(deal)}
            complete={estComplete(souscritCentsOf(deal), deal.targetAmountCents)}
          />
        ))
      )}
    </PlayerShell>
  );
}
