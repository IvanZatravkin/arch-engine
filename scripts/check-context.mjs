// Every src folder has a CLAUDE.md within the byte cap.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FOLDER_CAP = 2000;

const root = path.resolve(process.argv[2] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
const errors = [];

const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "src"], {
  cwd: root,
  encoding: "utf8",
}).split("\0");
const folders = new Set(["src"]);
for (const file of listed.filter((name) => name && fs.existsSync(path.join(root, name)))) {
  for (let dir = path.posix.dirname(file); dir !== "."; dir = path.posix.dirname(dir)) folders.add(dir);
}

for (const folder of [...folders].sort()) {
  const file = `${folder}/CLAUDE.md`;
  const full = path.join(root, file);
  const stat = fs.statSync(full, { throwIfNoEntry: false });
  if (!stat?.isFile()) {
    errors.push(`${file}: missing. Summarise this folder (see src/CLAUDE.md).`);
    continue;
  }
  const { size } = stat;
  if (size > FOLDER_CAP) errors.push(`${file}: ${size} bytes, cap ${FOLDER_CAP}. Cut detail the code already shows.`);
}

if (errors.length) console.log(errors.join("\n"));
else console.log(`context: ${folders.size} folder summaries within ${FOLDER_CAP} bytes`);
process.exitCode = errors.length ? 1 : 0;
