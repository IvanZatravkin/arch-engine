module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/src"],
  testMatch: ["**/*.test.ts"],
  transform: {
    "[/\\\\]node_modules[/\\\\]typescript7?[/\\\\]dist[/\\\\].+\\.js$": "<rootDir>/test/native-typescript.cjs",
    "^.+\\.tsx?$": ["@swc/jest", {
      jsc: { parser: { syntax: "typescript" }, target: "es2022" },
      module: { type: "commonjs" },
    }],
    "^.+\\.m?js$": ["@swc/jest", {
      jsc: { parser: { syntax: "ecmascript" }, target: "es2022" },
      module: { type: "commonjs" },
    }],
  },
  transformIgnorePatterns: ["node_modules/(?!.*(?:toml-eslint-parser|typescript7?/dist/))"],
};
