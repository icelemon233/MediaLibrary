import js from "@eslint/js";
import ts from "typescript-eslint";
import globals from "globals";

export default ts.config(
  {
    ignores: [
      "node_modules/**",
      "dist/**",
      ".runtime/**",
      ".deps/**",
      ".packaging/**",
      ".installer-build/**",
      "native/**",
      "installer/**",
      "vendor/**",
    ],
  },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    files: [
      "src/**/*.{ts,tsx}",
      "public/*.js",
      "desktop/tray-menu-renderer.js",
    ],
    languageOptions: { globals: globals.browser },
  },
  {
    files: [
      "desktop/**/*.cjs",
      "scripts/**/*.mjs",
      "tests/**/*.cjs",
      "tests/**/*.mjs",
      "*.js",
      "*.ts",
    ],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
);
