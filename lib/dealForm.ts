// Formulaire d'édition d'une affaire (brique G3, pop-up bloquante
// BO-10 v2, spec §6.3) : validation Zod PARTAGÉE entre les deux
// actions serveur de sauvegarde — updateDealAction (affaire simulée
// éditable du club, affaires/actions.ts) et updateReadyDealAction
// (affaire du stock, affaires/actions-stock.ts). Le module est PUR :
// aucune base de données, aucun "use server", testable tel quel.
//
// Sémantique volontairement IDENTIQUE à l'ancien éditeur (page
// supprimée en G3) : mêmes bornes, mêmes coercitions, même règle
// « un événement n'existe que si type ET libellé sont remplis ».

import { z } from "zod";

import { ADMIN_REGIONS } from "./readyDeals";

// Champs principaux de la carte d'identité + du calibrage. Le montant
// est le MONTANT SOUSCRIT en euros (retour Olivier 07/12) : identique
// au « Montant souscrit » affiché aux joueurs (acompte du montage en
// crédit-bail, levée ou prêt sinon), converti en centimes (×100)
// partout, sans distinguer par type.
export const dealFormSchema = z.object({
  name: z.string().trim().min(3, "Nom de l'affaire requis."),
  beneficiary: z.string().trim().min(3, "Bénéficiaire requis."),
  activityDescription: z.string().trim(),
  assetDescription: z.string().trim(),
  type: z.enum(["CREDIT_BAIL", "CAPITAL", "PRET_PARTICIPATIF"]),
  credibilityNote: z.coerce.number().int().min(0).max(20),
  riskProfile: z.enum(["A", "B", "C"]),
  amountEuros: z.coerce.number().positive().max(100_000_000),
  expectedTriPercent: z.coerce.number().min(0).max(60),
  durationMonths: z.coerce.number().int().min(12).max(360),
  appearAtStep: z.coerce.number().int().min(0).max(4),
});

export type DealFormInput = z.infer<typeof dealFormSchema>;

// Un événement épinglé du script E1-E5 (spec §6.3, étendu au
// retour Olivier 07/12) : une transformation de l'échéancier,
// jamais un chiffre brut.
export const dealEventSchema = z.object({
  anchorMonth: z.coerce.number().int().min(0).max(360),
  type: z.enum(["RETARD", "DEFAUT", "SINISTRE", "SUCCES", "SORTIE"]),
  label: z.string().trim().min(3),
  transformation: z.enum(["DELAY", "SUSPEND", "REDUCE", "INCREASE", "CLOSE"]),
  transformationParam: z.coerce.number().int().min(0).max(120).nullable(),
});

export type DealEventInput = z.infer<typeof dealEventSchema>;

// Un événement n'est retenu que si l'animateur a choisi un type ET
// rempli un libellé ; le paramètre vide devient null (les autres
// transformations que DELAY l'acceptent).
export function parseDealEvent(
  formData: FormData,
  index: number
): DealEventInput | null {
  const type = formData.get(`ev${index}Type`);
  const label = formData.get(`ev${index}Label`);
  if (
    typeof type !== "string" ||
    type === "" ||
    typeof label !== "string" ||
    label.trim() === ""
  ) {
    return null;
  }
  const paramRaw = formData.get(`ev${index}Param`);
  const parsed = dealEventSchema.safeParse({
    anchorMonth: formData.get(`ev${index}Anchor`),
    type,
    label,
    transformation: formData.get(`ev${index}Transform`),
    transformationParam:
      typeof paramRaw === "string" && paramRaw.trim() !== ""
        ? paramRaw
        : null,
  });
  return parsed.success ? parsed.data : null;
}

// Données validées prêtes à écrire : champs principaux, région
// administrative (select contrôlé, spec §5) et script E1-E5.
export interface DealFormParsed {
  input: DealFormInput;
  region: string | null;
  isCoupDeCoeur: boolean;
  events: DealEventInput[];
}

// Validation complète du formulaire de la pop-up : retourne null si
// un champ principal est invalide OU si la région est inconnue (le
// select ne propose que des régions valides, une valeur étrangère
// signale une requête forgée). Le champ région VIDE signifie « région
// inconnue » (null en base).
export function parseDealForm(formData: FormData): DealFormParsed | null {
  const parsed = dealFormSchema.safeParse({
    name: formData.get("name"),
    beneficiary: formData.get("beneficiary"),
    activityDescription: formData.get("activityDescription") ?? "",
    assetDescription: formData.get("assetDescription") ?? "",
    type: formData.get("type"),
    credibilityNote: formData.get("credibilityNote"),
    riskProfile: formData.get("riskProfile"),
    amountEuros: formData.get("amountEuros"),
    expectedTriPercent: formData.get("expectedTriPercent"),
    durationMonths: formData.get("durationMonths"),
    appearAtStep: formData.get("appearAtStep"),
  });
  if (!parsed.success) {
    return null;
  }

  let region: string | null = null;
  const regionRaw = formData.get("region");
  if (typeof regionRaw === "string" && regionRaw.trim() !== "") {
    const trimmed = regionRaw.trim();
    if (!(ADMIN_REGIONS as readonly string[]).includes(trimmed)) {
      return null;
    }
    region = trimmed;
  }

  const events = [1, 2, 3, 4, 5]
    .map((index) => parseDealEvent(formData, index))
    .filter((event): event is DealEventInput => event !== null);

  return {
    input: parsed.data,
    region,
    isCoupDeCoeur: formData.get("isCoupDeCoeur") !== null,
    events,
  };
}

// Contexte d'affichage transmis par la pop-up aux actions (champs
// cachés) puis renvoyé dans les redirections : le club sélectionné et
// le filtre région ne doivent pas sauter après un Enregistrer ou un
// Annuler.
export function formContext(formData: FormData): {
  club: string;
  region: string;
} {
  const club = formData.get("club");
  const region = formData.get("regionFilter");
  return {
    club: typeof club === "string" ? club : "",
    region: typeof region === "string" ? region : "",
  };
}

// URL de retour vers la vue Affaires, contexte préservé.
export function affairesHref(context: {
  club: string;
  region: string;
}): string {
  const params = new URLSearchParams();
  if (context.club !== "") params.set("club", context.club);
  if (context.region !== "" && context.region !== "all") {
    params.set("region", context.region);
  }
  const query = params.toString();
  return query === "" ? "/animation/affaires" : `/animation/affaires?${query}`;
}
