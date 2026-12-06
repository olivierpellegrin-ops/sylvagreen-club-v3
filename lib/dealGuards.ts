// Gardes de la machine d'états des affaires (brique G4, spec §4) :
// les règles R1 (pas d'édition, pas de simulation) et R4 (affaire
// simulée engagée = lecture seule) vivaient en double dans la page
// Affaires et dans les actions serveur — le garde ne doit faire
// confiance à personne, mais il doit être LE MÊME des deux côtés.
// Ce module pur est la source unique : la page l'utilise pour
// l'état des boutons, les actions serveur pour leurs gardes.

// R1 — pas d'édition, pas de simulation : une NOUVELLE n'est jamais
// simulable, quel que soit le chemin (carte du stock, pied de la
// pop-up d'édition, appel direct à l'action serveur).
export function canSimulateReadyDeal(status: string): boolean {
  return status === "READY";
}

// R4 — affaire simulée engagée = lecture seule : restent éditables
// une affaire PROGRAMMÉE (pas encore apparue au catalogue) et une
// affaire OUVERTE sans AUCUNE position ni écriture de trésorerie
// (les affaires de départ restent corrigeables après un reset,
// retour Olivier 04/12). Dès qu'un joueur a souscrit ou qu'une
// écriture existe, le journal fait foi : plus d'édition.
export function isDealEditable(
  status: string,
  positionsCount: number,
  cashTransactionsCount: number
): boolean {
  if (status === "PROGRAMMED") return true;
  return (
    status === "OPEN" &&
    positionsCount === 0 &&
    cashTransactionsCount === 0
  );
}

// S10l — forcer la clôture : seule une affaire OUVERTE du club se
// boucle à son niveau actuel (les positions gardent leurs droits).
export function canForceCloseDeal(status: string): boolean {
  return status === "OPEN";
}

// S10l — rouvrir : seule une affaire CLOSEE sous 100 % (forçage
// animateur) se rouvre, tant que le jalon n'est pas validé. Une
// affaire close à 100 % par remplissage ne se rouvre pas d'ici :
// c'est le retrait d'une position qui la rouvre (règle du moteur).
export function canReopenDeal(
  status: string,
  souscritCents: number,
  targetAmountCents: number
): boolean {
  return status === "CLOSED" && souscritCents < targetAmountCents;
}
