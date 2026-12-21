import Link from "next/link";
import { redirect } from "next/navigation";

import { removePositionAction } from "@/app/player-actions";

import { prisma } from "@/lib/db";
import { euros, percent } from "@/lib/format";
import { timelineSegments } from "@/lib/engine/projection";
import { realIrrPercent } from "@/lib/engine/schedule";
import { dealProjection, estComplete, panierCountOf, stepStartedAtOf, stepStatusOf } from "@/lib/orders";
import {
  currentStepOf,
  playerStepOf,
  requirePlayer,
} from "@/lib/player";
import { toEngineEntry } from "@/lib/simulation";

import PlayerShell from "@/components/player/PlayerShell";
import StepBand from "@/components/player/StepBand";
import PendingButton from "@/components/PendingButton";

// Écran FO-2 (maquette) : fiche affaire et timeline d'évolution.
// Le « devis simplifié » du montage (bénéficiaire, équipement,
// montant, part, TRI) et le ruban de temps de l'affaire — chaque
// phase proportionnelle à sa durée, les jalons prenant leur statut
// au fil des étapes, les événements RÉVÉLÉS annotés en clair (les
// aléas non révélés ne décalent rien à l'écran : maîtrise du
// suspense). Brique S6 : prise et retrait de position.
// Brique 3 « Économie réelle » : la section « Apport à souscrire »
// du montage SPV réel n'apparaît que si l'affaire le porte (push
// BO Zoho chiffré barème Optim.) ; l'apport du bénéficiaire compte
// DANS l'apport (premier investisseur du club, arbitrage 17/12),
// le club ne souscrit que le reste.

const TYPE_LABELS: Record<string, { label: string; badgeClass: string }> = {
  CREDIT_BAIL: { label: "Crédit-bail", badgeClass: "b-cb" },
  CAPITAL: { label: "Capital", badgeClass: "b-cap" },
  PRET_PARTICIPATIF: { label: "Prêt participatif", badgeClass: "b-cap" },
};

const SEGMENT_LABELS: Record<string, string> = {
  ACOMPTE: "Acomptes · fabrication",
  AVANCEMENT: "Avancement",
  LOYER: "Loyers",
  VR: "Option de cession",
  SORTIE: "Sortie",
  DIVIDENDE: "Dividendes",
};

const EVENT_LABELS: Record<string, { label: string; badgeClass: string }> = {
  RETARD: { label: "Aléa retardant", badgeClass: "b-late" },
  DEFAUT: { label: "Défaut", badgeClass: "b-bad" },
  SINISTRE: { label: "Sinistre", badgeClass: "b-bad" },
  SUCCES: { label: "Succès", badgeClass: "b-ok" },
  SORTIE: { label: "Sortie", badgeClass: "b-ok" },
};

export default async function DealPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ refus?: string | string[]; reste?: string | string[] }>;
}) {
  const { id } = await params;
  const refusParams = await searchParams;
  const { user, membership } = await requirePlayer();

  const currentStep = currentStepOf(membership);
  const duration = membership.session.stepDurationMonths;
  const stepStatus = stepStatusOf(membership.session.sessionSteps, currentStep);
  const stepOpen = stepStatus === "OPEN";

  const deal = await prisma.deal.findUnique({
    where: { id },
    include: { scheduleEntries: true, events: true, positions: true },
  });
  if (!deal || deal.sessionId !== membership.sessionId) {
    redirect("/");
  }

  const playerStep = await playerStepOf(membership.id, currentStep);
  const panierCount =
    currentStep === null
      ? 0
      : await panierCountOf(
          membership.id,
          currentStep,
          stepStartedAtOf(membership.session, currentStep)
        );

  const myPosition =
    deal.positions.find((position) => position.membershipId === membership.id) ??
    null;

  // Cumul des souscriptions de l'affaire (règle S10a) : une affaire
  // CLOSE à 100 % est close par REMPLISSAGE (modifiable : une baisse
  // la rouvre, passe S10l) ; une affaire CLOSE en dessous de 100 %
  // a été CLÔTURÉE DE FORCE par l'animateur : plus aucune modification
  // ni complément, les positions gardent leurs droits.
  const souscritTotalCents = deal.positions.reduce(
    (sum, position) => sum + position.investedCents,
    0
  );
  // Correctif 03/12 : la complétude se juge sur le CUMUL des
  // souscriptions (à l'epsilon d'arrondi près), PAS sur le seul
  // statut — une affaire remplie peut rester OPEN pour quelques
  // centimes de dérive des projections : elle est complète quand
  // même (plus souscriptible, ajustable par les porteurs).
  const complete = estComplete(souscritTotalCents, deal.targetAmountCents);
  const forceClosee = deal.status === "CLOSED" && !complete;

  // Jeton de saisie (S6d) : PENDING/null = saisie ouverte ;
  // CONFIRMED/PASSED = jeton remis à l'animateur, saisie
  // verrouillée jusqu'à « Éditer mes positions » / « Reprendre mes
  // positions » dans le bandeau.
  const playerLocked =
    playerStep !== null && playerStep.status !== "PENDING";

  // Passe S10l : le joueur peut ÉDITER sa position prise à l'étape
  // courante (même si l'affaire est close à 100 % : la baisser la
  // rouvre), ou FINIR une affaire encore ouverte d'une étape
  // précédente en AUGMENTANT sa position (complément seulement).
  const editing =
    myPosition !== null &&
    currentStep !== null &&
    myPosition.takenAtStep === currentStep &&
    !forceClosee;
  // Correctif 03/12 : une affaire close PAR REMPLISSAGE (100 % par
  // le cumul, pas une clôture forcée) reste ajustable en finition
  // tant que l'étape n'est pas validée — y compris si son statut
  // est resté OPEN pour quelques centimes d'arrondi.
  const fermeeParRemplissage =
    complete && (deal.status === "OPEN" || deal.status === "CLOSED");
  const finishing =
    myPosition !== null &&
    currentStep !== null &&
    myPosition.takenAtStep < currentStep &&
    (deal.status === "OPEN" || fermeeParRemplissage);
  const editable = (editing || finishing) && stepOpen && !playerLocked;
  // Le retrait ne concerne que la position du jalon courant : une
  // position d'une étape précédente est engagée dans le calcul du
  // club (le moteur refuse son retrait). Sur une affaire close par
  // remplissage, le retrait la rouvre (règle du jeu, passe S10l) ;
  // une affaire clôturée de force ne rend aucune part (exclue via
  // editing).
  const canRemove = editing && stepOpen && !playerLocked;

  // Ruban de temps : échéancier transformé par les événements révélés.
  const engineEntries = deal.scheduleEntries.map(toEngineEntry);
  const revealedEvents = deal.events.filter((event) => event.isRevealed);
  const revealedEngineEvents = revealedEvents.map((event) => ({
    anchorMonth: event.anchorMonth,
    transformation: event.transformation,
    transformationParam: event.transformationParam,
    type: event.type,
  }));
  const segments = timelineSegments(engineEntries, revealedEngineEvents);
  const baseSegments = timelineSegments(engineEntries, []);

  // Moteur SPV (v3.16.0, arbitrage D3 du 21/12) : TRI ANNUEL RÉEL
  // calculé par le moteur sur les flux de l'échéancier (marge nette
  // mensuelle + restitution au closing), à la place du TRI « visé »
  // déclaratif (5 % partout). Null si l'échéancier ne résout pas :
  // repli sur le TRI visé.
  const triReelPercent = realIrrPercent(engineEntries, deal.targetAmountCents);

  // Présent simulé : début de la fenêtre de l'étape courante (après le
  // dernier jalon, tout l'échéancier est réalisé).
  const nowMonth =
    currentStep === null ? Number.MAX_SAFE_INTEGER : currentStep * duration;

  const acomptes = segments.find((segment) => segment.phase === "ACOMPTE");
  const baseLoyers = baseSegments.find((segment) => segment.phase === "LOYER");
  const loyers = segments.find((segment) => segment.phase === "LOYER");
  const miseEnServiceMonth = loyers?.startMonth ?? null;
  const delayed =
    loyers !== undefined &&
    baseLoyers !== undefined &&
    loyers.startMonth > baseLoyers.startMonth;
  const sortieSegment =
    segments.find((segment) => segment.phase === "VR") ??
    segments.find((segment) => segment.phase === "SORTIE") ??
    null;
  const sortieMonth = sortieSegment ? sortieSegment.endMonth - 1 : null;

  // Projection du joueur sur cette affaire au jalon courant (part
  // fixe, spec §3.3) : elle détermine aussi la fenêtre de
  // souscription — les acomptes échus ne sont plus souscriptibles.
  const projection =
    currentStep === null
      ? null
      : dealProjection(
          deal,
          deal.scheduleEntries,
          deal.events,
          duration,
          currentStep
        );
  const subscribable =
    deal.status === "OPEN" &&
    !complete &&
    projection !== null &&
    projection.summary.subscriptionCents > 0 &&
    deal.appearAtStep <= (currentStep ?? 0) &&
    stepOpen &&
    !playerLocked &&
    myPosition === null;

  const subscribers = deal.positions.length;
  // Complétion en pourcentage du montant cible (règle S10a) :
  // cumul des souscriptions des joueurs, par tranches de 10 %.
  const souscritCents = deal.positions.reduce(
    (sum, position) => sum + position.investedCents,
    0
  );
  const ratio =
    deal.targetAmountCents > 0
      ? Math.min(
          100,
          Math.round((souscritCents / deal.targetAmountCents) * 100)
        )
      : 0;

  // Brique 3 « Économie réelle » (FO-2 « Apport à souscrire ») : le
  // montage SPV réel n'est affiché que si les champs ont voyagé
  // jusqu'au Deal (affaires poussées par le BO Zoho et chiffrées
  // barème Optim.) ; les affaires d'éditeur ou du seed n'ont pas
  // de section. Toutes les valeurs sont figées en constantes pour
  // satisfaire le rétrécissement TypeScript dans le JSX.
  const spvMontantFinance = deal.financedAmountCents;
  const spvApport = deal.contributionCents;
  const spvCollecte = deal.clubRaiseCents;
  const montageSpv =
    spvMontantFinance !== null && spvApport !== null && spvCollecte !== null;
  const spvPret = montageSpv ? spvMontantFinance - spvApport : null;
  const spvApportClient = deal.clientContributionCents ?? 0;
  const spvFrais = deal.spvFeesCents;
  const spvEquipement = deal.equipmentAmountCents;
  const spvRatioApport = deal.contributionRatioPct;
  const spvCollectePct = deal.clubRaisePct;

  // Moteur SPV (v3.16.0, garde CRÉDIT-BAIL chiffré) : ventilation
  // pédagogique du loyer réel — où va chaque euro du loyer du
  // client (remboursement bancaire, marge SPV, part du club).
  const ventilationLoyers =
    deal.type === "CREDIT_BAIL" &&
    deal.loyerClientCents !== null &&
    deal.loyerBanqueCents !== null;
  const loyerClient = deal.loyerClientCents;
  const loyerBanque = deal.loyerBanqueCents;
  const margeSpvMensuelle =
    ventilationLoyers && loyerClient !== null && loyerBanque !== null
      ? loyerClient - loyerBanque
      : null;
  const partClubPct = deal.clubMarginPct ?? 50;

  const type = TYPE_LABELS[deal.type] ?? {
    label: deal.type,
    badgeClass: "b-cap",
  };
  const subtitle =
    currentStep === null
      ? `Partie terminée · mode simulation`
      : `Étape ${currentStep + 1}/5 · mode simulation`;

  // Bandeau de refus de prise de position (correctif 03/12) : la
  // confirmation a été refusée au moment du clic — la part a été
  // prise par un autre joueur pendant la saisie, l'affaire a été
  // complétée, la trésorerie est devenue insuffisante… La fiche est
  // rendue en état frais (elle relit l'affaire), le message dit
  // pourquoi, et le joueur sort par lui-même (« Retour au catalogue »)
  // ou retente sa part sur l'état à jour. Codes en liste blanche
  // transportés par l'action (?refus=), jamais de texte libre.
  const refusCode = Array.isArray(refusParams.refus)
    ? refusParams.refus[0]
    : refusParams.refus;
  const resteRaw = Array.isArray(refusParams.reste)
    ? refusParams.reste[0]
    : refusParams.reste;
  const reste =
    resteRaw !== undefined && Number.isInteger(Number(resteRaw))
      ? Number(resteRaw)
      : null;
  let refusMessage: string | null = null;
  switch (refusCode) {
    case "prise-ailleurs":
      refusMessage =
        reste !== null && reste > 0
          ? `Trop tard : cette part vient d'être souscrite par un autre joueur. La fiche est à jour : il ne reste que ${reste} % à prendre.`
          : "Trop tard : l'affaire vient d'être complétée à 100 % par les autres joueurs. Elle n'est plus souscriptible.";
      break;
    case "deja-prise":
      refusMessage =
        "Vous avez déjà pris position sur cette affaire : votre part s'affiche ci-dessous.";
      break;
    case "tresorerie":
      refusMessage =
        "Trésorerie insuffisante pour cette part : choisissez un pourcentage plus faible ou retirez une position de votre panier.";
      break;
    case "jeton":
      refusMessage =
        "Vos positions sont validées pour cette étape : reprenez votre jeton (« Éditer mes positions » dans le bandeau) avant de saisir un nouvel ordre.";
      break;
    case "etape-fermee":
      refusMessage =
        "La saisie est fermée : l'étape est en calcul ou la partie est terminée.";
      break;
    case "souscription-acquise":
      refusMessage =
        "Votre souscription déjà validée sur cette affaire est acquise : vous ne pouvez pas la réduire. Seul votre complément non validé reste ajustable.";
      break;
    default:
      refusMessage =
        refusCode !== undefined
          ? "La prise de position n'a pas abouti : l'état de l'affaire vient de changer, il est affiché à jour ci-dessous."
          : null;
  }

  return (
    <PlayerShell
      active="catalogue"
      userName={user.name ?? ""}
      subtitle={subtitle}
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

      {refusMessage !== null ? (
        <div className="warn" role="alert">
          <b>Prise de position refusée.</b> {refusMessage}
        </div>
      ) : null}

      <div className="fiche-head">
        <div className="note">{deal.credibilityNote}</div>
        <div>
          <div className="t">
            {deal.name}
            <span className={`badge ${type.badgeClass}`}>{type.label}</span>
            {deal.isCoupDeCoeur ? (
              <span className="badge b-coup">★ Coup de cœur</span>
            ) : null}
          </div>
          <div className="s">
            {triReelPercent !== null
              ? `TRI réel ${triReelPercent.toFixed(1).replace(".", ",")} %/an (calculé sur l'échéancier) ·`
              : `TRI visé ${percent(deal.expectedTriPercent)} ·`}{" "}
            risque{" "}
            {deal.riskProfile} · durée {deal.durationMonths} mois ·
            souscription à {ratio} %
          </div>
        </div>
        <div className="fiche-cta">
          <Link className="pbtn ghost" href="/">
            ← Retour au catalogue
          </Link>
          {subscribable ? (
            <Link className="pbtn" href={`/affaires/${deal.id}/ordre`}>
              Prendre position
            </Link>
          ) : editable ? (
            <Link className="pbtn" href={`/affaires/${deal.id}/ordre`}>
              {finishing
                ? fermeeParRemplissage
                  ? "Ajuster ma position"
                  : "Compléter ma position"
                : "Modifier ma position"}
            </Link>
          ) : myPosition !== null ? (
            <span className="deal-taken">
              {forceClosee
                ? "✓ Position prise · affaire clôturée par l'animateur"
                : "✓ Position prise"}
            </span>
          ) : stepOpen && playerLocked ? (
            <span className="deal-taken">
              Saisie verrouillée :{" "}
              {playerStep?.status === "PASSED"
                ? "« Reprendre mes positions »"
                : "« Éditer mes positions »"}{" "}
              dans le bandeau pour investir
            </span>
          ) : null}
        </div>
      </div>

      <div className="grid2">
        <div className="card">
          <h3 className="card-t">Le bénéficiaire</h3>
          <dl className="kv">
            <dt>Bénéficiaire</dt>
            <dd>{deal.beneficiary}</dd>
            <dt>Activité</dt>
            <dd>{deal.activityDescription}</dd>
            <dt>Note de crédibilité</dt>
            <dd>
              {deal.credibilityNote}/20 · risque {deal.riskProfile}
            </dd>
            <dt>Objet de l&apos;affaire</dt>
            <dd>{deal.assetDescription}</dd>
          </dl>
        </div>
        <div className="card">
          <h3 className="card-t">Le montage proposé</h3>
          <dl className="kv">
            <dt>{montageSpv ? "Apport souscrit (montage SPV)" : "Montant souscrit"}</dt>
            <dd>
              {euros(deal.targetAmountCents)}{" "}
              {montageSpv
                ? "(apport du montage, base de souscription du club)"
                : deal.type === "CREDIT_BAIL"
                  ? "(acompte du montage)"
                  : deal.type === "CAPITAL"
                    ? "(montant de la levée)"
                    : ""}
            </dd>
            <dt>Tranche de souscription</dt>
            <dd>
              {euros(deal.partPerSubscriberCents)} (10 % de{" "}
              {montageSpv ? "l&apos;apport" : "l&apos;affaire"}, règle du jeu)
            </dd>
            <dt>{montageSpv ? "Collecte du club (apport)" : "Souscription du club"}</dt>
            <dd>
              <span className="jauge" style={{ display: "inline-block", width: "160px", verticalAlign: "middle", marginRight: "8px" }}>
                <i style={{ width: `${ratio}%` }} />
              </span>
              {ratio} % · {subscribers} joueur
              {subscribers > 1 ? "s" : ""} engagé
              {subscribers > 1 ? "s" : ""}
            </dd>
          </dl>
        </div>
      </div>

      {montageSpv ? (
        <div className="card">
          <h3 className="card-t">
            Le financement réel — apport à souscrire (montage SPV)
          </h3>
          <dl className="kv">
            {spvEquipement !== null ? (
              <>
                <dt>Prix de l&apos;équipement HT</dt>
                <dd>{euros(spvEquipement)}</dd>
              </>
            ) : null}
            <dt>Montant à financer</dt>
            <dd>
              {euros(spvMontantFinance)}
              {spvFrais !== null
                ? ` dont ${euros(spvFrais)} de frais de montage refacturés`
                : ""}
            </dd>
            <dt>
              Apport du montage SPV
              {spvRatioApport !== null ? ` (${percent(spvRatioApport)} du financé)` : ""}
            </dt>
            <dd>{euros(spvApport)}</dd>
            {spvApportClient > 0 ? (
              <>
                <dt>dont apport du bénéficiaire</dt>
                <dd>
                  {euros(spvApportClient)} — le client est le premier
                  investisseur du club
                </dd>
              </>
            ) : null}
            <dt>Apport à souscrire par le club</dt>
            <dd>
              <b>{euros(spvCollecte)}</b>
              {spvCollectePct !== null
                ? ` (${percent(spvCollectePct)} du financé)`
                : ""}
            </dd>
            <dt>Financement bancaire du montage</dt>
            <dd>{spvPret !== null ? euros(spvPret) : "—"}</dd>
          </dl>
        </div>
      ) : null}

      {ventilationLoyers ? (
        <div className="card">
          <h3 className="card-t">
            Où va le loyer du client — la marge SPV (modèle métier réel)
          </h3>
          <p className="muted" style={{ margin: "0 0 12px" }}>
            Dans le montage réel, la banque finance la majorité de
            l&apos;équipement : sur chaque loyer, l&apos;essentiel
            rembourse la banque. Le club ne gagne que sa part de la
            marge de taux, son apport lui est restitué à l&apos;option
            de cession.
          </p>
          <dl className="kv">
            <dt>Loyer mensuel du bénéficiaire</dt>
            <dd>{euros(loyerClient ?? 0)}</dd>
            <dt>dont remboursement du prêt bancaire</dt>
            <dd>
              {euros(loyerBanque ?? 0)}
              {loyerClient !== null && loyerBanque !== null
                ? ` (${Math.round((loyerBanque / loyerClient) * 100)} % du loyer)`
                : ""}
            </dd>
            <dt>Marge mensuelle du montage SPV</dt>
            <dd>{euros(margeSpvMensuelle ?? 0)}</dd>
            <dt>
              Part du club sur cette marge ({percent(partClubPct)})
            </dt>
            <dd>
              <b>{euros(Math.round(((margeSpvMensuelle ?? 0) * partClubPct) / 100))}</b>{" "}
              par mois, à l&apos;échelle de l&apos;affaire — votre
              quote-part suit votre pourcentage de souscription.
            </dd>
          </dl>
        </div>
      ) : null}

      <div className="card">
        <h3 className="card-t">
          Timeline de l&apos;affaire — où elle en est (mois simulés)
        </h3>
        {segments.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            Échéancier non encore publié pour cette affaire.
          </p>
        ) : (
          <>
            {/* Ruban proportionnel à l'axe des mois (passe S10c) : chaque
                phase est positionnée à SON mois réel et large de SA durée
                réelle. Les périodes creuses (capital bloqué entre la
                souscription et la sortie, ex. 84 mois sur BGI) restent
                visibles en fond neutre au lieu d'être tassées à gauche. */}
            {(() => {
              const tlTotal = segments.reduce(
                (max, segment) => Math.max(max, segment.endMonth),
                0
              );
              return (
                <div className="tl-bar tl-axis">
                  {segments.map((segment) => {
                    const span = segment.endMonth - segment.startMonth;
                    const leftPct = (segment.startMonth / tlTotal) * 100;
                    const widthPct = Math.max(
                      1.5,
                      (span / tlTotal) * 100
                    );
                    return (
                      <div
                        key={segment.phase}
                        className={`seg ph-${segment.phase}`}
                        style={{
                          left: `${leftPct}%`,
                          width: `${widthPct}%`,
                        }}
                        title={`${SEGMENT_LABELS[segment.phase]} · mois ${segment.startMonth} à ${segment.endMonth - 1}`}
                      >
                        {widthPct >= 14
                          ? `${SEGMENT_LABELS[segment.phase]}${
                              segment.phase === "LOYER"
                                ? ` (${segment.entryCount})`
                                : ""
                            }`
                          : ""}
                      </div>
                    );
                  })}
                </div>
              );
            })()}
            <div className="tl-jal">
              {acomptes ? (
                <span>
                  <b>Mois {acomptes.startMonth}</b> acomptes 30/20/20/20/10{" "}
                  <span
                    className={
                      acomptes.endMonth <= nowMonth
                        ? "st ok"
                        : acomptes.startMonth <= nowMonth
                          ? "st late"
                          : "st todo"
                    }
                  >
                    {acomptes.endMonth <= nowMonth
                      ? "versés"
                      : acomptes.startMonth <= nowMonth
                        ? "en cours"
                        : "à venir"}
                  </span>
                </span>
              ) : null}
              {miseEnServiceMonth !== null ? (
                <span>
                  <b>Mois {miseEnServiceMonth}</b> mise en service{" "}
                  <span
                    className={
                      miseEnServiceMonth <= nowMonth
                        ? "st ok"
                        : delayed
                          ? "st late"
                          : "st todo"
                    }
                  >
                    {miseEnServiceMonth <= nowMonth
                      ? "réalisée"
                      : delayed
                        ? "retardée"
                        : "à venir"}
                  </span>
                </span>
              ) : null}
              {sortieMonth !== null ? (
                <span>
                  <b>Mois {sortieMonth}</b>{" "}
                  {deal.type === "CAPITAL"
                    ? "sortie de participation"
                    : "option de cession (VR)"}{" "}
                  <span className={sortieMonth <= nowMonth ? "st ok" : "st todo"}>
                    {sortieMonth <= nowMonth ? "réalisée" : "à venir"}
                  </span>
                </span>
              ) : null}
            </div>
          </>
        )}
      </div>

      {revealedEvents.map((event) => {
        const marker = EVENT_LABELS[event.type] ?? {
          label: "Événement",
          badgeClass: "b-late",
        };
        return (
          <div key={event.id} className="encadre">
            <b>Événement :</b> {event.label}{" "}
            <span className={`badge ${marker.badgeClass}`}>{marker.label}</span>
          </div>
        );
      })}

      {myPosition !== null ? (
        <div className="card">
          <div className="pos-row">
            <h3 className="card-t">Ma position</h3>
            <div className="pos-cell">
              <span className="pos-lab">Engagement</span>
              <span className="pos-val">{euros(myPosition.investedCents)}</span>
            </div>
            <div className="pos-cell">
              <span className="pos-lab">Prise à l&apos;étape</span>
              <span className="pos-val">T{myPosition.takenAtStep}</span>
            </div>
            <div className="pos-cell">
              <span className="pos-lab">Statut</span>
              <span className="pos-val">{myPosition.status}</span>
            </div>
            {editable ? (
              <div className="pos-cta">
                <Link className="pbtn" href={`/affaires/${deal.id}/ordre`}>
                  {finishing
                    ? fermeeParRemplissage
                      ? "Ajuster ma position"
                      : "Compléter ma position"
                    : "Modifier ma position"}
                </Link>
                {canRemove ? (
                  <form action={removePositionAction} suppressHydrationWarning>
                    <input type="hidden" name="dealId" value={deal.id} />
                    <PendingButton type="submit" className="pbtn ghost">
                      Retirer ma position
                    </PendingButton>
                  </form>
                ) : null}
              </div>
            ) : null}
          </div>
          {editable && finishing ? (
            fermeeParRemplissage ? (
              <p className="muted small pos-note">
                Affaire close à 100 % : votre souscription déjà
                validée est acquise. Ajustez votre complément non
                validé de 0 % (tout libérer, l&apos;affaire se
                rouvre) à son montant actuel, tant que l&apos;étape
                n&apos;est pas validée.
              </p>
            ) : (
              <p className="muted small pos-note">
                Position prise à l&apos;étape T{myPosition.takenAtStep} :
                engagée, elle ne peut que croître — vous ne payez que le
                complément, l&apos;historique (acomptes versés, loyers
                reçus) reste acquis.
              </p>
            )
          ) : !editable ? (
            myPosition.takenAtStep === currentStep &&
            stepOpen &&
            playerLocked ? (
            <p className="muted small pos-note">
              Positions validées pour cette étape :{" "}
              {playerStep?.status === "PASSED"
                ? "« Reprendre mes positions »"
                : "« Éditer mes positions »"}{" "}
              dans le bandeau pour retirer ou modifier cette position.
            </p>
          ) : forceClosee ? (
            <p className="muted small pos-note">
              Affaire clôturée par l&apos;animateur : votre position garde
              ses droits (flux et gains au prorata de votre part), elle
              n&apos;est plus modifiable.
            </p>
          ) : (
            <p className="muted small pos-note">
              Position engagée : elle est versée au calcul global quand
              l&apos;animateur valide l&apos;étape du club.
            </p>
          )
          ) : null}
        </div>
      ) : deal.status === "OPEN" &&
        projection !== null &&
        projection.summary.subscriptionCents <= 0 &&
        deal.appearAtStep <= (currentStep ?? 0) ? (
        <div className="encadre">
          Les acomptes de cette affaire sont déjà engagés : elle n&apos;est
          plus souscriptible. Elle reste visible pour le suivi des
          positions déjà prises.
        </div>
      ) : null}
    </PlayerShell>
  );
}
