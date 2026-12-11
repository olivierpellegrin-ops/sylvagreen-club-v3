// Jeu de données de démonstration local :
// - une session de club avec le code d'invitation 123456
// - un compte animateur de démonstration rattaché à cette session
// - les jalons T0 à T4 de la session
// - trois affaires de démonstration avec échéanciers et événements
// Idempotent : relancer npm run db:seed ne duplique rien.
//
// NB : les chiffres des affaires de démonstration sont illustratifs,
// choisis pour être lisibles. Le calibrage exact du modèle Lesbats
// (acomptes, avancement, loyers, VR) et les tests d'équivalence
// arrivent avec le moteur (brique M1).

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const CODE = "123456";
const ANIMATOR_EMAIL = "animateur.demo@sylvagreen.club";

// Acomptes de fabrication : 30/20/20/20/10 % (spec §5.1).
function acomptes(totalCents) {
  const parts = [0.3, 0.2, 0.2, 0.2, 0.1];
  return parts.map((part, index) => ({
    monthIndex: index,
    phase: "ACOMPTE",
    label: "Acompte de fabrication (" + Math.round(part * 100) + " %)",
    amountCents: Math.round(totalCents * part),
  }));
}

// Échéancier de crédit-bail : 5 acomptes, 5 loyers d'avancement,
// 60 loyers pleins, option de cession (VR ≈ 1 % de la mise).
function creditBailSchedule(acompteCents, avancementCents, loyerCents, vrCents) {
  const entries = acomptes(acompteCents);
  for (let month = 5; month < 10; month++) {
    entries.push({
      monthIndex: month,
      phase: "AVANCEMENT",
      label: "Loyer d'avancement sur encours débloqué",
      amountCents: avancementCents,
    });
  }
  for (let index = 0; index < 60; index++) {
    entries.push({
      monthIndex: 10 + index,
      phase: "LOYER",
      label: "Loyer plein",
      amountCents: loyerCents,
    });
  }
  entries.push({
    monthIndex: 70,
    phase: "VR",
    label: "Option de cession (VR ≈ 1 % de la mise)",
    amountCents: vrCents,
  });
  return entries;
}

// Empreinte d'un échéancier (mois|phase|montant), indépendante de
// l'ordre : détecte un calibrage périmé dans une base de démonstration.
function scheduleFingerprint(entries) {
  return entries
    .map((entry) => entry.monthIndex + "|" + entry.phase + "|" + entry.amountCents)
    .sort()
    .join(";");
}

async function upsertDeal(sessionId, identity, schedule, events) {
  let deal = await prisma.deal.findFirst({
    where: { sessionId, name: identity.name },
  });
  if (!deal) {
    deal = await prisma.deal.create({ data: { ...identity, sessionId } });
    console.log("Affaire créée : " + identity.name);
  } else {
    console.log("Affaire déjà présente : " + identity.name);
  }

  // L'échéancier est (re)créé s'il diffère du calibrage attendu : le
  // seed reste idempotent mais rattrape une base de démonstration
  // créée avec un calibrage antérieur (brique S5 : la souscription de
  // capital devient une échéance ACOMPTE au mois 0, convention moteur
  // « ACOMPTE = flux de souscription du joueur »).
  const existing = await prisma.scheduleEntry.findMany({
    where: { dealId: deal.id },
  });
  if (scheduleFingerprint(existing) !== scheduleFingerprint(schedule)) {
    await prisma.scheduleEntry.deleteMany({ where: { dealId: deal.id } });
    await prisma.scheduleEntry.createMany({
      data: schedule.map((entry) => ({ ...entry, dealId: deal.id })),
    });
    console.log(
      "Échéancier recalé sur le calibrage courant : " + identity.name
    );
  }

  // Événements idempotents par libellé (rattrapage si la liste évolue).
  for (const event of events) {
    const present = await prisma.gameEvent.findFirst({
      where: { dealId: deal.id, label: event.label },
    });
    if (!present) {
      await prisma.gameEvent.create({ data: { ...event, dealId: deal.id } });
    }
  }
}

async function main() {
  // Session de démonstration
  let clubSession = await prisma.clubSession.findUnique({
    where: { invitationCode: CODE },
  });
  if (!clubSession) {
    clubSession = await prisma.clubSession.create({
      data: { name: "Club Démo SylvaGreen", invitationCode: CODE },
    });
    console.log("Session de démonstration créée : " + clubSession.name + " (code " + CODE + ")");
  } else {
    console.log("Session de démonstration déjà présente (code " + CODE + ")");
  }

  // Animateur de démonstration
  let animator = await prisma.user.findUnique({
    where: { email: ANIMATOR_EMAIL },
  });
  if (!animator) {
    animator = await prisma.user.create({
      data: {
        email: ANIMATOR_EMAIL,
        firstName: "Anim",
        lastName: "Démo",
        role: "ANIMATOR",
        consentAt: new Date(),
      },
    });
    console.log("Compte animateur de démonstration créé : " + ANIMATOR_EMAIL);
  }

  const membership = await prisma.membership.findUnique({
    where: {
      userId_sessionId: { userId: animator.id, sessionId: clubSession.id },
    },
  });
  if (!membership) {
    await prisma.membership.create({
      data: { userId: animator.id, sessionId: clubSession.id },
    });
    console.log("Animateur de démonstration rattaché à la session.");
  }

  // Jalons T0 à T4 de la session
  for (let step = 0; step <= 4; step++) {
    await prisma.sessionStep.upsert({
      where: { sessionId_step: { sessionId: clubSession.id, step } },
      create: { sessionId: clubSession.id, step },
      update: {},
    });
  }
  console.log("Jalons T0 à T4 prêts.");

  // Affaire 1 : crédit-bail coup de cœur (présente dès T0)
  await upsertDeal(
    clubSession.id,
    {
      name: "Scierie Lesbats - écorceur",
      beneficiary: "Scierie Lesbats (scierie, Haute-Vienne)",
      activityDescription:
        "Scierie familiale spécialisée dans le débitage de chêne pour la menuiserie et la parqueterie, client récurrent du fonds.",
      assetDescription:
        "Écorceur neuf intégrant la ligne de préparation, montage et mise en service sur site.",
      type: "CREDIT_BAIL",
      isCoupDeCoeur: true,
      credibilityNote: 18,
      riskProfile: "A",
      targetAmountCents: 7200000,
      partPerSubscriberCents: 720000,
      expectedTriPercent: 11.8,
      durationMonths: 70,
      appearAtStep: 0,
      status: "OPEN",
    },
    creditBailSchedule(7200000, 100000, 265700, 144000),
    [
      {
        anchorMonth: 8,
        type: "RETARD",
        label: "Le fournisseur annonce un retard de livraison de l'écorceur.",
        transformation: "DELAY",
        transformationParam: 2,
        isRevealed: false,
      },
    ]
  );

  // Affaire 2 : prise de capital (présente dès T0)
  await upsertDeal(
    clubSession.id,
    {
      name: "Granulats BGI - relance",
      beneficiary: "Granulats BGI (granulateur, Gironde)",
      activityDescription:
        "Entreprise de production de granulats en relance, avec carnet de commandes reconstitué.",
      assetDescription:
        "Relance de l'outil de production et fonds de roulement, liquidité bloquée jusqu'à la sortie.",
      type: "CAPITAL",
      isCoupDeCoeur: false,
      credibilityNote: 16,
      riskProfile: "B",
      targetAmountCents: 50000000,
      partPerSubscriberCents: 5000000,
      expectedTriPercent: 17.0,
      durationMonths: 84,
      appearAtStep: 0,
      status: "OPEN",
    },
    // Convention moteur (S5) : la phase ACOMPTE est le flux de
    // souscription du joueur — ici la souscription de la levée, dont
    // chaque souscripteur porte 10 % (part de 50 000 €).
    [
      {
        monthIndex: 0,
        phase: "ACOMPTE",
        label: "Souscription de capital (part de 50 000 €)",
        amountCents: 50000000,
      },
      {
        monthIndex: 84,
        phase: "SORTIE",
        label: "Sortie de la participation au TRI annoncé (17 %)",
        amountCents: 141310000,
      },
    ],
    [
      {
        anchorMonth: 84,
        type: "SUCCES",
        label: "Cession de la participation au TRI annoncé.",
        transformation: "CLOSE",
        isRevealed: false,
      },
    ]
  );

  // Affaire 3 : crédit-bail programmé à T1 (calendrier d'apparition)
  await upsertDeal(
    clubSession.id,
    {
      name: "Séchoir DUPUY",
      beneficiary: "Menuiserie DUPUY (Corrèze)",
      activityDescription:
        "Menuiserie en croissance, besoin de séchage maîtrisé pour sécuriser ses approvisionnements.",
      assetDescription:
        "Séchoir à bois à haute température, installation et raccordements inclus.",
      type: "CREDIT_BAIL",
      isCoupDeCoeur: false,
      credibilityNote: 15,
      riskProfile: "B",
      targetAmountCents: 6000000,
      partPerSubscriberCents: 600000,
      expectedTriPercent: 11.5,
      durationMonths: 70,
      appearAtStep: 1,
      status: "PROGRAMMED",
    },
    creditBailSchedule(6000000, 90000, 221400, 120000),
    []
  );

  // ===================================================================
  // C1 — Données de démonstration « Clubs investisseurs » (spec v3.1).
  // Bloc idempotent : relancer le seed ne duplique rien.
  // Règle §5 : les sessions de démo RESTENT SANS club (aucun clubId
  // posé sur la session 123456) — le rapprochement session↔club
  // arrive avec la brique C4.
  // ===================================================================

  const clubsDemo = [
    { nom: "Club SylvaGreen Corrèze", codeDept: "19", ville: "Tulle", statut: "ANIME", horizonAnnee: 2026 },
    { nom: "Club SylvaGreen Dordogne", codeDept: "24", ville: "Périgueux", statut: "PROSPECT", horizonAnnee: 2027 },
    { nom: "Club SylvaGreen Gironde", codeDept: "33", ville: "Bordeaux", statut: "PROSPECT", horizonAnnee: 2027 },
    { nom: "Club SylvaGreen Haute-Vienne", codeDept: "87", ville: "Limoges", statut: "PROSPECT", horizonAnnee: 2027 },
  ];
  for (const c of clubsDemo) {
    const existing = await prisma.club.findFirst({ where: { nom: c.nom } });
    if (!existing) {
      await prisma.club.create({ data: { nom: c.nom, codeDept: c.codeDept, ville: c.ville, statut: c.statut, horizonAnnee: c.horizonAnnee } });
      console.log(`Club créé : ${c.nom}`);
    }
  }

  // Tampon de joueurs potentiels (symétrie avec le stock d'affaires) :
  // contacts issus de la prospection, aucun n'est encore membre d'un
  // club — le rattachement se fait depuis le back-office (C2/C3).
  const joueursDemo = [
    { zohoContactId: "DEMO-JP-001", nom: "Bernard", prenom: "Michel", email: "michel.bernard@demo.sylvagreen.club", codeDept: "19", ville: "Brive-la-Gaillarde", region: "Nouvelle-Aquitaine", source: "salon Bois Énergie" },
    { zohoContactId: "DEMO-JP-002", nom: "Laval", prenom: "Christine", email: "christine.laval@demo.sylvagreen.club", codeDept: "19", ville: "Tulle", region: "Nouvelle-Aquitaine", source: "recommandation" },
    { zohoContactId: "DEMO-JP-003", nom: "Moreau", prenom: "Philippe", email: "philippe.moreau@demo.sylvagreen.club", codeDept: "19", ville: "Ussel", region: "Nouvelle-Aquitaine", source: "LinkedIn" },
    { zohoContactId: "DEMO-JP-004", nom: "Roussel", prenom: "Nadine", email: "nadine.roussel@demo.sylvagreen.club", codeDept: "24", ville: "Périgueux", region: "Nouvelle-Aquitaine", source: "salon Bois Énergie" },
    { zohoContactId: "DEMO-JP-005", nom: "Faucilgan", prenom: "Marc", email: "marc.faucilgan@demo.sylvagreen.club", codeDept: "24", ville: "Bergerac", region: "Nouvelle-Aquitaine", source: "LinkedIn" },
    { zohoContactId: "DEMO-JP-006", nom: "Dubois", prenom: "Sylvie", email: "sylvie.dubois@demo.sylvagreen.club", codeDept: "33", ville: "Bordeaux", region: "Nouvelle-Aquitaine", source: "recommandation" },
    { zohoContactId: "DEMO-JP-007", nom: "Peyramaure", prenom: "Gérard", email: "gerard.peyramaure@demo.sylvagreen.club", codeDept: "33", ville: "Libourne", region: "Nouvelle-Aquitaine", source: "salon Bois Énergie" },
    { zohoContactId: "DEMO-JP-008", nom: "Thomas", prenom: "Élodie", email: "elodie.thomas@demo.sylvagreen.club", codeDept: "87", ville: "Limoges", region: "Nouvelle-Aquitaine", source: "LinkedIn" },
    { zohoContactId: "DEMO-JP-009", nom: "Chabrignac", prenom: "Franck", email: "franck.chabrignac@demo.sylvagreen.club", codeDept: "87", ville: "Saint-Léonard-de-Noblat", region: "Nouvelle-Aquitaine", source: "recommandation" },
    { zohoContactId: "DEMO-JP-010", nom: "Delmas", prenom: "Karine", email: "karine.delmas@demo.sylvagreen.club", codeDept: "16", ville: "Angoulême", region: "Nouvelle-Aquitaine", source: "salon Bois Énergie" },
  ];
  for (const j of joueursDemo) {
    const existing = await prisma.joueurPotentiel.findUnique({ where: { zohoContactId: j.zohoContactId } });
    if (!existing) {
      await prisma.joueurPotentiel.create({ data: { ...j, statut: "DISPONIBLE" } });
      console.log(`Joueur potentiel créé : ${j.prenom} ${j.nom}`);
    }
  }

  // ===================================================================
  // C2 — Affaires du stock géolocalisées. Trois affaires ReadyDeal
  // portant la maille départementale (spec clubs v3.1 §5) : le
  // payload géo du BO Zoho (C0) consommé par la carte CLB-1, qui vit
  // dans le back-office Zoho (D-CLB0b).
  // ===================================================================

  const affairesGeoDemo = [
    {
      zohoDealId: "DEMO-RD-001",
      name: "Scierie Lesbats — ligne écorçage",
      beneficiary: "Scierie Lesbats, Limoges (87)",
      region: "Nouvelle-Aquitaine",
      departement: "87",
      ville: "Limoges",
      gps: "45.83,1.26",
      productType: "CREDIT_BAIL",
      credibilityNote: 18,
      riskLevel: "B",
      favourite: true,
      targetAmountCents: 6000000,
      durationMonths: 60,
      targetIrr: 8.5,
      status: "READY",
    },
    {
      zohoDealId: "DEMO-RD-002",
      name: "Granulats BGI - relance",
      beneficiary: "Granulats BGI, Langon (33)",
      region: "Nouvelle-Aquitaine",
      departement: "33",
      ville: "Langon",
      gps: "44.55,-0.25",
      productType: "CAPITAL",
      credibilityNote: 14,
      riskLevel: "B",
      favourite: false,
      targetAmountCents: 4200000,
      durationMonths: 84,
      targetIrr: 9.2,
      status: "READY",
    },
    {
      zohoDealId: "DEMO-RD-003",
      name: "Séchoir DUPUY",
      beneficiary: "Scierie DUPUY, Tulle (19)",
      region: "Nouvelle-Aquitaine",
      departement: "19",
      ville: "Tulle",
      gps: "45.26,1.77",
      productType: "PRET_PARTICIPATIF",
      credibilityNote: 15,
      riskLevel: "A",
      favourite: false,
      targetAmountCents: 1800000,
      durationMonths: 48,
      targetIrr: 6.5,
      status: "NEW",
    },
  ];
  for (const a of affairesGeoDemo) {
    const existing = await prisma.readyDeal.findUnique({ where: { zohoDealId: a.zohoDealId } });
    if (!existing) {
      await prisma.readyDeal.create({ data: a });
      console.log(`Affaire du stock créée : ${a.name}`);
    }
  }

  // C2b (D-CLB0b, spec clubs v3.1) : le compte ADMIN de démonstration
  // créé par la brique C2 n'a plus lieu d'être dans le jeu — l'onglet
  // « Clubs » vit dans le back-office Zoho, le back-office du jeu est
  // strictement animateur. Nettoyage idempotent des installations
  // existantes.
  const adminDemo = await prisma.user.findUnique({
    where: { email: "admin.demo@sylvagreen.club" },
  });
  if (adminDemo) {
    await prisma.membership.deleteMany({ where: { userId: adminDemo.id } });
    await prisma.user.delete({ where: { id: adminDemo.id } });
    console.log("Compte admin de démonstration retiré (D-CLB0b) : admin.demo@sylvagreen.club");
  }

  // ===================================================================
  // C7 — Tampon des animateurs potentiels (spec clubs v3.1 §8bis,
  // R-CLB-11) + affectation d'un animateur au club démo Corrèze.
  // Bloc idempotent : relancer le seed ne duplique rien. Les écrans
  // ADM-1/ADM-2 vivent dans le BO Zoho ; l'animateur EN POSTE sert de
  // première matière à la liste.
  // ===================================================================

  const animateursDemo = [
    { nom: "Chastang", prenom: "Jean", email: "jean.chastang@demo.sylvagreen.club", codeDept: "19", disponibilite: "soirées et week-ends", statut: "EN_POSTE" },
    { nom: "Reyre", prenom: "Marie", email: "marie.reyre@demo.sylvagreen.club", codeDept: "24", disponibilite: "journée", statut: "DISPONIBLE" },
    { nom: "Lamothe", prenom: "Paul", email: "paul.lamothe@demo.sylvagreen.club", codeDept: "33", disponibilite: "week-end", statut: "DISPONIBLE" },
  ];
  for (const a of animateursDemo) {
    const existing = await prisma.animateurPotentiel.findUnique({
      where: { email: a.email },
    });
    if (!existing) {
      await prisma.animateurPotentiel.create({ data: a });
      console.log(`Animateur potentiel créé : ${a.nom}`);
    }
  }

  // R-CLB-11 : un seul animateur par club — le club démo Corrèze (ANIME)
  // porte le premier, les trois autres clubs restent sans animateur
  // (alerte « clubs sans animateur » de l'écran ADM-1 du BO Zoho).
  const clubCorreze = await prisma.club.findFirst({
    where: { nom: "Club SylvaGreen Corrèze" },
  });
  const animateurCorreze = await prisma.animateurPotentiel.findUnique({
    where: { email: "jean.chastang@demo.sylvagreen.club" },
  });
  if (clubCorreze && animateurCorreze && !clubCorreze.animateurId) {
    await prisma.club.update({
      where: { id: clubCorreze.id },
      data: { animateurId: animateurCorreze.id },
    });
    console.log("Animateur affecté au club démo Corrèze : " + animateurCorreze.nom);
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
