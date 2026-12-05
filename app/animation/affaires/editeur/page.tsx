import { redirect } from "next/navigation";

// Ancienne page « Éditeur » supprimée en brique G3 (spec §6.1) :
// l'édition d'une affaire se fait maintenant en POP-UP BLOQUANTE
// par-dessus la vue Affaires (BO-10 v2, ?edit=ready:… ou
// ?edit=deal:…). Cette route ne reste que pour rediriger les
// anciens liens et marque-pages vers la vue Affaires.

export default function EditeurPage() {
  redirect("/animation/affaires");
}
