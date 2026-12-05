"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// Échap = Annuler pour la pop-up bloquante BO-10 v2 (brique G3,
// spec §6.3) : la sortie ne passe QUE par Enregistrer ou Annuler, et
// Échap est le raccourci d'Annuler (pattern pop-up Chemins et
// Fontaines). Composant invisible : il ne fait qu'écouter le clavier
// et naviguer vers l'URL de fermeture (sans le paramètre d'édition).

export default function ModalEsc({ href }: { href: string }) {
  const router = useRouter();

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        router.push(href);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [router, href]);

  return null;
}
