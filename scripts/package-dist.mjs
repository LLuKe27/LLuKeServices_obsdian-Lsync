import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const DIST_DIR = resolve("dist", "manual-github-vault-sync");
const ARTIFACTS = ["main.js", "manifest.json", "styles.css"];

for (const file of ARTIFACTS) {
  if (!existsSync(resolve(file))) {
    console.error(`package:dist failed — required file "${file}" not found.`);
    process.exit(1);
  }
}

rmSync(DIST_DIR, { recursive: true, force: true });
mkdirSync(DIST_DIR, { recursive: true });

for (const file of ARTIFACTS) {
  copyFileSync(resolve(file), join(DIST_DIR, file));
}

console.log(`Packaged ${ARTIFACTS.join(", ")} into ${DIST_DIR}`);
