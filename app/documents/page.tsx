import Link from "next/link";

import { prisma } from "@/lib/db";
import { euros } from "@/lib/format";
import { currentStepOf, requirePlayer } from "@/lib/player";
import { INITIAL_CASH_CENTS } from "@/lib/simulation";

import PlayerShell from "@/components/player/PlayerShell";

// Onglet « Mes documents » (promesse des écrans FO-4 et FO-6, spec
// §3.5) : le journal de trésorerie COMPLET au fil de la partie
// (chaque écriture, mois simulé par mois simulé, triée par date),
// les confirmations d'ordre horodatées de chaque prise de position
// et les fiches des affaires touchées. Reportings de session et
// téléchargement PDF : brique T1 (boutons présents mais désactivés).

const TYPE_LABELS: Record<string, { label: string; badgeClass: string }> = {
  CREDIT_BAIL: { label: "Crédit-bail", badgeClass: "b-cb" },
  CAPITAL: { label: "Capital", badgeClass: "b-cap" },
  PRET_PARTICIPATIF: { label: "Prêt participatif", badgeClass: "b-cap" },
};

export default async function DocumentsPage() {
  const { user, membership } = await requirePlayer();
  const currentStep = currentStepOf(membership);
  const subtitle =
    currentStep === null
      ? `Partie terminée · mode simulation`
      : `Étape ${currentStep + 1}/5 · mode simulation`;

  const duration = membership.session.stepDurationMonths;
  const sessionStart = membership.session.createdAt;
  const simDate = (month: number): string =>
    new Intl.DateTimeFormat("fr-FR", {
      month: "short",
      year: "numeric",
    }).format(new Date(sessionStart.getFullYear(), sessionStart.getMonth() + month, 1));
  const dayFormatter = new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const timeFormatter = new Intl.DateTimeFormat("fr-FR", {
    hour: "2-digit",
    minute: "2-digit",
  });

  // Positions du joueur (une par affaire au plus) avec leur affaire,
  // et journal de trésorerie complet (le label de chaque écriture
  // contient déjà le nom de l'affaire, cf. lib/simulation.ts).
  const positions = await prisma.position.findMany({
    where: { membershipId: membership.id },
    include: { deal: true },
    orderBy: [{ takenAtStep: "asc" }, { confirmedAt: "asc" }],
  });
  const transactions = await prisma.cashTransaction.findMany({
    where: { membershipId: membership.id },
    orderBy: [{ monthIndex: "desc" }, { label: "asc" }],
  });

  // Journal mensuel : dotation initiale + chaque écriture du journal,
  // la plus récente en tête (règle de tri d'Olivier, brique S7d).
  const journalRows = [
    ...transactions.map((transaction) => ({
      key: transaction.id,
      month: transaction.monthIndex,
      label: transaction.label ?? "Flux de trésorerie",
      amountCents: transaction.amountCents,
    })),
    {
      key: "dotation",
      month: 0,
      label: "Dotation initiale (enveloppe de départ)",
      amountCents: INITIAL_CASH_CENTS,
    },
  ].sort((a, b) => b.month - a.month || a.label.localeCompare(b.label));

  // Confirmations d'ordre : une ligne par prise de position, avec
  // l'étape et la date simulée de prise, la mise et les horodatages
  // réels de confirmation / reconfirmation.
  const confirmRows = positions.map((position) => ({
    id: position.id,
    dealId: position.dealId,
    dealName: position.deal.name,
    step: position.takenAtStep,
    investedCents: position.investedCents,
    confirmedAt: position.confirmedAt,
    reconfirmedAt: position.reconfirmedAt,
  }));

  // Fiches des affaires touchées, de la mieux notée à la moins bien
  // notée (une position = une affaire, pas de doublon possible).
  const dealRows = positions
    .map((position) => position.deal)
    .sort((a, b) => b.credibilityNote - a.credibilityNote);

  return (
    <PlayerShell
      active="documents"
      userName={user.name ?? ""}
      subtitle={subtitle}
    >
      <div className="card">
        <h2 className="card-t">Journal de trésorerie — détail mensuel</h2>
        <div className="journal-wrap">
          <table className="fin-table">
            <thead>
              <tr>
                <th className="j-date">Date simulée</th>
                <th>Libellé</th>
                <th className="r">Montant</th>
              </tr>
            </thead>
            <tbody>
              {journalRows.map((row) => (
                <tr key={row.key}>
                  <td className="j-date">
                    É{Math.floor(row.month / duration) + 1} ·{" "}
                    {simDate(row.month)}
                  </td>
                  <td>{row.label}</td>
                  <td className="r">
                    <span className={row.amountCents >= 0 ? "up" : "down"}>
                      {row.amountCents >= 0 ? "+" : "−"}
                      {euros(Math.abs(row.amountCents))}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small" style={{ margin: "10px 0 0" }}>
          Chaque écriture de la partie, triée par date simulée (la plus
          récente en haut). Le journal est recalculé depuis l&apos;origine
          à chaque validation d&apos;étape : les écritures passées
          redonnent toujours l&apos;état exact de votre trésorerie.
        </p>
      </div>

      <div className="grid2">
        <div className="card">
          <h2 className="card-t">Mes confirmations d&apos;ordre</h2>
          {confirmRows.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Aucune prise de position pour l&apos;instant. Vos ordres et
              leurs horodatages seront archivés ici, étape par étape.
            </p>
          ) : (
            <div className="table-wrap">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Affaire</th>
                    <th>Prise à</th>
                    <th className="r">Mise engagée</th>
                    <th>Confirmée le</th>
                  </tr>
                </thead>
                <tbody>
                  {confirmRows.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link href={`/affaires/${row.dealId}`}>
                          {row.dealName}
                        </Link>
                      </td>
                      <td className="j-date">
                        É{row.step + 1} · {simDate(row.step * duration)}
                      </td>
                      <td className="r">{euros(row.investedCents)}</td>
                      <td className="j-date" style={{ width: "auto" }}>
                        {dayFormatter.format(row.confirmedAt)} à{" "}
                        {timeFormatter.format(row.confirmedAt)}
                        {row.reconfirmedAt ? (
                          <>
                            <br />
                            <span className="muted small">
                              reconfirmée le {dayFormatter.format(row.reconfirmedAt)}{" "}
                              à {timeFormatter.format(row.reconfirmedAt)}
                            </span>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted small" style={{ margin: "10px 0 0" }}>
            Chaque prise de position est horodatée en temps réel. Vous
            restez libre d&apos;éditer et de reconfirmer jusqu&apos;à la
            validation de l&apos;étape par l&apos;animateur.
          </p>
        </div>

        <div className="card">
          <h2 className="card-t">Fiches affaires touchées</h2>
          {dealRows.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              Les fiches des affaires sur lesquelles vous prendrez position
              seront rassemblées ici.
            </p>
          ) : (
            <div className="table-wrap">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Affaire</th>
                    <th>Produit</th>
                    <th className="r">Note · risque</th>
                  </tr>
                </thead>
                <tbody>
                  {dealRows.map((deal) => {
                    const type =
                      TYPE_LABELS[deal.type] ??
                      { label: deal.type, badgeClass: "b-cap" };
                    return (
                      <tr key={deal.id}>
                        <td>
                          <Link href={`/affaires/${deal.id}`}>{deal.name}</Link>
                        </td>
                        <td>
                          <span className={`badge ${type.badgeClass}`}>
                            {type.label}
                          </span>
                        </td>
                        <td className="r">
                          {deal.credibilityNote}/20 · {deal.riskProfile}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted small" style={{ margin: "10px 0 0" }}>
            La fiche complète (bénéficiaire, montage, timeline) suit
            l&apos;affaire au fil de la simulation : chaque ligne ouvre la
            fiche à jour.
          </p>
        </div>
      </div>
    </PlayerShell>
  );
}
