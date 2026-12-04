import { currentStepOf, requirePlayer } from "@/lib/player";

import PlayerShell from "@/components/player/PlayerShell";

// Onglet « Guide du jeu » (maquette FO-6, spec §3.5) : guide
// pédagogique remis à chaque joueur en début de session. Règles
// fondamentales, quatre leçons de stratégie et CATÉGORIES de
// risque, jamais les réponses : les scénarios attachés aux affaires
// sont révélés au fil de la simulation par l'animateur. Le guide
// sert aussi de support aux modules de l'animateur ; la version PDF
// envoyée par email arrive avec la brique T1.

export default async function GuidePage() {
  const { user, membership } = await requirePlayer();
  const currentStep = currentStepOf(membership);
  const subtitle =
    currentStep === null
      ? `Partie terminée · mode simulation`
      : `Étape ${currentStep + 1}/5 · mode simulation`;

  return (
    <PlayerShell active="guide" userName={user.name ?? ""} subtitle={subtitle}>
      <div className="card">
        <h2 className="card-t">Guide du jeu — Club Investisseurs SylvaGreen</h2>
        <div className="encadre" style={{ margin: "0 0 14px" }}>
          Simulation pédagogique : montants fictifs, sans valeur
          contractuelle ni promesse de gain. Ce guide explique les règles
          du jeu et les catégories de risque ; les scénarios attachés à
          chaque affaire, eux, sont révélés au fil de la simulation.
        </div>

        <h3 className="guide-sec">Vos règles du jeu</h3>
        <ul className="guide-list">
          <li>
            Vous démarrez avec une enveloppe de <b>200 000 €</b> de
            trésorerie virtuelle, créditée dès votre entrée dans la session.
          </li>
          <li>
            Sur un <b>crédit-bail</b>, vous choisissez votre part de
            l&apos;affaire <b>par tranches de 10 %</b> (de 10 % à
            100 %) : la mise engagée vaut le double de votre
            souscription d&apos;acompte. Quand le cumul du club atteint
            100 %, l&apos;affaire est close et se grise : elle n&apos;est
            plus disponible.
          </li>
          <li>
            Sur une <b>prise de capital</b>, vous investissez jusqu&apos;à{" "}
            <b>50 000 €</b>, bloqués jusqu&apos;à l&apos;événement de
            sortie. Une levée de 500 k€ réunit 10 investisseurs puis se
            ferme.
          </li>
          <li>
            Les gains générés par vos affaires <b>retombent directement
            dans votre trésorerie</b> : loyers, intérêts, cessions,
            dividendes. Vous pouvez les réinvestir au fur et à mesure ou
            les garder.
          </li>
          <li>
            Une à <b>deux nouvelles affaires apparaissent à chaque
            étape</b> : le catalogue s&apos;enrichit au fil du temps simulé.
          </li>
          <li>
            La partie se joue en <b>cinq étapes</b> (T0 → T4) : à chaque
            étape, vous saisissez vos positions puis les validez ; vous
            restez libre d&apos;éditer et de reconfirmer tant que
            l&apos;animateur n&apos;a pas validé l&apos;étape du club. Le
            dernier jalon résout la partie jusqu&apos;à l&apos;horizon de
            10 ans.
          </li>
          <li>
            Un bouton qui passe <b>orange</b> est en train d&apos;agir :
            votre demande est envoyée au serveur (une à trois
            secondes), le bouton se désactive pendant l&apos;appel et
            redevient actif dès que l&apos;écran se met à jour. Un seul
            clic suffit, inutile de recommencer.
          </li>
        </ul>

        <h3 className="guide-sec">Quatre leçons de stratégie</h3>
        <div className="lecon-grid">
          <div className="lecon">
            <b>1. Ne vous engagez pas d&apos;un coup.</b>
            Gardez du cash pour les affaires plus intéressantes qui
            apparaîtront aux étapes suivantes : la trésorerie dormante
            coûte peu, une enveloppe épuisée tôt vous empêche de saisir
            les meilleures notes.
          </div>
          <div className="lecon">
            <b>2. Les bonnes affaires se remplissent vite.</b>
            Le coup de cœur et les affaires bien notées rassemblent 10
            souscripteurs en quelques pauses : hésiter, c&apos;est souvent
            les trouver closes. Mais la précipitation sur une note
            moyenne est pire que l&apos;attente.
          </div>
          <div className="lecon">
            <b>3. Faites tourner vos loyers.</b>
            Les gains encaissés ne rapportent rien en trésorerie. Le
            réinvestissement progressif des loyers dans de nouvelles
            parts est le moteur de la performance affichée au classement.
          </div>
          <div className="lecon">
            <b>4. Diversifiez les produits.</b>
            Le crédit-bail verse des flux réguliers et visibles ; la prise
            de capital bloque la mise jusqu&apos;à la sortie contre un
            gain potentiellement plus élevé. Un portefeuille qui mélange
            les deux absorbe mieux une perte ponctuelle.
          </div>
        </div>

        <h3 className="guide-sec">Ce qui peut arriver à une affaire</h3>
        <ul className="guide-list">
          <li>
            <b>Le cas nominal :</b> les échéanciers tombent comme prévu,
            les gains se matérialisent.
          </li>
          <li>
            <b>Des aléas :</b> retard de livraison, loyer en retard,
            re-chiffrage de taux. Le gain est retardé ou amputé, rarement
            supprimé.
          </li>
          <li>
            <b>Des incidents :</b> défaut du bénéficiaire, sinistre,
            échec d&apos;une relance. La perte ponctuelle existe :
            c&apos;est le prix de la performance, elle touche une petite
            fraction des affaires.
          </li>
        </ul>
        <p className="muted small" style={{ margin: "12px 0 0" }}>
          Le guide enseigne les catégories de risque, jamais les réponses :
          les scénarios attachés à chaque affaire sont révélés au fil de la
          simulation.
        </p>
      </div>
    </PlayerShell>
  );
}
