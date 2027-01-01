/** Purpose: Keep on-disk fixture inputs alive until their synchronous or asynchronous reader has finished. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const fixtureConfig = {
  compilerOptions: {
    baseUrl: ".",
    jsx: "react-jsx",
    module: "ESNext",
    moduleResolution: "Bundler",
    paths: { "@/*": ["src/*"] },
    strict: true,
    target: "ES2022",
  },
  include: ["src/**/*", "architecture/**/*"],
};

export const openFixtureDirectory = (files: Readonly<Record<string, string>>) => {
  const rootDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "architecture-query-"));
  const close = () => fs.rmSync(rootDirectory, { force: true, recursive: true });
  try {
    fs.writeFileSync(path.join(rootDirectory, "tsconfig.json"), JSON.stringify(fixtureConfig));
    for (const [filePath, source] of Object.entries(files)) {
      const absolutePath = path.join(rootDirectory, filePath);
      fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
      fs.writeFileSync(absolutePath, source);
    }
    return { rootDirectory, close };
  } catch (error) {
    close();
    throw error;
  }
};

/** CLI tests use the real directory without borrowing a synchronous compiler session across await. */
export const withFixtureDirectory = async <T>(
  files: Readonly<Record<string, string>>, inspect: (directory: { rootDirectory: string }) => Promise<T>,
): Promise<T> => {
  const { rootDirectory, close } = openFixtureDirectory(files);
  try {
    return await inspect({ rootDirectory });
  } finally {
    close();
  }
};
