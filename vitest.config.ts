import { defineConfig } from "vitest/config";

// Tests du moteur de simulation (brique S5, spec §4.2) et des
// utilitaires purs (préférences S8) : tout est isolé et testable sans
// base de données. La CI exécute `npm run test`.

export default defineConfig({
  test: {
    environment: "node",
    include: ["lib/**/*.test.ts"],
  },
});
