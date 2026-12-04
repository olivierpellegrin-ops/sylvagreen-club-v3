"use client";

import { useFormStatus } from "react-dom";
import type { ButtonHTMLAttributes } from "react";

// Bouton d'action avec retour visuel immédiat (règle Olivier, 03/12) :
// dès le clic, il passe ORANGE et se désactive pendant l'appel au
// serveur (1 à 3 secondes en production) : le joueur voit que son
// action est prise en compte et ne peut pas cliquer deux fois.
// React (useFormStatus) le réactive tout seul au retour de l'action,
// que la page navigue (redirect) ou se rafraîchisse (revalidate).
// Remplaçant direct de <button type="submit"> dans toute
// <form action={...}> ; JAMAIS pour un bouton type="button"
// (action client instantanée, rien à attendre).

type PendingButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

export default function PendingButton(props: PendingButtonProps) {
  const { pending } = useFormStatus();
  const { className, disabled, ...rest } = props;
  const classes = [className, pending ? "sg-pending" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <button
      {...rest}
      className={classes}
      disabled={disabled || pending}
    />
  );
}
