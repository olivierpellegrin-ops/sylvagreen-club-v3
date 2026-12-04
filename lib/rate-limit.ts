// Durcissement bêta (phase 3 du planning du 02/12) : limiteur de
// débit en mémoire, sans dépendance. Bon effort : sur Vercel chaque
// instance a son propre compteur, donc la limite protège contre les
// rafales d'un même client ( brute force du code d'invitation, spam
// de l'endpoint temps réel), pas contre une attaque distribuée —
// suffisant pour une bêta à 2 clubs pilotes, à durcir plus tard si
// besoin (store partagé type Upstash, hors périmètre D4 : pas de
// service tiers pour l'instant).

type Bucket = {
  count: number;
  resetAt: number;
};

const buckets = new Map<string, Bucket>();

// Purge opportuniste des fenêtres expirées pour que la Map ne
// croisse pas indéfiniment (appelée à chaque vérification, coût
// négligeable au volume d'une bêta).
function sweep(now: number): void {
  if (buckets.size < 500) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt < now) buckets.delete(key);
  }
}

// Retourne true si l'appel est AUTORISÉ, false si la limite est
// atteinte pour cette fenêtre (le compteur n'augmente plus alors :
// les requêtes refusées ne consomment pas la fenêtre suivante).
export function rateLimit(
  key: string,
  limit: number,
  windowMs: number
): boolean {
  const now = Date.now();
  sweep(now);
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt < now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= limit) {
    return false;
  }
  bucket.count += 1;
  return true;
}

// IP apparente du client (Vercel : x-forwarded-for, premier saut).
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip") ?? "local";
}
