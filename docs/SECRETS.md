# Secrets et variables d'environnement

## Règles absolues du chantier

1. **Aucun secret ne figure jamais dans ce dépôt** : ni dans le code, ni dans un
   commit, ni dans une issue, ni dans cette documentation. Les exemples ne
   contiennent que des valeurs d'exemple ou des pointeurs.
2. Le fichier `.env` est ignoré par Git (voir `.gitignore`). Chaque poste crée
   le sien à partir de `.env.example`.
3. Les secrets vivent uniquement à deux endroits :
   - la machine locale, dans le fichier `.env` (jamais commité) ;
   - l'interface du fournisseur de production, dans les variables
     d'environnement du service (Vercel, Neon).
4. Si un secret a pu être exposé (commit, copie d'écran, message, partage) :
   le **révoquer immédiatement** puis le régénérer. Ne jamais se contenter de
   supprimer le commit.
5. La base de développement locale utilise des identifiants jetables
   (`sgc` / `sgc-dev`) qui ne sortent jamais de la machine locale.

## Variables attendues

Voir `.env.example` pour la liste commentée :

| Variable | Rôle |
|---|---|
| `DATABASE_URL` | Connexion PostgreSQL (locale : conteneur Docker) |
| `AUTH_SECRET` | Secret de signature des sessions (généré localement) |
| `APP_BASE_URL` | URL de base de l'application |
| `SMTP_HOST` / `SMTP_PORT` | Serveur SMTP (dev : Mailpit) |
| `SMTP_USER` / `SMTP_PASSWORD` | Identifiants SMTP (vides en dev) |
| `SMTP_FROM` | Expéditeur des emails (confirmations, reporting) |

## Générer un AUTH_SECRET local

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

## Environnement production (à venir)

Le passage en production (Vercel + Neon, région Union européenne) se fera par
les variables d'environnement de ces deux consoles, jamais par le dépôt.
