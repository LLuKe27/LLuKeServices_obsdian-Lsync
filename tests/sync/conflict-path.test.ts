import { describe, expect, it } from "vitest";
import { buildConflictRemotePath } from "../../src/sync/conflict-path";

describe("buildConflictRemotePath", () => {
  it("inserts .conflict-remote before extension for nested files, dotfiles, and multi-dot names", async () => {
    const noneExist = () => false;

    await expect(buildConflictRemotePath("Notas/Nota.md", noneExist)).resolves.toBe(
      "Notas/Nota.conflict-remote.md",
    );
    await expect(buildConflictRemotePath("README", noneExist)).resolves.toBe("README.conflict-remote");
    await expect(buildConflictRemotePath(".obsidian/app.json", noneExist)).resolves.toBe(
      ".obsidian/app.conflict-remote.json",
    );
    await expect(buildConflictRemotePath(".gitignore", noneExist)).resolves.toBe(".gitignore.conflict-remote");
    await expect(buildConflictRemotePath(".obsidian/.hidden", noneExist)).resolves.toBe(
      ".obsidian/.hidden.conflict-remote",
    );
    await expect(buildConflictRemotePath("archive.tar.gz", noneExist)).resolves.toBe(
      "archive.tar.conflict-remote.gz",
    );
    await expect(buildConflictRemotePath(".env.local", noneExist)).resolves.toBe(".env.conflict-remote.local");
  });

  it("increments -2, -3 suffixes when conflict copies already exist", async () => {
    const existing = new Set([
      "Notas/Nota.conflict-remote.md",
      "Notas/Nota.conflict-remote-2.md",
      "README.conflict-remote",
    ]);

    await expect(
      buildConflictRemotePath("Notas/Nota.md", async (candidate) => existing.has(candidate)),
    ).resolves.toBe("Notas/Nota.conflict-remote-3.md");

    await expect(
      buildConflictRemotePath("README", (candidate) => existing.has(candidate)),
    ).resolves.toBe("README.conflict-remote-2");
  });
});
