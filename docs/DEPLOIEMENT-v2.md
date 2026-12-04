# Déploiement v2 « simulation en ligne » — runbook bêta

Production Vercel + Neon pour les bêta-testeurs (planning du 02/12,
phase 4). L'application ne demande que DEUX variables en production :
`DATABASE_URL` et `AUTH_SECRET`. Le SMTP (Mailpit en dev) attend la
brique T1, `APP_BASE_URL` n'est pas consommée par le code (Auth.js
tourne avec `trustHost: true`).

## Ordre des opérations (ne pas inverser)

### 1. Base Neon — CRITIQUE, irréversible

Créer le projet **avant tout le reste**, région **Francfort
`eu-central-1`** : la région n'est PAS modifiable après création et
les données des bêta-testeurs y resteront.

- neon.tech → compte « SylvaGreen Capital » → **New Project**
- Name : `sylvagreen-club` — Region : **Frankfurt (eu-central-1)**
- Une fois créé : **Connection Details** → copier la chaîne
  « Direct connection » (format
  `postgresql://user:password@ep-xxx.eu-central-1.aws.neon.tech/db?sslmode=require`).
  Pour la bêta on utilise la connexion directe partout (migration
  ET runtime) : volume bêta faible, un seul client par joueur.

### 2. Application Vercel

- vercel.com → compte « SylvaGreen Capital » → **Add New → Project**
- **Import** le repo `olivierpellegrin-ops/sylvagreen-club-v2`
- Framework preset : Next.js (auto-détecté) — ne rien changer
- **Environment Variables** (Production ET Preview) :
  - `DATABASE_URL` = la chaîne Neon copiée en 1
  - `AUTH_SECRET` = une valeur neuve :
    `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
    (NE PAS réutiliser le secret de dev local)
- **Deploy**. Le `postinstall` génère le client Prisma (config S1).
- NB : la CI GitHub ne typecheck PAS Prisma (pas de base sur son
  runner) : le build Vercel est le VRAI typecheck Prisma. Un échec
  au premier build est possible et se corrige en pushant un fix ; ne
  pas deviner, coller le log de l'erreur à l'agent.

### 3. Schéma + données dans la base distante (depuis le laptop)

Dans PowerShell, dans le dossier du clone, SANS toucher le `.env`
(gitigné) — variable posée juste pour les deux commandes :

```powershell
cd $HOME\Documents\projets\sylvagreen-club-v2
$env:DATABASE_URL = "coller-la-chaine-neon-ici"
npm run db:push
npm run db:seed
```

`db:push` crée les tables (dont `ClubSession.revision`), le seed
est idempotent : session « Club Démo SylvaGreen » code **123456** +
compte animateur de démo. Vérifier la sortie (tables créées, seed
OK), puis sortir du PowerShell (ou `Remove-Item Env:DATABASE_URL`)
pour ne pas perturber les prochaines commandes en local.

### 4. Test de fumée sur l'URL `*.vercel.app`

- `/login` : code `123456` + un email neuf → inscription joueur,
  enveloppe 200 000,00 € au catalogue.
- Compte animateur de démo → `/animation` : pastille
  **v2.0.0 · simulation en ligne** dans le bandeau noir.
- Temps réel : deux onglets (joueur + animateur), une action côté
  animateur (révélation d'événement, validation) → l'écran joueur se
  rafraîchit en ≤ 3 s SANS F5. Dans l'onglet DevTools réseau, le flux
  `realtime` (EventSource) se reconnecte tout seul toutes les ~4 min
  : c'est le plafond Vercel 300 s, comportement NORMAL.
- Fin de partie → `/bilan`.

### 5. Domaine (en DERNIER, quand tout est vert)

L'apex `sylvagreen-capital.fr` sert le site SylvaGreen Capital : on
n'y touche pas. Le jeu vit sur un sous-domaine, ex.
**club.sylvagreen-capital.fr** :

- Vercel → Projet → Settings → **Domains** → Add
  `club.sylvagreen-capital.fr` → Vercel indique le CNAME à créer.
- Chez le registrar du domaine : enregistrement **CNAME**
  `club` → `cname.vercel-dns.com` (TTL par défaut).
- Propagation (quelques minutes à quelques heures) → Vercel passe
  le domaine au vert, certificat HTTPS automatique.
- Rejouer le test de fumée (4) sur le domaine final.

## Hygiène après déploiement

- Le `.env` local reste le bench de dev (Docker 5433) : prod et dev
  sont deux bases distinctes, un `db:push` local ne touche jamais
  Neon (sauf si la variable d'étape 3 est encore posée — d'où le
  Remove-Item).
- Toute future migration de schéma : sur le laptop,
  `$env:DATABASE_URL` = chaîne Neon puis `npm run db:push` (et
  `db:seed` si le seed évolue).
- Retours des bêta-testeurs = corrections en PR + CI verte + merge
  → Vercel redéploie automatiquement main.
