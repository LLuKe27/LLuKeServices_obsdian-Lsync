/**
 * Simple glob matching used for sync exclusions.
 *
 * `*` matches any characters including `/`, so `<configDir>/*` covers a whole
 * subtree. Patterns are anchored (`^…$`).
 */
export function matchesGlob(path: string, pattern: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\?]/g, "\\$&");
  const regex = new RegExp(`^${escaped.replace(/\*/g, ".*")}$`);
  return regex.test(path);
}

export function isExcluded(path: string, patterns: string[]): boolean {
  return patterns.some((pattern) => matchesGlob(path, pattern));
}

/** OS-generated files that must never enter the repo. */
const OS_JUNK = [
  ".DS_Store",
  "*/.DS_Store",
  "._*",
  "*/._*",
  "Thumbs.db",
  "*/Thumbs.db",
  "desktop.ini",
  "*/desktop.ini",
  "*.tmp",
  ".trash/*",
  ".Trash/*",
];

/**
 * Config-folder patterns. `includeConfig` false keeps the whole config folder
 * out of sync; true syncs it but drops the device-specific, volatile files.
 */
export function configExcludePatterns(configDir: string, includeConfig: boolean): string[] {
  return includeConfig
    ? [`${configDir}/workspace`, `${configDir}/workspace.json`, `${configDir}/plugins/*/data.json`]
    : [configDir, `${configDir}/*`];
}

/**
 * The default editable exclusion list: config-folder handling plus `.git` and
 * OS junk. Shown in, and safe to edit from, the settings screen.
 */
export function defaultExcludePatterns(configDir: string, includeConfig: boolean): string[] {
  return [...configExcludePatterns(configDir, includeConfig), ".git", ".git/*", ...OS_JUNK];
}
