import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PLUGIN_ID, GITHUB_API_BASE, MAX_BLOB_CONCURRENCY } from "../src/constants";
import { DEFAULT_SETTINGS } from "../src/types";

describe("scaffold & metadata", () => {
  it("pins plugin identity, mobile compatibility, and zero runtime dependencies", () => {
    const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));

    expect(manifest.id).toBe("manual-github-vault-sync");
    expect(manifest.isDesktopOnly).toBe(false);
    expect(pkg.dependencies).toBeUndefined();
    expect(PLUGIN_ID).toBe("manual-github-vault-sync");
    expect(GITHUB_API_BASE).toBe("https://api.github.com");
    expect(MAX_BLOB_CONCURRENCY).toBe(4);
    expect(DEFAULT_SETTINGS.branch).toBe("main");
    expect(DEFAULT_SETTINGS.includeConfigDir).toBe(false);
    expect(DEFAULT_SETTINGS.excludePatterns).toEqual([".obsidian/workspace.json", ".trash/*"]);
  });
});
