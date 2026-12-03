import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "apps/api/api/**",
      "apps/api/scripts/**",
      "**/dist/**",
      "**/node_modules/**",
      "**/target/**",
      ".anchor/**",
      "coverage/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Data hooks here set a "loading" flag before starting a request. That is the
      // intended pattern, not a cascading-render bug.
      "react-hooks/set-state-in-effect": "off",
    },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
);
