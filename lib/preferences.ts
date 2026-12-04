import { z } from "zod";

// Préférences d'utilisation du joueur (maquette FO-7, brique S8) :
// confirmations d'ordre par email, reportings d'étape, rappels à
// l'écran à l'ouverture d'une pause de position. Les envois email
// partiront avec la brique T1 : les préférences sont stockées dès
// maintenant pour être lues ce jour-là. Les notifications SMS
// relèvent du mode réel : jamais stockées en mode simulation.

// Alias de type (et non interface) : les alias d'objets reçoivent une
// signature d'index implicite, ce qui les rend assignables au champ
// Prisma `InputJsonValue` de `User.preferences` ; une interface, elle,
// serait refusée par tsc.
export type UserPreferences = {
  orderEmails: boolean;
  stepReports: boolean;
  screenReminders: boolean;
};

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  orderEmails: true,
  stepReports: true,
  screenReminders: true,
};

export const PREFERENCE_KEYS = [
  "orderEmails",
  "stepReports",
  "screenReminders",
] as const;

export type PreferenceKey = (typeof PREFERENCE_KEYS)[number];

const preferencesSchema = z.object({
  orderEmails: z.boolean(),
  stepReports: z.boolean(),
  screenReminders: z.boolean(),
});

// Lecture sûre du champ Json « preferences » du compte : une valeur
// absente, null ou mal formée rend les défauts, jamais d'erreur de
// rendu ni d'action serveur.
export function parsePreferences(raw: unknown): UserPreferences {
  const parsed = preferencesSchema.safeParse(raw);
  if (!parsed.success) {
    return { ...DEFAULT_USER_PREFERENCES };
  }
  return parsed.data;
}

// Bascule d'une préférence (server action des paramètres).
export function togglePreference(
  preferences: UserPreferences,
  key: PreferenceKey
): UserPreferences {
  return { ...preferences, [key]: !preferences[key] };
}
