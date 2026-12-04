import Link from "next/link";
import { redirect } from "next/navigation";

import { prisma } from "@/lib/db";
import { euros } from "@/lib/format";
import {
  SUBSCRIPTION_EPSILON_CENTS,
  dealProjection,
  debitedSubscriptionCents,
  estComplete,
  panierCountOf,
  provisionalAvailableCents,
  stepStartedAtOf,
  stepStatusOf,
} from "@/lib/orders";
import {
  currentStepOf,
  playerStepOf,
  requirePlayer,
} from "@/lib/player";

import PlayerShell from "@/components/player/PlayerShell";
import StepBand from "@/components/player/StepBand";
import PartChoice, { type PartOption } from "@/components/player/PartChoice";

// Écran FO-3 : passation d'ordre — choisir l'affaire, sa part en
// pourcentage (règle S10a, 01/12 : tranches de 10 %, de 10 % à 100 %
// de l'affaire), confirmer. Le récapitulatif du montage est calculé par
// le moteur de simulation sur l'échéancier courant (événements révélés
// uniquement) — les valeurs affichées et le journal de trésorerie
// viennent du même calcul (spec §6.4).

const TYPE_LABELS: Record<string, { label: string; badgeClass: string }> = {
  CREDIT_BAIL: { label: "Crédit-bail", badgeClass: "b-cb" },
  CAPITAL: { label: "Capital", badgeClass: "b-cap" },
  PRET_PARTICIPATIF: { label: "Prêt participatif", badgeClass: "b-cap" },
};

export default async function OrderPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { user, membership } = await requirePlayer();

  const currentStep = currentStepOf(membership);
  const duration = membership.session.stepDurationMonths;
  const stepStatus = stepStatusOf(membership.session.sessionSteps, currentStep);
  const stepOpen = stepStatus === "OPEN";

  const deal = await prisma.deal.findUnique({
    where: { id },
    include: { scheduleEntries: true, events: true, positions: true },
  });

  // Jeton de saisie (S6d) : positions validées ou étape passée =
  // saisie verrouillée, la passation d'ordre est fermée jusqu'à ce
  // que le joueur reprenne son jeton (« Éditer mes positions »).
  const playerStep = await playerStepOf(membership.id, currentStep);
  const locked = playerStep !== null && playerStep.status !== "PENDING";

  // Garde-fous : toute condition bloquante ramène à la fiche affaire,
  // qui affiche l'état réel (close, programmée, saisie verrouillée,
  // fenêtre de souscription fermée). Passe S10l : le joueur peut
  // - ÉDITER une position prise à l'étape COURANTE (S10g), même si
  //   l'affaire est close à 100 % : la baisser la rouvre ;
  // - FINIR une affaire d'une étape PRÉCÉDENTE encore ouverte en
  //   AUGMENTANT sa position (il ne paie que le complément) ;
  // - prendre une part neuve sur une affaire ouverte ;
  // une affaire clôturée de force par l'animateur n'est plus
  // souscriptible (une position d'une étape précédente y est engagée
  // définitivement : redirection fiche).
  const ownPosition =
    deal !== null && deal.sessionId === membership.sessionId
      ? deal.positions.find(
          (position) => position.membershipId === membership.id
        ) ?? null
      : null;
  const editing = ownPosition !== null && ownPosition.takenAtStep === currentStep;
  const finishing =
    ownPosition !== null &&
    currentStep !== null &&
    ownPosition.takenAtStep < currentStep;
  // Correctif 03/12 : une affaire close PAR REMPLISSAGE (à 100 %, pas
  // une clôture forcée par l'animateur) reste AJUSTABLE par le joueur
  // qui vient de la compléter, tant que l'étape n'est pas validée —
  // sans ça il est coincé (plus de croissance car close, plus de
  // baisse car « engagée »). La baisse rouvre l'affaire.
  const souscritTotalCents = deal
    ? deal.positions.reduce((sum, position) => sum + position.investedCents, 0)
    : 0;
  // Correctif 03/12 (retour d'Olivier) : la complétude se juge sur le
  // CUMUL des souscriptions, à l'epsilon d'arrondi près — PAS sur le
  // seul statut. Une affaire remplie peut rester OPEN pour quelques
  // centimes de dérive des projections : elle est complète quand
  // même (100 % au catalogue, plus aucune tranche disponible), le
  // porteur d'une position l'AJUSTE, personne d'autre n'y entre.
  const complete =
    deal !== null && estComplete(souscritTotalCents, deal.targetAmountCents);
  const fermeeParRemplissage =
    deal !== null &&
    complete &&
    (deal.status === "OPEN" || deal.status === "CLOSED");

  if (
    !deal ||
    deal.sessionId !== membership.sessionId ||
    deal.status === "PROGRAMMED" ||
    deal.status === "SCENARIO_RUNNING" ||
    (!editing && !finishing && deal.status !== "OPEN") ||
    (!editing && finishing && deal.status !== "OPEN" && !fermeeParRemplissage) ||
    // Affaire clôturée DE FORCE par l'animateur (fermée sous 100 %) :
    // aucune édition, les positions gardent leurs droits.
    (editing &&
      deal.status === "CLOSED" &&
      !estComplete(
        deal.positions.reduce(
          (sum, position) => sum + position.investedCents,
          0
        ),
        deal.targetAmountCents
      )) ||
    // Affaire COMPLÈTE par le cumul (correctif 03/12, retour
    // d'Olivier) : remplie à 100 % à l'epsilon près, plus AUCUNE
    // tranche ne passe. Un joueur SANS position n'a rien à faire
    // ici — l'écran mort « Confirmer ma position (10 %) » avec
    // toutes les tranches désactivées disparaît : retour fiche.
    (!editing &&
      !finishing &&
      ownPosition === null &&
      deal.partPerSubscriberCents >
        deal.targetAmountCents -
          souscritTotalCents +
          SUBSCRIPTION_EPSILON_CENTS) ||
    currentStep === null ||
    !stepOpen ||
    locked ||
    deal.appearAtStep > currentStep ||
    (ownPosition !== null && !editing && !finishing)
  ) {
    if (!deal || deal.sessionId !== membership.sessionId) {
      redirect("/");
    }
    redirect(`/affaires/${id}`);
  }

  // Projection sur le calendrier RÉEL de la position : une finition
  // d'affaire d'une étape précédente reste ancrée à son jalon de prise
  // d'origine (mêmes chiffres que le journal) ; une prise neuve ou une
  // édition projette depuis le jalon courant.
  const projectionStep = finishing ? ownPosition!.takenAtStep : currentStep;
  const projection = dealProjection(
    deal,
    deal.scheduleEntries,
    deal.events,
    duration,
    projectionStep
  );
  if (projection.summary.subscriptionCents <= 0) {
    // Acomptes déjà échus : l'affaire n'est plus souscriptible.
    redirect(`/affaires/${id}`);
  }

  // Enveloppe : trésorerie provisoire (toute souscription encore due
  // est déjà soustraite), PLUS la part encore ouverte de la position
  // visée — le joueur ne paie jamais deux fois ce qu'il a déjà versé
  // (journal, passe S10l) : en finition d'affaire, il ne paie que le
  // complément.
  const debited = ownPosition
    ? await debitedSubscriptionCents(membership.id, deal.id)
    : 0;
  // Règle 03/12 (Olivier, « ajuster à 0 % ») : la position se
  // décompose en SOUSSCRIPTION ACQUISE (déjà validée au journal :
  // contrat signé, acomptes versés, intouchable) et COMPLÉMENT non
  // validé (posé à l'étape courante, ajustable de 0 % à son montant).
  const ajustement = finishing && fermeeParRemplissage;
  const lockedCents = Math.min(debited, ownPosition?.investedCents ?? 0);
  const deltaCents = Math.max(
    0,
    (ownPosition?.investedCents ?? 0) - debited
  );
  const lockedPct =
    deal.targetAmountCents > 0
      ? Math.round((lockedCents / deal.targetAmountCents) * 100)
      : 0;
  const deltaPct =
    deal.targetAmountCents > 0
      ? Math.round((deltaCents / deal.targetAmountCents) * 100)
      : 0;
  const available =
    (await provisionalAvailableCents(
      membership.id,
      membership.cashCents
    )) +
    (ownPosition !== null
      ? Math.max(0, ownPosition.investedCents - debited)
      : 0);

  const panierCount = await panierCountOf(
    membership.id,
    currentStep,
    stepStartedAtOf(membership.session, currentStep)
  );

  // Règle S10a : part en pourcentage de l'affaire, par tranches de 10.
  // Cumul des souscriptions existantes → pourcentage restant ; les
  // tranches au-delà sont désactivées. En édition (S10g), la part
  // actuelle du joueur est rendue au cumul restant : il peut la
  // remonter ou la baisser tant que les autres joueurs ne sont pas
  // empiétés. En finition d'affaire d'une étape précédente (S10l),
  // seules les tranches SUPÉRIEURES à sa position actuelle sont
  // ouvertes : une position engagée ne peut que croître. Une
  // projection par tranche est calculée par le moteur sur le calendrier
  // réel de la position (mêmes chiffres que le journal, spec §6.4).
  const souscritCents =
    deal.positions.reduce(
      (sum, position) => sum + position.investedCents,
      0
    ) - (ownPosition?.investedCents ?? 0);
  const remainingCents = Math.max(0, deal.targetAmountCents - souscritCents);
  const souscritPct =
    deal.targetAmountCents > 0
      ? Math.min(100, Math.round((souscritCents / deal.targetAmountCents) * 100))
      : 0;
  const remainingPct = 100 - souscritPct;
  const currentPct =
    ownPosition !== null && deal.targetAmountCents > 0
      ? Math.round((ownPosition.investedCents / deal.targetAmountCents) * 100)
      : null;

  // En AJUSTEMENT (règle 03/12) : les tranches représentent le
  // COMPLÉMENT non validé — la souscription acquise est conservée en
  // plus de la tranche choisie, et seules les tranches inférieures ou
  // égales au complément actuel sont offertes (aucune présélection :
  // 0 % par défaut = tout libérer). L'option 0 % est projetée par le
  // moteur sur la part acquise exacte.
  const options: PartOption[] = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map(
    (pct) => {
      const deltaOptionCents = Math.round(
        (deal.targetAmountCents * pct) / 100
      );
      const shareCents = ajustement
        ? lockedCents + deltaOptionCents
        : deltaOptionCents;
      const { summary: optionSummary } = dealProjection(
        deal,
        deal.scheduleEntries,
        deal.events,
        duration,
        projectionStep,
        shareCents
      );
      return {
        pct,
        subscriptionCents: optionSummary.subscriptionCents,
        encaissementsCents: optionSummary.encaissementsCents,
        gainCents: optionSummary.gainCents,
        lastFlowMonth: optionSummary.lastFlowMonth,
        disabled: ajustement
          ? // En ajustement, jamais au-dessus du complément non
            // validé : la souscription acquise ne se re-négocie pas.
            deltaOptionCents > deltaCents + SUBSCRIPTION_EPSILON_CENTS
          : shareCents >
              remainingCents + SUBSCRIPTION_EPSILON_CENTS ||
            // « Ne peut que croître » uniquement sur une affaire
            // OUVERTE : close par remplissage, le joueur peut
            // redescendre (correctif 03/12).
            (finishing &&
              deal.status === "OPEN" &&
              currentPct !== null &&
              pct <= currentPct),
      };
    }
  );
  if (ajustement) {
    // Option 0 % (état par défaut de l'ajustement) : la position
    // retombe sur la souscription déjà validée, le complément est
    // intégralement libéré (l'affaire se rouvre si elle était close).
    const { summary: zeroSummary } = dealProjection(
      deal,
      deal.scheduleEntries,
      deal.events,
      duration,
      projectionStep,
      lockedCents
    );
    options.unshift({
      pct: 0,
      subscriptionCents: zeroSummary.subscriptionCents,
      encaissementsCents: zeroSummary.encaissementsCents,
      gainCents: zeroSummary.gainCents,
      lastFlowMonth: zeroSummary.lastFlowMonth,
      disabled: false,
    });
  }

  const souscriptionLabel = ajustement
    ? `Souscription validée ${lockedPct} % (acquise) · complément${
        deal.type === "CREDIT_BAIL"
          ? " d'acomptes (30/20/20/20/10)"
          : " de capital"
      }`
    : `${remainingPct < 100 ? `Reste ${remainingPct} % · ` : ""}` +
      `souscription${
        deal.type === "CREDIT_BAIL"
          ? " d'acomptes (30/20/20/20/10)"
          : " de capital"
      }`;

  const type = TYPE_LABELS[deal.type] ?? {
    label: deal.type,
    badgeClass: "b-cap",
  };
  const subtitle =
    currentStep === null
      ? `Partie terminée · mode simulation`
      : `Étape ${currentStep + 1}/5 · mode simulation`;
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
        positionsCount={panierCount}
        stepFrozen={stepStatus !== null && stepStatus !== "OPEN"}
        confirmedAt={playerStep?.confirmedAt ?? null}
      />

      <div className="ordre-head">
        <div className="t">
          {deal.name}
          <span className={`badge ${type.badgeClass}`}>{type.label}</span>
          {deal.isCoupDeCoeur ? (
            <span className="badge b-coup">★ Coup de cœur</span>
          ) : null}
        </div>
        <div className="s">
          {type.label} · souscrit à {souscritPct} % par les autres
          joueurs · il reste {remainingPct} % à prendre · tranche de
          10 % = {euros(deal.partPerSubscriberCents)}
          {editing && currentPct !== null
            ? ` · votre position actuelle : ${currentPct} %`
            : ""}
          {finishing && currentPct !== null
            ? fermeeParRemplissage
              ? ` · souscription validée : ${lockedPct} % (acquise) · complément non validé : ${deltaPct} % à ajuster — 0 % le libère entièrement et rouvre l'affaire`
              : ` · position engagée à l'étape ${ownPosition!.takenAtStep + 1} (${currentPct} %) : augmentez-la pour finir l'affaire, vous ne payez que le complément`
            : ""}
        </div>
      </div>

      <PartChoice
        dealId={deal.id}
        options={options}
        souscriptionLabel={souscriptionLabel}
        availableCents={available}
        currentPct={currentPct}
        editing={editing}
        finishing={finishing}
        adjusting={ajustement}
        lockedPct={lockedPct}
        alreadyPaidCents={debited}
        bottomLinks={
          <>
            <Link key="retour-catalogue" className="pbtn ghost" href="/">
              ← Retour au catalogue
            </Link>
            <Link key="fiche-affaire" className="pbtn ghost" href={`/affaires/${deal.id}`}>
              Voir la fiche affaire
            </Link>
          </>
        }
      />

      <p className="ordre-note">
        Vous restez libre de retirer cette position tant que vous ne
        validez pas vos positions ; une fois validées, reprenez votre
        jeton avec « Éditer mes positions » dans le bandeau. À la
        validation de l&apos;étape par l&apos;animateur, vos positions
        sont gelées pour le calcul global.
      </p>
    </PlayerShell>
  );
}
