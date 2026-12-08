import { describe, expect, it } from "vitest";
import { isExcluded } from "../../src/util/exclude";
import {
  buildEffectiveExcludePatterns,
  formatExcludePatternsInput,
  getHardcodedIgnoredPaths,
  isHardcodedIgnoredPath,
  parseExcludePatternsInput,
  sanitizeErrorMessage,
} from "../../src/util/security";

describe("security & exclusion utilities", () => {
  it("redacts raw and URL-encoded tokens from messages", () => {
    const token = "ghp_SecretToken+1/2=";
    const encoded = encodeURIComponent(token);

    expect(
      sanitizeErrorMessage(`Auth failed with ${token} and query ?token=${encoded} (${token})`, token),
    ).toBe("Auth failed with [REDACTED] and query ?token=[REDACTED] ([REDACTED])");

    expect(sanitizeErrorMessage("No token present", "")).toBe("No token present");
  });

  it("blocks data.json, sync-state.json, sync-state.corrupt.json, and .git/* even when includeConfigDir is true and user patterns are empty", () => {
    for (const configDir of [".obsidian", ".obsidian-dev", "/.obsidian-custom/"]) {
      const normalized = configDir.replace(/^\/+|\/+$/g, "");
      const hardcoded = getHardcodedIgnoredPaths(configDir);
      const effective = buildEffectiveExcludePatterns(configDir, true, []);

      expect(hardcoded).toEqual([
        `${normalized}/plugins/manual-github-vault-sync/data.json`,
        `${normalized}/plugins/manual-github-vault-sync/sync-state.json`,
        `${normalized}/plugins/manual-github-vault-sync/sync-state.corrupt.json`,
        ".git",
        ".git/*",
      ]);

      expect(isExcluded(`${normalized}/plugins/manual-github-vault-sync/data.json`, effective)).toBe(true);
      expect(isExcluded(`${normalized}/plugins/manual-github-vault-sync/sync-state.json`, effective)).toBe(true);
      expect(isExcluded(`${normalized}/plugins/manual-github-vault-sync/sync-state.corrupt.json`, effective)).toBe(true);
      expect(isExcluded(".git", effective)).toBe(true);
      expect(isExcluded(".git/config", effective)).toBe(true);
      expect(isExcluded(".git/objects/ab/cdef", effective)).toBe(true);
      expect(isExcluded(`${normalized}/app.json`, effective)).toBe(false);
    }
  });

  it("excludes whole configDir when includeConfigDir is false, and merges trimmed user patterns without duplicates", () => {
    const effective = buildEffectiveExcludePatterns(".obsidian", false, [
      "  .obsidian/workspace.json ",
      ".git/*",
      "",
      "  private/**  ",
      "private/**",
      "  .trash/* ",
    ]);

    expect(isExcluded(".obsidian", effective)).toBe(true);
    expect(isExcluded(".obsidian/app.json", effective)).toBe(true);
    expect(isExcluded(".obsidian/plugins/manual-github-vault-sync/data.json", effective)).toBe(true);
    expect(isExcluded("private/secret.md", effective)).toBe(true);
    expect(isExcluded("notes/daily.md", effective)).toBe(false);

    expect(new Set(effective).size).toBe(effective.length);
    expect(effective).toContain("private/**");
  });

  it("parses and formats comma-separated exclude patterns cleanly", () => {
    const parsed = parseExcludePatternsInput(" .obsidian/workspace.json , , .trash/* ,\n private/*\r\n.trash/* , ");
    expect(parsed).toEqual([".obsidian/workspace.json", ".trash/*", "private/*"]);

    expect(formatExcludePatternsInput([" .obsidian/workspace.json ", "", " .trash/* "])).toBe(
      ".obsidian/workspace.json, .trash/*",
    );
  });

  it("treats whitespace-only tokens as empty in sanitizeErrorMessage", () => {
    expect(sanitizeErrorMessage("Auth failed   with spaces", "   ")).toBe(
      "Auth failed   with spaces",
    );
  });

  it("blocks case-variant hardcoded secret and git paths regardless of casing", () => {
    expect(
      isHardcodedIgnoredPath(".OBSIDIAN/plugins/manual-github-vault-sync/data.json", ".obsidian"),
    ).toBe(true);
    expect(
      isHardcodedIgnoredPath(
        ".Obsidian/Plugins/manual-github-vault-sync/Sync-State.json",
        ".obsidian",
      ),
    ).toBe(true);
    expect(
      isHardcodedIgnoredPath(
        ".OBSIDIAN/plugins/manual-github-vault-sync/SYNC-STATE.CORRUPT.JSON",
        ".obsidian",
      ),
    ).toBe(true);
    expect(isHardcodedIgnoredPath(".GIT", ".obsidian")).toBe(true);
    expect(isHardcodedIgnoredPath(".GIT/config", ".obsidian")).toBe(true);
    expect(isHardcodedIgnoredPath(".Git/objects/ab/cdef", ".obsidian")).toBe(true);
    expect(
      isHardcodedIgnoredPath(
        ".Obsidian-Dev/plugins/manual-github-vault-sync/data.json",
        ".obsidian-dev",
      ),
    ).toBe(true);

    expect(isHardcodedIgnoredPath(".OBSIDIAN/app.json", ".obsidian")).toBe(false);
    expect(isHardcodedIgnoredPath("notes/daily.md", ".obsidian")).toBe(false);
  });
});
