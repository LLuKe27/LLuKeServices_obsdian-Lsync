import { CORRUPT_STATE_FILE_NAME, PLUGIN_ID, STATE_FILE_NAME } from "../constants";
import { defaultExcludePatterns } from "./exclude";

function normalizeConfigDir(configDir: string): string {
  const trimmed = configDir.trim().replace(/^\/+|\/+$/g, "");
  return trimmed || ".obsidian";
}

/**
 * Replaces raw and URL-encoded occurrences of the secret token with `[REDACTED]`.
 */
export function sanitizeErrorMessage(message: string, token: string): string {
  if (!token) {
    return message;
  }

  const encoded = encodeURIComponent(token);
  let result = encoded !== token ? message.split(encoded).join("[REDACTED]") : message;
  result = result.split(token).join("[REDACTED]");
  return result;
}

/**
 * Paths that must never be synced, regardless of user settings or `includeConfigDir`.
 */
export function getHardcodedIgnoredPaths(configDir: string): string[] {
  const dir = normalizeConfigDir(configDir);
  return [
    `${dir}/plugins/${PLUGIN_ID}/data.json`,
    `${dir}/plugins/${PLUGIN_ID}/${STATE_FILE_NAME}`,
    `${dir}/plugins/${PLUGIN_ID}/${CORRUPT_STATE_FILE_NAME}`,
    ".git",
    ".git/*",
  ];
}

/**
 * Combines hardcoded security exclusions, default config/OS exclusions, and
 * trimmed user patterns into a deduplicated ordered list.
 */
export function buildEffectiveExcludePatterns(
  configDir: string,
  includeConfigDir: boolean,
  userPatterns: string[],
): string[] {
  const dir = normalizeConfigDir(configDir);
  const seen = new Set<string>();
  const combined: string[] = [];

  const append = (patterns: string[]): void => {
    for (const pattern of patterns) {
      const trimmed = pattern.trim();
      if (!trimmed || seen.has(trimmed)) {
        continue;
      }
      seen.add(trimmed);
      combined.push(trimmed);
    }
  };

  append(getHardcodedIgnoredPaths(dir));
  append(defaultExcludePatterns(dir, includeConfigDir));
  append(userPatterns);

  return combined;
}

/**
 * Parses a comma- or newline-delimited exclude pattern string into deduplicated patterns.
 */
export function parseExcludePatternsInput(raw: string): string[] {
  const seen = new Set<string>();
  const patterns: string[] = [];

  for (const part of raw.split(/[,\n]/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    patterns.push(trimmed);
  }

  return patterns;
}

/**
 * Formats exclude patterns as a comma-separated string for settings display.
 */
export function formatExcludePatternsInput(patterns: string[]): string {
  return patterns
    .map((pattern) => pattern.trim())
    .filter((pattern) => pattern.length > 0)
    .join(", ");
}
