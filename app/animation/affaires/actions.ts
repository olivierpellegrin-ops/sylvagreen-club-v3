"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAnimatorSessionId } from "@/lib/animSession";
import { bumpRevision } from "@/lib/realtime";
import { prisma, withSessionLock } from "@/lib/db";
import {
  buildSpvSchedule,
  buildStandardSchedule,
  standardPartCents,
} from "@/lib/engine/schedule";
import { affairesHref, formContext, parseDealForm } from "@/lib/dealForm";
import { canForceCloseDeal, canReopenDeal, isDealEditable } from "@/lib/dealGuards";

// Actions des affaires SIMULÉES du club (brique G3, pop-up bloquante
// BO-10 v2, spec §6.3) : la sauvegarde d'une affaire éditable
// (updateDealAction) régénère son échéancier standard et remplace son
// script d'événements ; Forcer la clôture et Rouvrir restent les
// règles du jeu d'avant la fusion (S10l). L'ancienne action
// createDealAction (« + Nouvelle affaire ») est SUPPRIMÉE (arbitrage
// D-G4) : la création manuelle passe par Dupliquer dans la pop-up,
// qui pose une copie NOUVELLE dans le stock (actions-stock.ts).
// La validation du formulaire vit dans lib/dealForm.ts (module pur,
// partagé avec la sauvegarde du stock).

// Brique C11 : la session à animer vient de l'environnement animateur
// (lib/animSession), plus du JWT joueur.

// Édition d'une affaire simulée ÉDITABLE (pop-up BO-10 v2, état 2 de
// la maquette) : tant qu'aucun joueur n'a pris position et qu'aucune
// écriture de trésorerie n'existe, l'animateur peut corriger la carte
// d'identité, le calibrage, la région et le script d'événements.
// Sont éditables : une affaire PROGRAMMÉE (pas encore apparue) et une
// affaire OUVERTE sans position ni écriture — les affaires de départ
// (appearAtStep 0) restent OPEN après un reset, elles doivent rester
// corrigeables en toute période du jeu (retour Olivier 04/12).
// L'échéancier standard est REGENERÉ (le calibrage change les
// acomptes et les loyers) et les événements sont REMPLACÉS. Une
// affaire où des positions vivent (OPEN souscrite, CLOSED, LOST)
// garde son échéancier : le réécrire réécrirait l'histoire du journal
// de trésorerie — la pop-up l'affiche alors en lecture seule (R4) et
// cette action refuse quand même, la garde serveur ne fait confiance
// à personne.
export async function updateDealAction(
  dealId: string,
  formData: FormData
): Promise<void> {
  const sessionId = await requireAnimatorSessionId();
  const context = formContext(formData);

  const parsed = parseDealForm(formData);
  if (parsed === null) {
    redirect(
      `/animation/affaires?edit=deal:${dealId}&statut=invalide&${new URLSearchParams(
        context
      ).toString()}`
    );
  }
  const { input, region, isCoupDeCoeur, events } = parsed;

  // Calibrage moteur (retour Olivier 07/12) : le champ du formulaire
  // est le MONTANT SOUSCRIT en euros, identique au FO (acompte du
  // montage en crédit-bail) — conversion centimes ×100 pour tous
  // les types, plus aucune dérivation par type.
  const targetAmountCents = Math.round(input.amountEuros * 100);
  const partPerSubscriberCents = standardPartCents(targetAmountCents);

  const schedule = buildStandardSchedule({
    type: input.type,
    targetAmountCents,
    expectedTriPercent: input.expectedTriPercent,
    durationMonths: input.durationMonths,
  });
  if (schedule.length === 0) {
    redirect(
      `/animation/affaires?edit=deal:${dealId}&statut=invalide&${new URLSearchParams(
        context
      ).toString()}`
    );
  }

  // Bug 5 (21/12, question « part club » d'Olivier) : un CRÉDIT-BAIL
  // chiffré (moteur SPV V3, marge canalisée) doit garder son
  // échéancier RÉEL à l'édition. La régénération seule ci-dessus
  // reconstruisait le profil illustratif equity et détruisait
  // silencieusement la marge canalisée (gains ~×15). Les loyers
  // réels et la part club (clubMarginPct) vivent sur la fiche en
  // base, le formulaire ne les porte pas : on relit l'affaire sous
  // le verrou et on essaie buildSpvSchedule D'ABORD, exactement
  // comme le chemin du stock (« Simuler dans ce club »). Repli
  // illustratif si l'affaire n'est pas chiffrée ou si le calibrage
  // est invalide.
  let scheduleV3 = schedule;

  // Synchronisation (03/12) : l'affaire est relue sous le verrou, le
  // jalon ouvert aussi ; l'édition (statut, échéancier regénéré,
  // événements remplacés) se joue dans la même transaction — elle ne
  // peut pas s'entrelacer avec une prise de position ni avec une
  // validation d'étape.
  await withSessionLock(sessionId, async (tx) => {
    const deal = await tx.deal.findUnique({
      where: { id: dealId },
    });
    if (!deal || deal.sessionId !== sessionId) {
      throw new Error("Affaire inconnue dans cette session.");
    }
    // Retour Olivier 04/12 : une affaire OUVERTE sans aucune position
    // ni écriture de trésorerie reste éditable — les affaires de
    // départ (appearAtStep 0) sinon restaient inéditables en toute
    // période du jeu, le reset les laissant OPEN. Dès qu'un joueur y
    // souscrit, l'échéancier ne se réécrit plus (le journal fait
    // foi) ; les affaires closes ou perdues restent figées.
    let positionsCount = 0;
    let transactionsCount = 0;
    if (deal.status === "OPEN") {
      positionsCount = await tx.position.count({ where: { dealId: deal.id } });
      transactionsCount = await tx.cashTransaction.count({
        where: { dealId: deal.id },
      });
    }
    const editable = isDealEditable(
      deal.status,
      positionsCount,
      transactionsCount
    );
    if (!editable) {
      throw new Error(
        "Seule une affaire sans souscription vivante peut être éditée : des joueurs y ont déjà pris position."
      );
    }
    // Moteur SPV (bug 5) : édition d'un crédit-bail chiffré — l'échéancier
    // V3 « marge canalisée » est reconstruit depuis les loyers réels et la
    // part club PORTÉS PAR LA FICHE (le formulaire n'édite pas ces champs,
    // ils survivent à l'enregistrement). Repli implicite sur le profil
    // illustratif calculé plus haut si le calibrage est incomplet.
    if (input.type === "CREDIT_BAIL") {
      const pretBancaireCents =
        deal.financedAmountCents !== null
          ? deal.financedAmountCents -
            (deal.contributionCents ?? targetAmountCents)
          : null;
      const spv = buildSpvSchedule({
        targetAmountCents,
        loyerClientCents: deal.loyerClientCents,
        loyerBanqueCents: deal.loyerBanqueCents,
        vrClientCents: deal.vrCents,
        clubMarginPct: deal.clubMarginPct,
        pretBancaireCents,
        durationMonths: input.durationMonths,
      });
      if (spv.length > 0) {
        scheduleV3 = spv;
      }
    }
    const openStep = await tx.sessionStep.findFirst({
      where: { sessionId, status: "OPEN" },
      orderBy: { step: "asc" },
    });
    const status =
      openStep !== null && input.appearAtStep <= openStep.step
        ? ("OPEN" as const)
        : ("PROGRAMMED" as const);

    await tx.deal.update({
      where: { id: deal.id },
      data: {
        name: input.name,
        beneficiary: input.beneficiary,
        activityDescription: input.activityDescription,
        assetDescription: input.assetDescription,
        type: input.type,
        isCoupDeCoeur,
        credibilityNote: input.credibilityNote,
        riskProfile: input.riskProfile,
        targetAmountCents,
        partPerSubscriberCents,
        expectedTriPercent: input.expectedTriPercent,
        durationMonths: input.durationMonths,
        appearAtStep: input.appearAtStep,
        status,
        // Région administrative (brique G3, spec §5) : la copie du
        // club reste géolocalisée même après retouche à l'édition.
        region,
      },
    });
    // Échéancier regénéré et script d'événements remplacé : une
    // affaire éditable n'a ni position ni écriture de trésorerie,
    // tout peut être réécrit sans toucher à l'histoire.
    await tx.scheduleEntry.deleteMany({ where: { dealId: deal.id } });
    await tx.scheduleEntry.createMany({
      data: scheduleV3.map((entry) => ({ ...entry, dealId: deal.id })),
    });
    await tx.gameEvent.deleteMany({ where: { dealId: deal.id } });
    if (events.length > 0) {
      await tx.gameEvent.createMany({
        data: events.map((event) => ({
          dealId: deal.id,
          anchorMonth: event.anchorMonth,
          type: event.type,
          label: event.label,
          transformation: event.transformation,
          transformationParam: event.transformationParam,
        })),
      });
    }
  });

  await bumpRevision(sessionId);
  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
  revalidatePath("/");
  redirect(affairesHref(context));
}

// Clôture FORCÉE par l'animateur (passe S10l, retour tablette
// d'Olivier 01/12) : dans la vraie vie, une levée de capital a une
// deadline — les 20 % que personne n'a pris restent à la charge du
// client, l'affaire est bouclée au niveau atteint. L'animateur
// ferme l'affaire à son pourcentage ACTUEL : plus aucune
// souscription ni complément possible, les positions existantes
// gardent leurs droits (flux et gains au prorata de leur part).
// Une affaire fermée sous 100 % est signalée « close · forcée » ; le
// bouton Rouvrir de la pop-up la rouvre tant que le jalon n'est pas
// validé.
export async function forceCloseDealAction(dealId: string): Promise<void> {
  const sessionId = await requireAnimatorSessionId();

  // Synchronisation (03/12) : relecture sous le verrou — la clôture
  // ne peut pas s'entrelacer avec une prise de position sur l'affaire
  // ni avec une validation d'étape.
  await withSessionLock(sessionId, async (tx) => {
    const deal = await tx.deal.findUnique({
      where: { id: dealId },
      include: { positions: true },
    });
    if (!deal || deal.sessionId !== sessionId) {
      throw new Error("Affaire inconnue dans cette session.");
    }
    if (!canForceCloseDeal(deal.status)) {
      throw new Error("Seule une affaire ouverte peut être clôturée.");
    }

    await tx.deal.update({
      where: { id: deal.id },
      data: { status: "CLOSED" },
    });
  });

  await bumpRevision(sessionId);
  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
  revalidatePath("/");
  revalidatePath(`/affaires/${dealId}`);
}

// Réouverture d'une affaire clôturée de force (fermée sous 100 %) :
// l'animateur fait machine arrière tant que le jalon n'est pas
// validé — les joueurs peuvent à nouveau la compléter. Une affaire
// close à 100 % par remplissage ne se rouvre PAS d'ici : c'est le
// retrait/la baisse d'une position du jalon courant qui la rouvre
// (règle du jeu, moteur).
export async function reopenDealAction(dealId: string): Promise<void> {
  const sessionId = await requireAnimatorSessionId();

  // Synchronisation (03/12) : relecture sous le verrou — la
  // réouverture (place remise en jeu) ne peut pas s'entrelacer avec
  // une prise de position ni avec une validation d'étape.
  await withSessionLock(sessionId, async (tx) => {
    const deal = await tx.deal.findUnique({
      where: { id: dealId },
      include: { positions: true },
    });
    if (!deal || deal.sessionId !== sessionId) {
      throw new Error("Affaire inconnue dans cette session.");
    }
    const souscritCents = deal.positions.reduce(
      (sum, position) => sum + position.investedCents,
      0
    );
    if (!canReopenDeal(deal.status, souscritCents, deal.targetAmountCents)) {
      throw new Error(
        "Seule une affaire clôturée sous 100 % (forçage animateur) peut être rouverte."
      );
    }

    await tx.deal.update({
      where: { id: deal.id },
      data: { status: "OPEN" },
    });
  });

  await bumpRevision(sessionId);
  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
  revalidatePath("/");
  revalidatePath(`/affaires/${dealId}`);
}

// Suppression d'une affaire simulée du club (retour Olivier 06/12) :
// les vieilles affaires concrétisées ou refusées (manque
// d'investisseurs, etc.) doivent pouvoir être retirées du jeu, et
// surtout du mode actif. Tout l'historique part avec l'affaire :
// positions, écritures de trésorerie, échéancier, script. La case
// « Replacer » de la pop-up de confirmation garde l'affaire
// d'origine au stock des prêtes à simuler (réutilisable dans
// n'importe quel club) ; décochée, l'origine est AUSSI retirée du
// stock, sauf si un autre club l'a simulée (sa copie continue de
// vivre). Le schéma ne cascade pas : les enfants sont supprimés
// explicitement dans la même transaction.
export async function deleteDealAction(
  dealId: string,
  formData: FormData
): Promise<void> {
  const sessionId = await requireAnimatorSessionId();
  const context = formContext(formData);
  const replacer = formData.get("replacer") === "on";

  let sourceReadyDealId: string | null = null;

  // Synchronisation : la suppression ne peut pas s'entrelacer avec
  // une prise de position ni une validation d'étape.
  await withSessionLock(sessionId, async (tx) => {
    const deal = await tx.deal.findUnique({
      where: { id: dealId },
      select: { id: true, sessionId: true, readyDealId: true },
    });
    if (!deal || deal.sessionId !== sessionId) {
      throw new Error("Affaire inconnue dans cette session.");
    }
    sourceReadyDealId = deal.readyDealId;

    await tx.cashTransaction.deleteMany({ where: { dealId: deal.id } });
    await tx.position.deleteMany({ where: { dealId: deal.id } });
    await tx.gameEvent.deleteMany({ where: { dealId: deal.id } });
    await tx.scheduleEntry.deleteMany({ where: { dealId: deal.id } });
    await tx.deal.delete({ where: { id: deal.id } });
  });

  // Destin de l'affaire d'origine du stock (mode actif). Le tampon
  // ne porte pas de clé étrangère vers les copies : un autre club
  // peut avoir simulé la même affaire, sa copie doit vivre.
  if (sourceReadyDealId !== null) {
    if (replacer) {
      // Replacer : l'origine reste au stock, PRÊTE à être re-simulée
      // dans n'importe quel club (idempotent — elle l'est déjà).
      await prisma.readyDeal.updateMany({
        where: { id: sourceReadyDealId },
        data: { status: "READY" },
      });
    } else {
      // Nettoyage complet : plus aucune copie nulle part, le stock
      // du mode actif rend l'affaire aussi.
      const autresCopies = await prisma.deal.count({
        where: { readyDealId: sourceReadyDealId },
      });
      if (autresCopies === 0) {
        // C1/C7 : les affectations ClubAffaire référencent la
        // ReadyDeal par clé étrangère — elles partent avec l'affaire
        // (sinon PostgreSQL refuse, contrainte ClubAffaire_affaireId_fkey,
        // même bug que le retrait du stock 21/12).
        await prisma.clubAffaire.deleteMany({
          where: { affaireId: sourceReadyDealId },
        });
        await prisma.readyDeal.deleteMany({
          where: { id: sourceReadyDealId },
        });
      }
    }
  }

  await bumpRevision(sessionId);
  revalidatePath("/animation/affaires");
  revalidatePath("/animation");
  revalidatePath("/");
  redirect(affairesHref(context));
}
