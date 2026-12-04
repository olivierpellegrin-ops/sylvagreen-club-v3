import Link from "next/link";
import { redirect } from "next/navigation";

import { prisma } from "@/lib/db";
import { positionFlows, positionGainsCents } from "@/lib/engine/flows";
import { euros, percent } from "@/lib/format";
import { currentStepOf, requirePlayer } from "@/lib/player";
import {
  HORIZON_MONTHS,
  INITIAL_CASH_CENTS,
  toEngineDeal,
  toEngineEntry,
  toEngineEvent,
} from "@/lib/simulation";

import PlayerShell from "@/components/player/PlayerShell";

// Écran FO-5 (maquette) : fin de partie — historique et classement.
// Brique S7 (spec §4.1 « historique de fin de simulation ») : reçu par
// le joueur à la clôture, après la résolution automatique finale du
// moteur (T4 validé → solder les closings jusqu'à l'horizon des 10
// ans). Historique détaillé de ses investissements, gains affaire par
// affaire, trésorerie finale et classement X/N dans le club. L'envoi
// email + PDF arrive avec la brique T1 (emails transactionnels) :
// l'écran est la référence de ce que recevra le joueur.

const TYPE_LABELS: Record<string, { label: string; badgeClass: string }> = {
  CREDIT_BAIL: { label: "Crédit-bail", badgeClass: "b-cb" },
  CAPITAL: { label: "Capital", badgeClass: "b-cap" },
  PRET_PARTICIPATIF: { label: "Prêt participatif", badgeClass: "b-cap" },
};

export default async function BilanPage() {
  const { user, membership } = await requirePlayer();

  const currentStep = currentStepOf(membership);
  if (currentStep !== null) {
    // La partie n'est pas terminée : le bilan n'existe pas encore.
    redirect("/portefeuille");
  }

  const stepCount = membership.session.sessionSteps.length;

  // Toutes les positions du joueur, soldées par la résolution finale
  // (CLOSED = clôturée à l'horizon, LOST = perdue sur événement
  // déficitaire révélé). Fin de partie : tout l'échéancier est échu,
  // nowMonth = l'horizon.
  const positions = await prisma.position.findMany({
    where: { membershipId: membership.id },
    include: { deal: { include: { scheduleEntries: true, events: true } } },
    orderBy: [{ takenAtStep: "asc" }, { confirmedAt: "asc" }],
  });

  // Gains encaissés et brut par affaire (RÈGLE DÉFINITIVE v6,
  // retour Olivier 03/12) : le KPI « Gains encaissés » compte
  // chaque recette échue EN ENTIER (loyers, avancements,
  // dividendes) ; le closing (VR, SORTIE) ne compte que son
  // surplus sur la souscription initiale ; la souscription des
  // positions jamais closes est déduite une fois à l'horizon
  // (positionGainsCents, même fonction que tous les écrans ;
  // égalité finale : valeur totale - 200 000 € = gains
  // encaissés).
  // BRUT encaissé reste nécessaire au « Résultat » signé (recettes
  // − mise, une affaire perdue y lit sa perte). Calculé depuis les
  // flux moteur par position : fin de partie, les flux échus
  // redonnent exactement le journal (convention moteur §6.4).
  const duration = membership.session.stepDurationMonths;
  const encaisseParAffaire = new Map<string, number>();
  const gainsEncaissesParAffaire = new Map<string, number>();
  for (const position of positions) {
    const flows = positionFlows(
      toEngineDeal(position.deal),
      position.deal.scheduleEntries.map(toEngineEntry),
      position.deal.events
        .filter((event) => event.isRevealed)
        .map(toEngineEvent),
      duration,
      position.takenAtStep,
      // Règle S10a : quote-part réelle du joueur.
      position.investedCents
    );
    let brut = 0;
    for (const flow of flows) {
      if (flow.direction > 0) {
        brut += flow.amountCents;
      }
    }
    encaisseParAffaire.set(
      position.dealId,
      (encaisseParAffaire.get(position.dealId) ?? 0) + brut
    );
    gainsEncaissesParAffaire.set(
      position.dealId,
      (gainsEncaissesParAffaire.get(position.dealId) ?? 0) +
        positionGainsCents(
          flows,
          position.investedCents,
          HORIZON_MONTHS,
          true
        )
    );
  }

  // Classement du club : valeur finale = trésorerie (toutes les
  // positions sont soldées, tous les flux sont versés).
  const membres = await prisma.membership.findMany({
    where: { sessionId: membership.sessionId },
    include: { user: { select: { firstName: true, lastName: true } } },
  });
  const classement = [...membres].sort((a, b) => b.cashCents - a.cashCents);
  const monRang = classement.findIndex((m) => m.id === membership.id) + 1;

  const valeurFinale = membership.cashCents;
  const cumul =
    ((valeurFinale - INITIAL_CASH_CENTS) / INITIAL_CASH_CENTS) * 100;
  // Annualisation linéaire sur l'horizon simulé (10 ans), affichage
  // pédagogique « ≈ X %/an simulés ».
  const parAn = (cumul * 12) / HORIZON_MONTHS;

  const canAnimate = user.role === "ANIMATOR" || user.role === "ADMIN";
  const horizonAnnees = Math.round(HORIZON_MONTHS / 12);

  return (
    <PlayerShell
      active="portefeuille"
      userName={user.name ?? ""}
      subtitle={`Bilan de session · ${membership.session.name}`}
      canAnimate={canAnimate}
    >
      <div className="fiche-cta bilan-top">
        <Link className="pbtn ghost tiny" href="/portefeuille">
          ← Retour au portefeuille
        </Link>
      </div>

      <div className="bilan-hero">
        <div>
          <div className="lab">Classement final</div>
          <div className="big">
            {monRang}
            <span className="sub">/{classement.length}</span>
          </div>
          <div className="small-note">
            Classement du club · {stepCount} étapes · horizon {horizonAnnees}{" "}
            ans simulés
          </div>
        </div>
        <div className="hero-right">
          <div className="lab">Valeur finale du portefeuille</div>
          <div className="big-mid">{euros(valeurFinale)}</div>
          <div className="small-note">
            {cumul === 0
              ? "à l'équilibre avec l'enveloppe de départ"
              : `${cumul > 0 ? "+" : "−"}${percent(Math.abs(cumul))} cumulé · ≈ ${percent(Math.abs(parAn))}/an simulés`}
          </div>
        </div>
      </div>

      <div className="card">
        <h2 className="card-t">Mes investissements — historique détaillé</h2>
        {positions.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            Vous n&apos;avez pris aucune position pendant la session : votre
            enveloppe est restée en trésorerie (le coût de l&apos;inaction,
            enseignement du guide du jeu).
          </p>
        ) : (
          <div className="table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Affaire</th>
                  <th>Produit</th>
                  <th>Étapes</th>
                  <th className="r">Mise</th>
                  <th className="r">Gains encaissés</th>
                  <th className="r">Résultat</th>
                </tr>
              </thead>
              <tbody>
                {positions.map((position) => {
                  const type = TYPE_LABELS[position.deal.type] ?? {
                    label: position.deal.type,
                    badgeClass: "b-cap",
                  };
                  const encaisse =
                    encaisseParAffaire.get(position.dealId) ?? 0;
                  // Règle v6 (03/12) : recettes échues en entier,
                  // closing net de la souscription, jamais négatif.
                  const gainEncaisse =
                    gainsEncaissesParAffaire.get(position.dealId) ?? 0;
                  const net = encaisse - position.investedCents;
                  const resultat =
                    position.investedCents > 0
                      ? (net / position.investedCents) * 100
                      : 0;
                  return (
                    <tr key={position.id}>
                      <td>
                        {position.deal.name}
                        {position.deal.isCoupDeCoeur ? (
                          <span className="star"> ★</span>
                        ) : null}
                      </td>
                      <td>
                        <span className={`badge ${type.badgeClass}`}>
                          {type.label}
                        </span>
                      </td>
                      <td>É{position.takenAtStep + 1} → fin</td>
                      <td className="r">{euros(position.investedCents)}</td>
                      <td className="r up">
                        {gainEncaisse > 0 ? "+" : ""}
                        {euros(gainEncaisse)}
                      </td>
                      <td className="r">
                        <span className={net >= 0 ? "up" : "down"}>
                          <b>
                            {net >= 0 ? "+" : "−"}
                            {percent(Math.abs(resultat))}
                          </b>
                          {position.status === "LOST" ? " (perdue)" : ""}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                <tr className="total">
                  <td>Trésorerie finale</td>
                  <td colSpan={4}>gains réinvestis au fil de la simulation</td>
                  <td className="r">
                    <b>{euros(valeurFinale)}</b>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small" style={{ margin: "10px 0 0" }}>
          Chaque ligne renvoie au journal complet des flux datés (portefeuille)
          et aux événements révélés pendant la session. Le gain d&apos;une
          affaire perdue est limité aux flux encaissés avant l&apos;incident.
        </p>
      </div>

      <div className="card" id="classement">
        <h2 className="card-t">Classement du club</h2>
        <div className="table-wrap">
          <table className="fin-table">
            <tbody>
              {classement.map((membre, index) => (
                <tr key={membre.id} className={membre.id === membership.id ? "me" : ""}>
                  <td className="rank-num">{index + 1}</td>
                  <td>
                    {membre.user.firstName} {membre.user.lastName}
                    {membre.id === membership.id ? " (vous)" : ""}
                  </td>
                  <td className="r">
                    <b>{euros(membre.cashCents)}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small" style={{ margin: "10px 0 0" }}>
          Valeur finale = trésorerie après résolution complète : les positions
          sont soldées, tous les flux sont versés. La trésorerie dormante
          n&apos;a pas rapporté (coût de l&apos;inaction).
        </p>
      </div>

      <div className="ordre-actions">
        <Link className="pbtn ghost" href="/portefeuille">
          Revoir mon portefeuille
        </Link>
      </div>

      <p className="ordre-note">
        Simulation pédagogique : montants fictifs, sans valeur contractuelle
        ni promesse de gain.
      </p>
    </PlayerShell>
  );
}
