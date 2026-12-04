import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";

import EditorForm, { type EditorInitial } from "@/components/animation/EditorForm";

import { createDealAction, updateDealAction } from "../actions";

// Éditeur d'affaires du backoffice animateur (maquette BO-10) :
// spécification d'une affaire avant ou pendant la session — carte
// d'identité, calibrage (montant, part de 10 %, clôture à 10
// souscripteurs, apparition), script d'événements et échéancier
// standard rendu en mini-Gantt, recalculé en direct à la saisie.
// La soumission crée l'affaire complète dans la session.
//
// Passe S10n (retour d'Olivier) : l'éditeur se réutilise pour
// ÉDITER une affaire pas encore passée (?id=… : la carte est
// préremplie, la soumission met à jour l'affaire et regénère son
// échéancier) et pour DUPLIQUER une affaire (?duplicate=… : copie
// préremplie « (copie) », à renommer et ajuster — la soumission
// crée une affaire neuve). Sans paramètre : brouillon de démonstration.

export default async function EditeurPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; duplicate?: string }>;
}) {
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
    select: { id: true, stepDurationMonths: true },
  });
  if (!clubSession) {
    redirect("/login");
  }

  const params = await searchParams;
  const editId = typeof params.id === "string" ? params.id : null;
  const duplicateId =
    editId === null && typeof params.duplicate === "string"
      ? params.duplicate
      : null;

  // Mode édition / duplication : la carte d'identité, le calibrage et
  // le script d'événements de l'affaire source préremplissent
  // l'éditeur. L'édition est possible pour une affaire PROGRAMMÉE ou
  // OUVERTE sans souscription (retour Olivier 04/12 : les affaires de
  // départ restent éditables, reset compris) ; la duplication
  // accepte toute affaire de la session (elle crée une affaire neuve).
  if (editId === null && duplicateId === null) {
    return (
      <EditorForm
        action={createDealAction}
        stepDurationMonths={clubSession.stepDurationMonths}
      />
    );
  }

  const sourceId = editId ?? duplicateId;
  if (sourceId === null) {
    redirect("/animation/affaires");
  }
  const deal = await prisma.deal.findUnique({
    where: { id: sourceId },
    include: {
      events: true,
      _count: { select: { positions: true, cashTransactions: true } },
    },
  });
  if (!deal || deal.sessionId !== clubSession.id) {
    redirect("/animation/affaires");
  }
  const editable =
    deal.status === "PROGRAMMED" ||
    (deal.status === "OPEN" &&
      deal._count.positions === 0 &&
      deal._count.cashTransactions === 0);
  if (editId !== null && !editable) {
    // Affaire vivante : des joueurs y ont pris position, son
    // échéancier ne se réécrit plus (le bouton Éditer du backoffice
    // propose les mêmes affaires : garde de cohérence).
    redirect("/animation/affaires");
  }

  // Montant saisi recalculé depuis le montant souscrit (convention
  // S5) : en crédit-bail l'acompte vaut 10 % de l'équipement, en
  // capital/participatif la levée est le montant souscrit.
  const amountEuros =
    deal.type === "CREDIT_BAIL"
      ? Math.round(deal.targetAmountCents / 1000)
      : Math.round(deal.targetAmountCents / 100);

  const events = [...deal.events]
    .sort((a, b) => a.anchorMonth - b.anchorMonth)
    .slice(0, 3);

  const initial: EditorInitial = {
    name: duplicateId !== null ? `${deal.name} (copie)` : deal.name,
    beneficiary: deal.beneficiary,
    type: deal.type,
    activityDescription: deal.activityDescription,
    assetDescription: deal.assetDescription,
    credibilityNote: deal.credibilityNote,
    riskProfile: deal.riskProfile,
    isCoupDeCoeur: deal.isCoupDeCoeur,
    amountEuros,
    durationMonths: deal.durationMonths,
    expectedTriPercent: deal.expectedTriPercent,
    appearAtStep: deal.appearAtStep,
    events: events.map((event) => ({
      anchor: String(event.anchorMonth),
      type: event.type ?? "",
      label: event.label,
      transform: event.transformation,
      param:
        event.transformationParam === null ||
        event.transformationParam === undefined
          ? ""
          : String(event.transformationParam),
    })),
  };

  if (editId !== null) {
    return (
      <EditorForm
        action={updateDealAction.bind(null, deal.id)}
        initial={initial}
        subtitle={`Éditeur d'affaires — ${deal.name}`}
        submitLabel="Enregistrer les modifications"
        stepDurationMonths={clubSession.stepDurationMonths}
      />
    );
  }

  return (
    <EditorForm
      action={createDealAction}
      initial={initial}
      subtitle={`Éditeur d'affaires — copie de ${deal.name}`}
      submitLabel="Créer la copie"
      stepDurationMonths={clubSession.stepDurationMonths}
    />
  );
}
