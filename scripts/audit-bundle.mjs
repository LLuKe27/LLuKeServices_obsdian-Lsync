import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const BUNDLE_PATH = resolve("main.js");
const ALLOWED_ORIGIN = "https://api.github.com";
const FORBIDDEN_BUILTINS = [
  "fs",
  "path",
  "child_process",
  "crypto",
  "http",
  "https",
  "os",
  "stream",
  "buffer",
];

if (!existsSync(BUNDLE_PATH)) {
  console.error(`audit:bundle failed — ${BUNDLE_PATH} does not exist. Run "npm run build" first.`);
  process.exit(1);
}

const content = readFileSync(BUNDLE_PATH, "utf8");
const violations = [];

const builtinPattern = new RegExp(
  `\\brequire\\s*\\(\\s*["'](?:node:)?(${FORBIDDEN_BUILTINS.join("|")})(?:/[^"']*)?["']\\s*\\)`,
  "g"
);
for (const match of content.matchAll(builtinPattern)) {
  violations.push(`Forbidden Node.js built-in require: ${match[0]}`);
}

const nodePrefixedImportPattern = /["'](node:[a-z0-9_/-]+)["']/gi;
for (const match of content.matchAll(nodePrefixedImportPattern)) {
  violations.push(`Forbidden node:-prefixed module reference: ${match[0]}`);
}

const urlPattern = /https?:\/\/[^\s"'`)\\<>`]+/gi;
for (const match of content.matchAll(urlPattern)) {
  const rawUrl = match[0];
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== ALLOWED_ORIGIN) {
      violations.push(`Disallowed URL origin (${parsed.origin}): ${rawUrl}`);
    }
  } catch {
    violations.push(`Unparseable URL literal: ${rawUrl}`);
  }
}

if (violations.length > 0) {
  console.error("audit:bundle failed with the following violations:");
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log("audit:bundle passed: zero forbidden Node.js built-ins and all URLs match https://api.github.com.");
