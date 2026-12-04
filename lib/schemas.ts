import { z } from "zod";

// Code d'invitation d'une session de club : exactement 6 chiffres.
export const invitationCodeSchema = z
  .string()
  .regex(/^\d{6}$/, "Le code d'invitation doit contenir exactement 6 chiffres.");

export const emailSchema = z
  .string()
  .trim()
  .min(5, "Adresse email requise.")
  .email("Adresse email invalide.");

// Étape 1 : code d'invitation + email.
export const loginSchema = z.object({
  code: invitationCodeSchema,
  email: emailSchema,
});

// Étape 2 (première connexion) : inscription du joueur.
// Le consentement pédagogique/RGPD est obligatoire (spec FO0).
export const registerSchema = loginSchema.extend({
  firstName: z
    .string()
    .trim()
    .min(2, "Prénom requis (2 caractères minimum).")
    .max(80, "Prénom trop long."),
  lastName: z
    .string()
    .trim()
    .min(2, "Nom requis (2 caractères minimum).")
    .max(80, "Nom trop long."),
  phone: z
    .string()
    .trim()
    .refine(
      (value) => value === "" || /^[+0-9 ()./-]{6,25}$/.test(value),
      "Numéro de téléphone invalide."
    ),
  consent: z
    .boolean()
    .refine((value) => value, "Le consentement est obligatoire pour participer."),
});
