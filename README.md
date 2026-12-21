# SylvaGreen Club

Application web du jeu de simulation d'investissement SylvaGreen : clubs
investisseurs, prise de positions sur des affaires (crédit-bail, capital),
reporting des gains en temps réel, back office animateur.

À terme : PWA puis application mobile, avec un mode simulation (par défaut,
apprentissage obligatoire) et un mode réel (investissements réels sur le fonds
SylvaGreen Capital). Ce dépôt démarre par le mode simulation.

## Briques du chantier

| Brique | Contenu | État |
|---|---|---|
| S1 | Socle technique : Next.js + Prisma + CI | en place |
| S2 | Authentification (code session 6 chiffres, inscription, rôles joueur / animateur) | en place |
| S3 | Modèles du jeu : affaires, échéanciers, événements, positions, jalons, trésorerie | en place |
| S4 | Socle UI joueur : charte maquette, navigation 5 onglets, bandeau d'étapes, KPIs, cartes affaires | en place |
| S5 | Moteur de simulation : échéanciers par souscripteur, transformations d'événements, résolution par pas rejouable, barrière animateur, chrono | en place |
| S6 | Passation d'ordre : fiche affaire (FO-2), écran d'ordre (FO-3), panier de l'étape, bouton unique « Valider / Éditer / Je passe », barrière de confirmations | en place |
| S7+ | Portefeuille & gains, guide/documents, back office animateur complet | à venir |
| C1 | Chantier « Clubs investisseurs » : modèle de données (Club, ClubAffaire, JoueurPotentiel, ClubMembre) + seed démo | en place |
| C2 | Dataset des 96 départements (contiguïté, régions, tracés SVG) + champs géo du stock ReadyDeal ; la carte CLB-1 vit dans le back-office Zoho (spec clubs v3.1, D-CLB0b) | en place |
| C7 | Préparation du mode actif (spec clubs v3.1 §8bis) : flag `federee` sur les affectations d'affaires, tampon `AnimateurPotentiel` (R-CLB-11, un seul animateur par club) et base de souscriptions unique `Souscription` (R-CLB-9, affaires fédérées multi-clubs) ; les écrans ADM-1/ADM-2 vivent dans le back-office Zoho | en place |
| C8 | Vitrine régionale du club (CLB-V, page `/vitrine` : carte de la région depuis le dataset des départements, clubs de la région, affaires fédérées en cours de souscription) + parcours KYC du joueur (R-CLB-10 : IBAN de simulation, 6e critère d'apprentissage du mode actif) | en place |
| C10 | BO animateur « Mon club » (ANIM-1, page `/mon-club` : affaires affectées et retrait réversible R-CLB-4, catalogue éligible LOCALE/VOISINAGE R-CLB-15, blocage de membres motivé et tracé R-CLB-14, sessions et code d'activation en lecture, filtrage serveur par club) + codes d'activation de club (R-CLB-12 : `Club.activationCode` unique, traçabilité `ClubActivationUsage` de chaque tentative) + éligibilité d'activation côté joueur (R-CLB-13 : club de son département → membre principal, invitation → confirmation, tout autre code refusé) + entrée BO animateur par email et code animateur personnel (`AnimateurPotentiel.codeAnimateur`) | en place |
| M-SPV | Moteur du modèle métier RÉEL V3 « marge canalisée » (v3.16.0) : loyers réels du chiffrage transportés par le BO Zoho (loyer client, loyer bancaire, VR, part club), échéancier V3 des crédits-bails chiffrés (apport unique, marge SPV mensuelle, restitution au closing), TRI annuel réel calculé sur les flux, ventilation FO-2 et journal pédagogiques | en place |

La spécification détaillée et les maquettes sont conservées hors dépôt.

> C10 : migration additive — après `git pull`, lancer `npm run db:push`
> (champs `Club.activationCode`, `AnimateurPotentiel.codeAnimateur`,
> motifs de blocage sur `ClubMembre`, table `ClubActivationUsage`).
> Les codes d'activation et les codes animateurs se génèrent depuis
> l'écran Administrateur du back-office Zoho (brique C10b).
>
> C10.1 (retour Olivier 12/12) : `AnimateurPotentiel.prenom` (nullable)
> — même discipline que les joueurs, deux animateurs peuvent porter le
> même nom de famille ; le tri est nom puis prénom, l'affichage
> « NOM Prénom ». Après `git pull` : `npm run db:push` (additif, sans
> perte), le flux n°3 du BO Zoho (v0.14.0) alimente le prénom au
> prochain envoi.
>
> C10.2 (recette 12/12) : nom de cookie de session dédié
> « sgclub.session-token » — jeu et BO Zoho sur localhost partageaient
> le nom par défaut d'Auth.js (les cookies ignorent les ports), se
> connecter au jeu déconnectait le BO. Bouton « Déconnexion » dans le
> bandeau joueur (PlayerShell) et animateur (BoShell). Aucune
> migration ; après `git pull` : se reconnecter (le cookie change de
> nom).
>
> C10.3 (recette 12/12) : la vitrine CLB-V passe en deux colonnes —
> « Mon club » au tiers de la page, la carte sur les deux tiers à
> droite, toute la hauteur (460 px). La carte ne dessine plus la
> région entière mais le département du club + ses limitrophes
> (`voisinsDe`, zone « voisinage » R-CLB-1), zoomés par un viewBox
> calé sur eux, noms des départements posés dessus. Aucune migration.
>
> MOTEUR SPV — LOT 2 « MOTEUR V3 » FAIT (21/12, v3.16.0) : passage du
> modèle equity (le club finance 100 % du prix et encaisse le loyer
> brut : gains gonflés d'un facteur ~15) au MODÈLE MÉTIER RÉEL V3
> « marge canalisée » : dans le montage SPV 30/70, la banque finance
> 70 % de l'équipement et le club ne gagne que sa part (défaut 50 %,
> partage 50/50 Lesbats, `clubMarginPct` override par affaire côté BO)
> de la marge de taux entre le loyer client et le loyer bancaire.
> Quatre colonnes `loyerClientCents` / `loyerBanqueCents` / `vrCents` /
> `clubMarginPct` sur `Deal` ET `ReadyDeal` (transportées par le push
> BO v0.16.0 et le recalage) ; contrat d'entrée étendu ; `Simuler`
> génère l'échéancier V3 d'un crédit-bail chiffré par `buildSpvSchedule`
> (apport unique M0, marge nette mensuelle M1→M(durée) =
> (loyerClient − loyerBanque − apport/durée) × part club, closing =
> apport restitué + part club du surplus d'option, VR banque au barème
> 1 % du prêt) ; TRI ANNUEL RÉEL calculé sur les flux (fiche FO-2, à la
> place du TRI visé déclaratif) ; ventilation pédagogique « Où va le
> loyer du client » sur la fiche (garde crédit-bail chiffré) ; journal
> du portefeuille « Marge SPV » / « Restitution de l'apport + option
> de cession » ; seed démo recalé V3 (Lesbats écorceur et Séchoir
> DUPUY : marge nette club 164,04 € et 136,70 €/mois, TRI réel
> ~2,8 %/an). La règle v6 des gains est INTACTE : le netting au
> premier closing isole automatiquement le surplus, les marges échues
> comptent en gain entier. ⚠ Migration additive : après `git pull`,
> `npm install` + `npm run db:push` PUIS réinitialiser les sessions de
> démonstration (reset) et relancer `npm run db:seed` pour recaler les
> affaires démo au V3 ; les affaires réelles du stock (LES-001, MAT-001,
> MUT-001...) se re-simulent après le recalage côté BO (qui pousse les
> loyers du chiffrage CRM).

> RECETTE MOTEUR V3 (21/12, v3.17.0) : correctifs de la recette du stock
> réel (9 affaires re-poussées du CRM) : (1) retrait du stock — les
> simulations qui bloquent une ReadyDeal sont nommées par club et le
> bouton « Supprimer du stock et ses simulations » nettoie tout (drapeau
> forcer, cascade club par club sous withSessionLock, bump de chaque
> session concernée) ; (2) le crash de clé étrangère
> ClubAffaire_affaireId_fkey au retrait est réglé : les affectations
> club ↔ affaire partent avec la ReadyDeal, au retrait du stock comme à
> la suppression d'une copie ; (3) le champ Montant de l'éditeur passe
> en step any (le pas de 100 refusait tout montant non aligné, ex.
> l'apport 196 204,57 €) ; (4) le portefeuille ne déduit plus l'apport
> d'une affaire soldée dont le closing tombe au-delà de l'horizon de
> 120 mois (GAU-001 apparue au mois 72 : gains perçus pendant la
> période, restitution hors partie, stratégie du jeu). Fix majeur
> d'édition : updateDealAction reconstruit l'échéancier V3 d'un
> crédit-bail chiffré par buildSpvSchedule depuis les champs portés
> par la fiche en base (l'édition régénérait le profil illustratif et
> détruisait la marge canalisée). Aucune migration ; après git pull :
> npm run dev.

## Stack

- Next.js 15 (App Router) + TypeScript strict
- Auth.js (Authentification Credentials + rôles, sessions JWT)
- Prisma + PostgreSQL 17 (Docker en local)
- Zod pour la validation des données
- Mailpit comme bac à sable emails en développement
- Vitest pour les tests d'équivalence du moteur (Libsats/BGI)
- CI GitHub Actions : typecheck + tests moteur + build à chaque push et pull request

## Modèle de données du jeu (S3)

- `Deal` : affaire du catalogue (type crédit-bail / capital / prêt
  participatif, note /20, coup de cœur, profil de risque A/B/C, part de
  souscription : 10 % d'acompte en crédit-bail ou 50 000,00 € en capital,
  calendrier d'apparition par jalon).
- `ScheduleEntry` : échéancier contractuel (acomptes 30/20/20/20/10 %,
  loyers d'avancement, 60 loyers pleins, VR ≈ 1 %, sorties, dividendes),
  daté en mois simulés.
- `GameEvent` : événement scénarisé ancré sur l'échéancier, toujours
  exprimé comme une transformation (décaler, suspendre, réduire,
  augmenter, clôturer), jamais un chiffre brut.
- `Position` : prise de position d'un joueur (une par joueur et par
  affaire, ticket déterminé par l'affaire).
- `PlayerStep` / `SessionStep` : barrière à deux niveaux (confirmations
  des joueurs, validation animateur qui lance le calcul de l'étape).
- `CashTransaction` : journal de trésorerie daté (souscriptions, flux,
  événements) pour la courbe de valeur et les historiques.
- `ClubSession.stepDurationMonths` : pas de simulation paramétrable
  (≈ 12 à 24 mois entre jalons).

Le moteur (application des échéanciers, transformations, résolution par
pas jusqu'à 10 ans) est la brique suivante.

## Prérequis

- Node.js 22 LTS
- Git
- Docker Desktop
- VS Code avec les extensions ESLint, Prettier, Prisma

## Installation locale (PowerShell, une commande par ligne)

```powershell
cd $HOME\Documents\projets
git clone https://github.com/olivierpellegrin-ops/sylvagreen-club.git
cd sylvagreen-club
Copy-Item .env.example .env
npm install
docker compose up -d
npm run db:push
npm run db:seed
npm run dev
```

Après `Copy-Item .env.example .env`, renseigner dans `.env` un `AUTH_SECRET`
généré localement (voir `docs/SECRETS.md`). Les autres valeurs par défaut
conviennent au développement local.

L'application démarre sur http://localhost:3500, l'interface Mailpit
sur http://localhost:8026.

## Jeu de données de démonstration

`npm run db:seed` crée, sans rien dupliquer :

- une session de club « Club Démo SylvaGreen » avec le code
  d'invitation **123456**, et ses jalons T0 à T4 ;
- un compte animateur de démonstration :
  `animateur.demo@sylvagreen.club` (rôle animateur) ;
- trois affaires de démonstration :
  - **Scierie Lesbats - écorceur** (crédit-bail, coup de cœur, note 18/20),
    au MODÈLE MÉTIER RÉEL V3 : équipement de 240 000,00 € financé à
    100 %, apport du club de 72 000,00 € (30 %, base de souscription),
    part de 7 200,00 € par souscripteur, prêt bancaire de 168 000,00 €
    (70 %) à 3,5 %, loyer client à 5,5 % (4 584,28 €/mois dont
    3 056,21 € de remboursement bancaire), VR 1 %, part club 50 % —
    marge SPV nette de 164,04 €/mois à l'échelle de l'affaire,
    restitution de l'apport à l'option de cession, TRI réel
    ~2,8 %/an, un événement retard de livraison ;
  - **Granulats BGI - relance** (prise de capital, note 16/20) : levée de
    500 000,00 € en 10 parts de 50 000,00 €, sortie à 7 ans au TRI 17 % ;
  - **Séchoir DUPUY** (crédit-bail V3, note 15/20) : programmée à T1
    (calendrier d'apparition), équipement de 200 000,00 €, apport de
    60 000,00 €, marge SPV nette de 136,70 €/mois.
- les données « Clubs investisseurs » : quatre clubs, dix joueurs
  potentiels, trois affaires du stock géolocalisées, et (brique C7)
  trois animateurs potentiels dont un **en poste** sur le club démo
  Corrèze — le reste de l'animation se pilote depuis le back-office
  Zoho (écrans ADM-1/ADM-2).

Les chiffres de ces affaires sont illustratifs, choisis pour être lisibles,
mais depuis la v3.16.0 leurs ordres de grandeur suivent le modèle métier
réel V3 (montage SPV 30/70, marge de taux, TRI ~2,8 %/an) ; les tests
d'équivalence du moteur (`lib/engine/schedule.test.ts`) verrouillent le
chiffrage de référence LES-001.

La première connexion avec votre propre email et le code 123456 déroule
l'inscription joueur (prénom, nom, téléphone facultatif, consentement) et
crédite l'enveloppe de départ de 200 000,00 € ; le catalogue apparaît
alors sur l'accueil.

## Ports locaux dédiés

La stack SylvaGreen Club n'utilise pas les ports standard, déjà occupés
sur le poste de développement par d'autres environnements (notamment la
stack Chemins et Fontaines) :

| Service | Port local |
|---|---|
| Application Next.js | 3500 |
| PostgreSQL 17 | 5433 |
| Mailpit SMTP | 1026 |
| Mailpit interface web | 8026 |

Le port de l'application est fixé dans les scripts npm (`next dev -p 3500`)
pour éviter la bascule automatique de Next.js vers un port de remplacement
lorsque le port standard est occupé.

## Règles du chantier

- Une brique = une branche + une pull request + CI verte avant merge.
- Jamais de secret dans le dépôt (voir `docs/SECRETS.md`).
- Comptes et services du chantier sous l'adresse
  olivier.pellegrin@sylvagreen-capital.fr (séparation stricte des
  environnements).
- Le fichier `package-lock.json` est committé après le premier
  `npm install` local (il dépasse la taille que l'outillage de push de
  l'agent traite de façon fiable). La CI passera de `npm install` à
  `npm ci` une fois le lock présent.

## Déploiement (à venir)

Phase simulation : Vercel + Neon (région Union européenne). Le dimensionnement
et le passage à un environnement national multi-clubs sont décrits dans la
spécification (annexe B).
