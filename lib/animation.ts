// Signaux de la barrière d'étape (maquette BO-8, spec §4.3 vue
// « Session ») : un signal couleur par joueur au jalon courant —
// vert = confirmé, orange = réédite / en saisie, gris = « je passe »,
// rouge = absent — recalculé à chaque rendu. Le cockpit animateur et
// l'écran projetable partagent la même source (module pur, sans
// Prisma : les pages passent les données déjà chargées).
//
// Statuts lisibles de la barrière (maquette écran 8) :
// - CONFIRMED                      → « confirmé » (+ heure de remise du jeton)
// - PASSED                         → « je passe »
// - PENDING après confirmation     → « réédite » (jeton repris, reconf. en attente)
// - PENDING avec panier en cours   → « en saisie » (positions non confirmées)
// - PENDING sans rien saisir       → « absent » (aucune position au jalon)

export interface SignalMembership {
  id: string;
  // role (optionnel pour les appelants au select restreint) : seuls
  // les PLAYER comptent dans les barres de signaux (C12).
  user: { firstName: string; lastName: string; role?: string };
  playerSteps: ReadonlyArray<{
    step: number;
    status: string;
    confirmedAt: Date | null;
  }>;
  positions: ReadonlyArray<{
    takenAtStep: number;
    deal: { name: string };
  }>;
}

export interface PlayerSignal {
  membershipId: string;
  firstName: string;
  fullName: string;
  statusLabel: string;
  detail: string;
  signalClass: string;
  ordersLabel: string;
  confirmedAt: Date | null;
  // Rang de tri de la matrice : confirmés et « je passe » d'abord,
  // puis réédites, saisies, absents en fin de tableau.
  rank: number;
}

const timeFormatter = new Intl.DateTimeFormat("fr-FR", {
  hour: "2-digit",
  minute: "2-digit",
});

// Libellé des ordres du jalon courant (colonne « Ordres » de la
// matrice) : les affaires touchées, tronquées à deux noms.
function ordersLabelOf(
  orders: ReadonlyArray<{ deal: { name: string } }>,
  status: string
): string {
  if (status === "PASSED") {
    return "je passe";
  }
  if (orders.length === 0) {
    return "0";
  }
  const names = orders.map((order) => order.deal.name);
  return names.length > 2
    ? `${names.slice(0, 2).join(", ")} +${names.length - 2}`
    : names.join(", ");
}

export function buildClubSignals(
  memberships: readonly SignalMembership[],
  currentStep: number | null
): {
  signals: PlayerSignal[];
  confirmedCount: number;
  pendingCount: number;
} {
  // C12 (Olivier 15/12) : les barres de signaux ne comptent que
  // les JOUEURS. Les comptes animateur/admin membres de la session
  // (le « Anim » du seed, l'animateur du club qui pilote
  // l'écran) n'y figurent plus : un animateur qui veut jouer entre
  // avec un compte joueur dédié (double login, autre fenêtre du
  // navigateur). role absent (appelant sans select) = tout garder.
  const joueurs = memberships.filter(
    (membership) =>
      membership.user.role === undefined ||
      membership.user.role === "PLAYER"
  );
  const signals: PlayerSignal[] = joueurs.map((membership) => {
    const firstName = membership.user.firstName;
    const fullName = `${membership.user.lastName} ${firstName}`;

    if (currentStep === null) {
      return {
        membershipId: membership.id,
        firstName,
        fullName,
        statusLabel: "partie terminée",
        detail: "",
        signalClass: "sig-off",
        ordersLabel: "—",
        confirmedAt: null,
        rank: 0,
      };
    }

    const playerStep =
      membership.playerSteps.find((step) => step.step === currentStep) ?? null;
    const orders = membership.positions.filter(
      (position) => position.takenAtStep === currentStep
    );
    const status = playerStep?.status ?? "PENDING";
    const confirmedAt = playerStep?.confirmedAt ?? null;

    if (status === "CONFIRMED") {
      return {
        membershipId: membership.id,
        firstName,
        fullName,
        statusLabel: "confirmé",
        detail: confirmedAt ? `à ${timeFormatter.format(confirmedAt)}` : "",
        signalClass: "sig-ok",
        ordersLabel: ordersLabelOf(orders, status),
        confirmedAt,
        rank: 0,
      };
    }
    if (status === "PASSED") {
      // Passe S10s (Olivier 02/12) : « je passe » est une validation
      // légitime et horodatée — le joueur garde son timing (« je
      // passe à 14:32 ») et l'écran projeté le range à sa place
      // réelle dans l'ordre de validation (tri sur confirmedAt,
      // posé par passPlayerStep). Les passes FORCÉS par l'animateur
      // (fin d'étape) restent sans heure : ce ne sont pas des
      // validations du joueur.
      return {
        membershipId: membership.id,
        firstName,
        fullName,
        statusLabel: "je passe",
        detail: confirmedAt ? `à ${timeFormatter.format(confirmedAt)}` : "",
        signalClass: "sig-off",
        ordersLabel: ordersLabelOf(orders, status),
        confirmedAt,
        rank: 1,
      };
    }
    if (confirmedAt !== null) {
      return {
        membershipId: membership.id,
        firstName,
        fullName,
        statusLabel: "réédite…",
        detail: "reconf. en attente",
        signalClass: "sig-edit",
        ordersLabel: ordersLabelOf(orders, status),
        confirmedAt,
        rank: 2,
      };
    }
    if (orders.length > 0) {
      return {
        membershipId: membership.id,
        firstName,
        fullName,
        statusLabel: "en saisie",
        detail: `panier (${orders.length}) non confirmé`,
        signalClass: "sig-edit",
        ordersLabel: ordersLabelOf(orders, status),
        confirmedAt: null,
        rank: 3,
      };
    }
    return {
      membershipId: membership.id,
      firstName,
      fullName,
      statusLabel: "absent",
      detail: "",
      signalClass: "sig-absent",
      ordersLabel: ordersLabelOf(orders, status),
      confirmedAt: null,
      rank: 4,
    };
  });

  const confirmedCount = signals.filter(
    (signal) => signal.rank === 0 || signal.rank === 1
  ).length;

  return {
    signals: signals.sort((a, b) => a.rank - b.rank || a.fullName.localeCompare(b.fullName)),
    confirmedCount,
    pendingCount: signals.length - confirmedCount,
  };
}
