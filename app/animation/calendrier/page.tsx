import Link from "next/link";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { euros } from "@/lib/format";
import { HORIZON_MONTHS } from "@/lib/simulation";

import BoShell from "@/components/animation/BoShell";
import BoTabs from "@/components/animation/BoTabs";
import BoardCalendrier from "@/components/animation/BoardCalendrier";

// Vue « Calendrier des affaires » du backoffice animateur (maquette
// BO-13, spec §4.3) : un plan de travail unique couvrant les 10 ans
// de la simulation. Chaque affaire est une barre de durée (origine =
// jalon d'apparition, étendue = échéancier complet), avec le code
// couleur des événements de l'éditeur : orange = aléa retardant,
// rouge = perte ponctuelle, mint = opportunité, vert plein = aucun
// événement. Les jalons T1 → T4 (fin des prises de position) et la
// zone de résolution automatique jusqu'à l'horizon 10 ans sont
// matérialisés. Les barres d'affaires SANS position prise se
// déplacent au glisser (moveDealAction) : le déroulé est figé dès
// qu'un joueur a souscrit — ensuite, seul « révéler l'événement »
// agit en séance. Double-clic = description de l'affaire.

const TYPE_COURT: Record<string, string> = {
  CREDIT_BAIL: "CB",
  CAPITAL: "capital",
  PRET_PARTICIPATIF: "participatif",
};

const TYPE_LONG: Record<string, string> = {
  CREDIT_BAIL: "crédit-bail",
  CAPITAL: "prise de capital",
  PRET_PARTICIPATIF: "prêt participatif",
};

// Couleur d'un événement sur la barre : le code couleur de l'éditeur
// d'affaires (pills S9c), pas celui des statuts.
function segClassOf(eventType: string): string {
  if (eventType === "RETARD") {
    return "seg seg-o";
  }
  if (eventType === "DEFAUT" || eventType === "SINISTRE") {
    return "seg seg-r";
  }
  return "seg seg-g";
}

export default async function CalendrierPage() {
  const session = await auth();
  if (!session?.user?.sessionId) {
    redirect("/login");
  }
  const role = session.user.role;
  if (role !== "ANIMATOR" && role !== "ADMIN") {
    redirect("/");
  }

  const clubSession = await prisma.clubSession.findUnique({
    where: { id: session.user.sessionId },
    include: {
      sessionSteps: true,
      deals: { include: { scheduleEntries: true, events: true, positions: true } },
    },
  });
  if (!clubSession) {
    redirect("/login");
  }

  const duration = clubSession.stepDurationMonths;
  const horizon = HORIZON_MONTHS;
  const finPositions = 4 * duration; // T4 : fin des prises de position.

  // Dates simulées : l'horloge de la session part de sa création.
  const sessionStart = clubSession.createdAt;
  const simDate = (month: number): string =>
    new Intl.DateTimeFormat("fr-FR", {
      month: "short",
      year: "numeric",
    }).format(
      new Date(sessionStart.getFullYear(), sessionStart.getMonth() + month, 1)
    );

  const keur = (cents: number): string =>
    `${Math.round(cents / 100 / 1000)} k€`;

  // Jalons T1 → T4 et zone de résolution (au-delà de T4).
  const jalons = [1, 2, 3, 4].map((n) => ({
    leftPct: (n * duration * 100) / horizon,
    label:
      n === 4
        ? `T4 · ${simDate(finPositions)} — fin des positions`
        : `T${n} · ${simDate(n * duration)}`,
    gold: n === 4,
  }));
  const years = [0, 2, 4, 6, 8, 10].map(
    (offset) => `${sessionStart.getFullYear() + offset}`
  );
  const zoneResoLeftPct = (finPositions * 100) / horizon;
  const zoneResoLabel = `${finPositions / 12} → 10 ans · résolution automatique`;

  // Barres : une affaire par lane, triée par apparition puis nom.
  const deals = [...clubSession.deals].sort(
    (a, b) => a.appearAtStep - b.appearAtStep || a.name.localeCompare(b.name)
  );

  const lanes = deals.map((deal) => {
    const origin = deal.appearAtStep * duration;
    const maxMonth = deal.scheduleEntries.reduce(
      (max, entry) => Math.max(max, entry.monthIndex),
      0
    );
    const durMois = maxMonth + 1;
    const typeCourt = TYPE_COURT[deal.type] ?? "CB";
    const montant =
      deal.type === "PRET_PARTICIPATIF"
        ? null
        : keur(deal.targetAmountCents);
    const label = `${deal.isCoupDeCoeur ? "★ " : ""}${deal.name} — ${
      montant !== null ? `${typeCourt} ${montant}` : typeCourt
    } · ${durMois} mois`;

    const segs = deal.events
      .slice()
      .sort((a, b) => a.anchorMonth - b.anchorMonth)
      .map((event) => ({
        leftPct: Math.min(
          98 - 4,
          (event.anchorMonth * 100) / Math.max(1, durMois)
        ),
        widthPct: Math.min(12, Math.max(4, (3 * 100) / Math.max(1, durMois))),
        cls: segClassOf(event.type),
        title: `${event.type} M+${event.anchorMonth} : ${event.label}`,
      }));

    const movable =
      deal.positions.length === 0 &&
      (deal.status === "OPEN" || deal.status === "PROGRAMMED");
    const lockedNote =
      deal.positions.length > 0
        ? "Affaire déjà souscrite : le déroulé est figé."
        : deal.status === "SCENARIO_RUNNING"
          ? "Scénario en cours : barre figée."
          : deal.status === "CLOSED"
            ? "Affaire close : barre figée."
            : "";

    const descLines = [
      `Bénéficiaire : ${deal.beneficiary}`,
      `Note ${deal.credibilityNote}/20 · risque ${deal.riskProfile}${
        deal.isCoupDeCoeur ? " · coup de cœur ★" : ""
      }`,
      deal.type === "CREDIT_BAIL"
        ? `Part par souscripteur : ${euros(deal.partPerSubscriberCents)} · mise engagée (part double) : ${euros(deal.partPerSubscriberCents * 2)}`
        : `Part par souscripteur : ${euros(deal.partPerSubscriberCents)}`,
      `Apparition : T${deal.appearAtStep} (${simDate(origin)}) · ${durMois} mois · ${TYPE_LONG[deal.type] ?? "crédit-bail"} ${euros(deal.targetAmountCents)}`,
      deal.activityDescription,
      deal.assetDescription,
      ...deal.events.map(
        (event) =>
          `${event.type} M+${event.anchorMonth} : ${event.label} (${event.transformation}${
            event.transformationParam !== null
              ? event.transformation === "DELAY" || event.transformation === "SUSPEND"
                ? ` ${event.transformationParam} mois`
                : ` ${event.transformationParam} %`
              : ""
          })`
      ),
    ];
    if (deal.events.length === 0) {
      descLines.push("Aucun événement : barre verte.");
    }

    return {
      dealId: deal.id,
      label,
      leftPct: (origin * 100) / horizon,
      widthPct: Math.min(
        100 - (origin * 100) / horizon,
        (durMois * 100) / horizon
      ),
      cc: deal.isCoupDeCoeur,
      movable,
      lockedNote,
      appearAtStep: deal.appearAtStep,
      segs,
      descTitle: `${deal.isCoupDeCoeur ? "★ " : ""}${deal.name} — ${TYPE_LONG[deal.type] ?? "crédit-bail"} ${euros(deal.targetAmountCents)}`,
      descLines,
    };
  });

  // Contraintes vérifiées en direct : comptages réels du catalogue.
  const proposables = lanes.filter(
    (lane) => lane.appearAtStep < 4
  ).length;
  const entrantT4 = lanes.filter((lane) => lane.appearAtStep === 4).length;
  const depassements = deals.filter(
    (deal) =>
      deal.appearAtStep * duration +
      (deal.scheduleEntries.reduce(
        (max, entry) => Math.max(max, entry.monthIndex),
        0
      ) +
        1) >
      horizon
  ).length;

  const contraintes = (
    // Key explicite : cet élément est passé en prop ReactNode au
    // composant client BoardCalendrier, qui le rend à côté de la
    // carte description ; sans key, React DEV signale « Each child
    // in a list should have a unique key prop » (l'élément sérialisé
    // venant du serveur n'est pas marqué validé par le runtime JSX).
    <div className="card" key="contraintes">
      <h2 className="card-t">Contraintes vérifiées en direct</h2>
      <div className="small" style={{ lineHeight: 1.7 }}>
        ✔ {proposables} barre{proposables > 1 ? "s" : ""} démarrant avant T4 ={" "}
        affaire{proposables > 1 ? "s" : ""} proposable
        {proposables > 1 ? "s" : ""} aux joueurs
        <br />
        ✔ {entrantT4} barre{entrantT4 > 1 ? "s" : ""} démarrant à T4 ={" "}
        soldée{entrantT4 > 1 ? "s" : ""} dans la résolution 10 ans (closing à 10
        ans)
        <br />
        {depassements > 0 ? (
          <span className="board-error">
            ⚠️ {depassements} barre{depassements > 1 ? "s" : ""} dépassant
            l&apos;horizon 10 ans = bloquée
            {depassements > 1 ? "s" : ""} : à resserrer ou remplacer
          </span>
        ) : (
          <>✔ aucune barre ne dépasse l&apos;horizon 10 ans</>
        )}
        <br />
        ✔ les segments d&apos;événements suivent leur barre tant que le déroulé
        n&apos;est pas figé
        <br />
        <span className="muted">
          Le déroulé est figé dès qu&apos;une position est prise ; ensuite, seul
          le bouton « révéler l&apos;événement » de la vue Affaires agit en
          séance.
        </span>
      </div>
    </div>
  );

  return (
    <main className="anim-page bo-host">
      <BoShell
        subtitle={`Calendrier des affaires — ${clubSession.name} · préparation du déroulé`}
        actions={
          <>
            <Link
              href="/animation"
              className="bo-btn small"
              title="Déroulé enregistré en l'état : retour au pilotage de la séance."
            >
              Valider le déroulé
            </Link>
          </>
        }
      >
        <BoTabs active="calendrier" />

        <div className="etape vert">
          <span>
            Prises de position : <b>T0 → T4</b> (0 → {finPositions / 12} ans)
          </span>
          <span>
            Résultat intermédiaire : <b>à {finPositions / 12} ans</b>
          </span>
          <span>
            Résolution finale : <b>automatique jusqu&apos;à 10 ans</b>
          </span>
          <span className="etape-legende">
            <span>
              <i className="leg leg-g"></i> sans événement
            </span>
            <span>
              <i className="leg leg-o"></i> aléa retardant
            </span>
            <span>
              <i className="leg leg-r"></i> perte ponctuelle
            </span>
            <span>
              <i className="leg leg-v"></i> opportunité
            </span>
          </span>
        </div>

        <BoardCalendrier
          lanes={lanes}
          jalons={jalons}
          years={years}
          zoneResoLeftPct={zoneResoLeftPct}
          zoneResoLabel={zoneResoLabel}
          horizonMonths={horizon}
          stepDurationMonths={duration}
          constraints={contraintes}
        />

        {deals.length === 0 ? (
          <p className="muted">
            Aucune affaire au catalogue : créez la première dans{" "}
            <Link href="/animation/affaires/editeur">l&apos;éditeur</Link> pour
            la voir se poser sur le plan de travail.
          </p>
        ) : null}
      </BoShell>
    </main>
  );
}
