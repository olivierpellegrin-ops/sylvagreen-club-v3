"use client";

import { useEffect, useState } from "react";

// Compte à rebours de pause (brique S5) : affiché côté joueur tant que
// l'animateur maintient une échéance de chrono active sur la session.
// Rendu uniquement après montage côté client : un compte à rebours
// vivant n'a pas de valeur stable à l'hydratation.

export default function Chrono({ deadline }: { deadline: string }) {
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);

  useEffect(() => {
    const end = new Date(deadline).getTime();
    const tick = () =>
      setRemainingSeconds(Math.max(0, Math.floor((end - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [deadline]);

  if (remainingSeconds === null || remainingSeconds <= 0) {
    return null;
  }

  const minutes = String(Math.floor(remainingSeconds / 60)).padStart(2, "0");
  const seconds = String(remainingSeconds % 60).padStart(2, "0");

  return (
    <div className="chrono">
      ⏱ {minutes}:{seconds}
      <br />
      <span className="chrono-sub">temps restant</span>
    </div>
  );
}
