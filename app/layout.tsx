import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SylvaGreen Club",
  description:
    "Jeu de simulation d'investissement pour les clubs investisseurs SylvaGreen Capital.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="fr" suppressHydrationWarning>
      {/* Chrome tablette (S10i/S10l) : les extensions de navigateur
          injectent des attributs dans le DOM (ex. __gcruniqueid sur
          les <form>) ; sans valeur contractuelle, on neutralise
          l'écart d'hydratation côté client. */}
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
