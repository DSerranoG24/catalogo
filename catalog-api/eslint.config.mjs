import { createRequire } from "node:module";

// T-3: the API has no ESLint of its own. It uses the one of the panel (../catalog-generator, same repository), so nothing new is installed:
// npm run lint asks for its `npm ci` when it is missing. Only rules that find real errors; the style is not judged.
const fromPanel = createRequire(new URL("../catalog-generator/package.json", import.meta.url));
const tseslint = fromPanel("typescript-eslint");

export default tseslint.config(
  // Files of the tests carry «eslint-disable» of when the rule reached them; the text patterns that refuse control characters name them.
  { linterOptions: { reportUnusedDisableDirectives: "off" } },
  { ignores: ["dist/**", "node_modules/**", "**/*.cjs", "**/*.mjs", "prisma.config.ts"] },
  {
    files: ["src/**/*.ts"],
    extends: [tseslint.configs.recommended],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      // A promise nobody waits for: a write out of its transaction, or an error that nobody sees.
      "@typescript-eslint/no-floating-promises": ["error", { allowForKnownSafeCalls: [{ from: "package", package: "node:test", name: ["test", "describe", "it", "suite"] }] }],
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/switch-exhaustiveness-check": ["error", { considerDefaultExhaustiveForUnions: true }],
      // «_name»: left out on purpose (a rest without that field, or an argument that must stay).
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_", ignoreRestSiblings: true }],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-self-compare": "error",
      "no-unreachable-loop": "error",
    },
  },
  // The tests read JSON answers field by field.
  { files: ["src/**/*.test.ts", "src/scripts/**/*.ts", "src/testing/**/*.ts"], rules: { "@typescript-eslint/no-explicit-any": "off" } },
  { files: ["src/testing/local-database-guard.test.ts"], rules: { "@typescript-eslint/no-require-imports": "off" } }, // It checks what require() loads.
  // ---- Temporary exceptions (T-3): each one goes away when the file is worked on for another reason ----
  // The service of Ventas is written without types (@ts-nocheck): typing it changes the file of the money, and that is a task of its own.
  { files: ["src/services/sale.service.ts"], rules: { "@typescript-eslint/ban-ts-comment": "off", "@typescript-eslint/no-explicit-any": "off" } },
  // The codecs of the receipts, whose answer has a different shape for each kind.
  { files: ["src/repositories/inventory-v2.repository.ts", "src/services/receivables.service.ts"], rules: { "@typescript-eslint/no-explicit-any": "off" } },
);
