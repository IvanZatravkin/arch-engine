/** Purpose: Load the optional toml-eslint-parser package across CJS and ESM runtimes. */
import { createRequire } from "node:module";

const tomlRequire = createRequire(__filename);

export const loadTomlParser = (): typeof import("toml-eslint-parser") | undefined => {
  try {
    return tomlRequire("toml-eslint-parser") as typeof import("toml-eslint-parser");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (
      code === "MODULE_NOT_FOUND" ||
      code === "ERR_REQUIRE_ESM" ||
      code === "ERR_REQUIRE_ASYNC_MODULE" ||
      ((error as Error).name === "SyntaxError" && (error as Error).message.includes("Cannot use import statement outside a module"))
    ) {
      return undefined;
    }
    throw error;
  }
};
