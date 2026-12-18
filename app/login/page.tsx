"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";

import { connexionAnimateur } from "./actions";

type FlowResponse = {
  status: "login" | "register" | "error";
  sessionName?: string;
  message?: string;
};

type RegisterCheckResponse = {
  status: "ok" | "name-exists" | "error";
  message?: string;
};

// Brique C10 (spec clubs v3.1 §8-ter) : deux portes d'entrée sur le
// même écran - le JOUEUR (code d'invitation de session à 6 chiffres,
// flux historique inchangé) et l'ANIMATEUR (email + code animateur
// personnel, ouvre l'écran « Mon club », ANIM-1). Le code animateur
// est fourni par SylvaGreen avec la fiche du club.

export default function LoginPage() {
  const router = useRouter();

  const [profil, setProfil] = useState<"joueur" | "animateur">("joueur");
  useEffect(() => {
    // Brique C11 : une redirection vers /login?profil=animateur (fin
    // de session animateur, garde des écrans du BO) rouvre directement
    // l'onglet animateur.
    if (
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("profil") === "animateur"
    ) {
      setProfil("animateur");
    }
  }, []);
  const [code, setCode] = useState("");
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const [consent, setConsent] = useState(false);

  const [needsRegistration, setNeedsRegistration] = useState(false);
  const [sessionName, setSessionName] = useState("");
  // Garde anti-doublon (retour recette 17/12) : passe à true quand
  // le contrôle préalable signale un joueur au même prénom/nom déjà
  // inscrit dans la session. Le second clic confirme « je suis une
  // autre personne » (homonyme réel).
  const [confirmName, setConfirmName] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);

  async function handleContinue(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setMessage("");
    try {
      const res = await fetch("/api/auth/flow", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, email }),
      });
      const data: FlowResponse = await res.json();

      if (data.status === "error") {
        setMessage(data.message ?? "Code ou email invalide.");
        return;
      }
      if (data.status === "register") {
        setSessionName(data.sessionName ?? "");
        setNeedsRegistration(true);
        setConfirmName(false);
        return;
      }

      const result = await signIn("credentials", {
        mode: "login",
        code,
        email,
        redirect: false,
      });
      if (result?.error) {
        setMessage("Connexion impossible. Vérifiez le code et l'email.");
        return;
      }
      router.replace("/");
      router.refresh();
    } catch {
      setMessage("Erreur réseau. Réessayez.");
    } finally {
      setPending(false);
    }
  }

  async function handleAnimateur(event: React.FormEvent) {
    event.preventDefault();
    setMessage("");
    if (code.trim().length !== 6 || !email.trim()) {
      setMessage("Saisissez votre email et le code animateur à 6 caractères.");
      return;
    }
    setPending(true);
    try {
      // Brique C11 fix (retour du 15/12) : la connexion animateur
      // passe par l'action serveur connexionAnimateur, qui porte tout
      // le flux Auth.js de l'instance dédiée /api/auth-anim (cookie
      // sgclub.anim-token) et renvoie un message EXPLICITE en cas de
      // refus - le double login joueur + animateur sur le même PC est
      // préservé. L'ancien flux fetch manuel (CSRF puis POST) échouait
      // de façon opaque (« Erreur réseau ») sans qu'on puisse
      // distinguer un mauvais code d'une panne.
      const resultat = await connexionAnimateur(code.trim(), email.trim());
      if (!resultat.ok) {
        setMessage(resultat.message ?? "Connexion impossible. Réessayez.");
        return;
      }
      router.replace("/mon-club");
      router.refresh();
    } catch {
      setMessage(
        "Le serveur du jeu est injoignable. Vérifiez qu'il est bien lancé (npm run dev) puis réessayez."
      );
    } finally {
      setPending(false);
    }
  }

  async function handleRegister(event: React.FormEvent) {
    event.preventDefault();
    setMessage("");
    if (firstName.trim().length < 2 || lastName.trim().length < 2) {
      setMessage("Prénom et nom sont requis (2 caractères minimum).");
      return;
    }
    if (!consent) {
      setMessage("Le consentement est obligatoire pour participer.");
      return;
    }
    setPending(true);
    try {
      // Garde anti-doublon (retour recette 17/12) : l'identité d'un
      // joueur est son email. Avant de créer le compte, on vérifie
      // qu'aucun joueur au même prénom/nom n'est déjà inscrit dans
      // la session : une reconnexion avec un email différent (faute
      // de frappe, remplissage automatique de la tablette) créait
      // silencieusement une seconde fiche au même nom. Le joueur
      // averti confirme « je suis une autre personne » (homonyme
      // réel) en cliquant de nouveau sur le bouton.
      if (!confirmName) {
        const res = await fetch("/api/auth/register-check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, email, firstName, lastName }),
        });
        const data: RegisterCheckResponse = await res
          .json()
          .catch(() => ({ status: "error" as const }));
        if (data.status === "name-exists") {
          setConfirmName(true);
          setMessage(
            "Un joueur à ce prénom et nom est déjà inscrit dans cette session. Si c'est vous : « ← Reprendre avec mon email habituel » et reconnectez-vous avec l'email de votre première connexion. Si vous êtes une autre personne : cliquez de nouveau sur le bouton pour confirmer votre inscription."
          );
          return;
        }
      }
      const result = await signIn("credentials", {
        mode: "register",
        code,
        email,
        firstName,
        lastName,
        phone,
        consent,
        confirmName: confirmName ? "true" : "false",
        redirect: false,
      });
      if (result?.error) {
        setMessage(
          confirmName
            ? "Inscription impossible. Vérifiez vos informations."
            : "Inscription impossible. Un joueur à ce prénom et nom existe peut-être déjà dans la session : si c'est vous, reprenez avec l'email de votre première connexion."
        );
        return;
      }
      router.replace("/");
      router.refresh();
    } catch {
      setMessage("Erreur réseau. Réessayez.");
    } finally {
      setPending(false);
    }
  }

  function basculerProfil(cible: "joueur" | "animateur") {
    setProfil(cible);
    setCode("");
    setMessage("");
    setPending(false);
    setConfirmName(false);
  }

  return (
    <main className="auth-layout">
      <div className="auth-card">
        <p className="hero-kicker">
          SylvaGreen Club
          {/* Brique C11 : badge de profil à côté du titre, non
              activable - il RÉPOND à l'onglet choisi, il ne pilote
              rien (les onglets Joueur / Animateur font la bascule). */}
          <span className="login-profil-badge">
            {profil === "animateur" ? "Animateur" : "Joueur"}
          </span>
        </p>
        <h1>{profil === "animateur" ? "Espace animateur" : "Entrée dans la session"}</h1>

        <div className="login-profils" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={profil === "joueur"}
            className={"btn" + (profil === "joueur" ? " btn-primary" : "")}
            onClick={() => basculerProfil("joueur")}
          >
            Joueur
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={profil === "animateur"}
            className={"btn" + (profil === "animateur" ? " btn-primary" : "")}
            onClick={() => basculerProfil("animateur")}
          >
            Animateur
          </button>
        </div>

        {profil === "animateur" ? (
          <form onSubmit={handleAnimateur} noValidate suppressHydrationWarning>
            <p className="hero-sub">
              Espace animateur : votre email et le code animateur personnel
              fourni par SylvaGreen (6 caractères). Il ouvre l&apos;écran
              «&nbsp;Mon club&nbsp;» - les affaires, les membres et les
              sessions de votre club.
            </p>
            <label className="field" htmlFor="code">
              Code animateur
              <input
                id="code"
                name="code"
                type="text"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="AB12CD"
                required
              />
            </label>
            <label className="field" htmlFor="email">
              Email
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="prenom.nom@email.fr"
                required
              />
            </label>
            <button
              className={"btn btn-primary" + (pending ? " sg-pending" : "")}
              type="submit"
              disabled={pending}
            >
              {pending ? "Connexion..." : "Ouvrir mon club"}
            </button>
          </form>
        ) : !needsRegistration ? (
          <form onSubmit={handleContinue} noValidate suppressHydrationWarning>
            <p className="hero-sub">
              Saisissez le code d&apos;invitation à 6 chiffres fourni par
              l&apos;animateur, puis votre email.
            </p>
            <label className="field" htmlFor="code">
              Code d&apos;invitation
              <input
                id="code"
                name="code"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123456"
                required
              />
            </label>
            <label className="field" htmlFor="email">
              Email
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="prenom.nom@email.fr"
                required
              />
            </label>
            <button
              className={"btn btn-primary" + (pending ? " sg-pending" : "")}
              type="submit"
              disabled={pending}
            >
              {pending ? "Vérification..." : "Continuer"}
            </button>
          </form>
        ) : (
          <form onSubmit={handleRegister} noValidate suppressHydrationWarning>
            <p className="hero-sub">
              Première connexion à la session {sessionName} avec l&apos;email{" "}
              <strong>{email}</strong>. Quelques informations pour les
              reportings de la session. Ce n&apos;est pas votre email
              habituel ? «&nbsp;← Modifier mon email ou le code&nbsp;»
              ci-dessous.
            </p>
            <label className="field" htmlFor="firstName">
              Prénom
              <input
                id="firstName"
                name="firstName"
                type="text"
                autoComplete="given-name"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                required
              />
            </label>
            <label className="field" htmlFor="lastName">
              Nom
              <input
                id="lastName"
                name="lastName"
                type="text"
                autoComplete="family-name"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                required
              />
            </label>
            <label className="field" htmlFor="phone">
              Téléphone (facultatif)
              <input
                id="phone"
                name="phone"
                type="tel"
                autoComplete="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </label>
            <label className="field field-checkbox" htmlFor="consent">
              <input
                id="consent"
                name="consent"
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                required
              />
              <span>
                J&apos;accepte que mes coordonnées (prénom, nom, email,
                téléphone) soient utilisées pour les reportings de la session
                dans le cadre de la simulation pédagogique.
              </span>
            </label>
            <button
              className={"btn btn-primary" + (pending ? " sg-pending" : "")}
              type="submit"
              disabled={pending}
            >
              {pending
                ? "Création du compte..."
                : confirmName
                  ? "Je suis une autre personne — confirmer"
                  : "Créer mon compte et entrer"}
            </button>
            {/* Retour recette 18/12 : le formulaire d'inscription doit
                TOUJOURS avoir une sortie visible vers l'étape 1 (le
                joueur doit pouvoir corriger un email erroné, source
                première des comptes en double ; leçon UX S6c : chaque
                écran porte sa propre sortie). */}
            <button
              type="button"
              className="btn"
              onClick={() => {
                setNeedsRegistration(false);
                setConfirmName(false);
                setMessage("");
              }}
            >
              {confirmName
                ? "← Reprendre avec mon email habituel"
                : "← Modifier mon email ou le code"}
            </button>
          </form>
        )}

        {message ? <p className="error">{message}</p> : null}
        <p className="disclaimer">
          Simulation pédagogique : aucune donnée bancaire en mode simulation.
        </p>
      </div>
    </main>
  );
}
