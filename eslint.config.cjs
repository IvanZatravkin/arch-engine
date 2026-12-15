module.exports = [{
  files: ["**/*.ts"],
  languageOptions: { parser: require("@typescript-eslint/parser") },
  plugins: { "@typescript-eslint": require("@typescript-eslint/eslint-plugin") },
  rules: {
    "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    "no-restricted-imports": ["error", { patterns: ["**/rules/**"] }],
    "max-lines": ["error", { max: 300 }],
    quotes: ["error", "double"], semi: ["error", "always"],
  },
}, {
  files: ["src/**/*.ts"],
  ignores: ["src/cli/**", "src/snapshot/**", "src/testing/**", "**/*.fixture.ts", "**/*.test.ts"],
  rules: {
    "no-restricted-imports": ["error", {
      paths: [
        { name: "node:fs", message: "Providers read the snapshot; only src/snapshot host adapters touch the disk." },
        { name: "node:child_process", message: "Providers never spawn processes." },
      ],
      patterns: ["**/rules/**"],
    }],
    "no-restricted-properties": ["error", { object: "ts", property: "sys", message: "ts.sys reads the live disk; use the snapshot host." }],
  },
}, { files: ["**/*.mjs"], rules: { quotes: ["error", "double"], semi: ["error", "always"] } }];
