import { describe, expect, it } from "vitest";
import { computeLocalStatus, computeThreeWayDiff } from "../../src/sync/diff";
import { encodeUtf8 } from "../../src/sync/hash";
import type { LocalFileSnapshot, SyncState } from "../../src/types";

function snap(path: string, sha256: string, mtime = 100, size = 10): LocalFileSnapshot {
  return { path, sha256, mtime, size };
}

describe("computeLocalStatus", () => {
  it("classifies created, modified, deleted, and unchangedCount and sorts lexicographically", () => {
    const localFiles = new Map<string, LocalFileSnapshot>([
      ["z-created.md", snap("z-created.md", "sha-z")],
      ["B-created.md", snap("B-created.md", "sha-B")],
      ["a-created.md", snap("a-created.md", "sha-a")],
      ["z-mod.md", snap("z-mod.md", "new-z")],
      ["a-mod.md", snap("a-mod.md", "new-a")],
      ["same-1.md", snap("same-1.md", "same-sha-1")],
      ["same-2.md", snap("same-2.md", "same-sha-2")],
    ]);

    const state: SyncState = {
      lastSyncedCommitSha: "c1",
      lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
      files: {
        "z-mod.md": { sha256: "old-z", gitBlobSha: "g1", mtime: 50, size: 10 },
        "a-mod.md": { sha256: "old-a", gitBlobSha: "g2", mtime: 50, size: 10 },
        "same-1.md": { sha256: "same-sha-1", gitBlobSha: "g3", mtime: 50, size: 10 },
        "same-2.md": { sha256: "same-sha-2", gitBlobSha: "g4", mtime: 50, size: 10 },
        "z-del.md": { sha256: "del-z", gitBlobSha: "g5", mtime: 50, size: 10 },
        "a-del.md": { sha256: "del-a", gitBlobSha: "g6", mtime: 50, size: 10 },
      },
    };

    const skippedUnsafe = [{ path: "bad:name.md", kind: "windows-invalid" as const, detail: "illegal" }];

    const summary = computeLocalStatus(localFiles, state, skippedUnsafe);

    expect(summary).toEqual({
      created: ["B-created.md", "a-created.md", "z-created.md"],
      modified: ["a-mod.md", "z-mod.md"],
      deleted: ["a-del.md", "z-del.md"],
      unchangedCount: 2,
      skippedUnsafe,
    });
  });
});

describe("computeThreeWayDiff", () => {
  it("covers all 8 DiffKind classifications plus both-deleted unchanged and sorted output", async () => {
    const localFiles = new Map<string, LocalFileSnapshot>([
      ["01-unchanged.md", snap("01-unchanged.md", "sha-1")],
      ["02-local-created.md", snap("02-local-created.md", "sha-2")],
      ["03-local-modified.md", snap("03-local-modified.md", "sha-3-new")],
      // 04-local-deleted.md missing locally
      // 05-remote-created.md missing locally
      ["06-remote-modified.md", snap("06-remote-modified.md", "sha-6")],
      ["07-remote-deleted.md", snap("07-remote-deleted.md", "sha-7")],
      ["08-conflict-both-modified.md", snap("08-conflict-both-modified.md", "sha-8-local")],
      ["09-conflict-mod-local-del-remote.md", snap("09-conflict-mod-local-del-remote.md", "sha-9-local")],
      // 10-conflict-del-local-mod-remote.md missing locally
      // 11-both-deleted.md missing locally
    ]);

    const state: SyncState = {
      lastSyncedCommitSha: "commit-base",
      lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
      files: {
        "01-unchanged.md": { sha256: "sha-1", gitBlobSha: "blob-1", mtime: 10, size: 5 },
        "03-local-modified.md": { sha256: "sha-3-old", gitBlobSha: "blob-3", mtime: 10, size: 5 },
        "04-local-deleted.md": { sha256: "sha-4", gitBlobSha: "blob-4", mtime: 10, size: 5 },
        "06-remote-modified.md": { sha256: "sha-6", gitBlobSha: "blob-6-old", mtime: 10, size: 5 },
        "07-remote-deleted.md": { sha256: "sha-7", gitBlobSha: "blob-7", mtime: 10, size: 5 },
        "08-conflict-both-modified.md": { sha256: "sha-8-base", gitBlobSha: "blob-8-base", mtime: 10, size: 5 },
        "09-conflict-mod-local-del-remote.md": { sha256: "sha-9-base", gitBlobSha: "blob-9-base", mtime: 10, size: 5 },
        "10-conflict-del-local-mod-remote.md": { sha256: "sha-10-base", gitBlobSha: "blob-10-base", mtime: 10, size: 5 },
        "11-both-deleted.md": { sha256: "sha-11", gitBlobSha: "blob-11", mtime: 10, size: 5 },
      },
    };

    const remoteFiles = new Map<string, string>([
      ["01-unchanged.md", "blob-1"],
      ["03-local-modified.md", "blob-3"],
      ["04-local-deleted.md", "blob-4"],
      ["05-remote-created.md", "blob-5"],
      ["06-remote-modified.md", "blob-6-new"],
      // 07-remote-deleted.md missing remotely
      ["08-conflict-both-modified.md", "blob-8-remote"],
      // 09-conflict-mod-local-del-remote.md missing remotely
      ["10-conflict-del-local-mod-remote.md", "blob-10-remote"],
      // 11-both-deleted.md missing remotely
    ]);

    const entries = await computeThreeWayDiff(localFiles, state, remoteFiles);

    expect(entries.map((entry) => [entry.path, entry.kind])).toEqual([
      ["01-unchanged.md", "unchanged"],
      ["02-local-created.md", "local-created"],
      ["03-local-modified.md", "local-modified"],
      ["04-local-deleted.md", "local-deleted"],
      ["05-remote-created.md", "remote-created"],
      ["06-remote-modified.md", "remote-modified"],
      ["07-remote-deleted.md", "remote-deleted"],
      ["08-conflict-both-modified.md", "conflict"],
      ["09-conflict-mod-local-del-remote.md", "conflict"],
      ["10-conflict-del-local-mod-remote.md", "conflict"],
      ["11-both-deleted.md", "unchanged"],
    ]);

    expect(entries[1]).toEqual({
      path: "02-local-created.md",
      kind: "local-created",
      local: snap("02-local-created.md", "sha-2"),
    });
    expect(entries[4]).toEqual({
      path: "05-remote-created.md",
      kind: "remote-created",
      remoteBlobSha: "blob-5",
    });
    expect(entries[7]).toEqual({
      path: "08-conflict-both-modified.md",
      kind: "conflict",
      local: snap("08-conflict-both-modified.md", "sha-8-local"),
      state: { sha256: "sha-8-base", gitBlobSha: "blob-8-base", mtime: 10, size: 5 },
      remoteBlobSha: "blob-8-remote",
    });
  });

  it("handles bootstrap identical vs differing content via gitBlobSha1 and falls back to conflict without reader", async () => {
    const emptyState: SyncState = {
      lastSyncedCommitSha: null,
      lastSyncTimestamp: null,
      files: {},
    };

    const helloBytes = encodeUtf8("hello\n");
    const helloBlobSha = "ce013625030ba8dba906f756967f9e9ca394464a";

    const localFiles = new Map<string, LocalFileSnapshot>([
      ["same.md", snap("same.md", "sha-same")],
      ["different.md", snap("different.md", "sha-diff")],
    ]);

    const remoteFiles = new Map<string, string>([
      ["same.md", helloBlobSha],
      ["different.md", helloBlobSha],
    ]);

    const withReader = await computeThreeWayDiff(localFiles, emptyState, remoteFiles, async (path) => {
      if (path === "same.md") {
        return new Uint8Array(helloBytes).buffer;
      }
      return new Uint8Array(encodeUtf8("different content\n")).buffer;
    });

    expect(withReader.map((e) => [e.path, e.kind])).toEqual([
      ["different.md", "conflict"],
      ["same.md", "unchanged"],
    ]);

    const withoutReader = await computeThreeWayDiff(localFiles, emptyState, remoteFiles);
    expect(withoutReader.map((e) => [e.path, e.kind])).toEqual([
      ["different.md", "conflict"],
      ["same.md", "conflict"],
    ]);
  });

  it("treats both-modified files with identical bytes as unchanged when readLocalBytes is supplied", async () => {
    const helloBytes = encodeUtf8("hello\n");
    const helloBlobSha = "ce013625030ba8dba906f756967f9e9ca394464a";

    const state: SyncState = {
      lastSyncedCommitSha: "c1",
      lastSyncTimestamp: "2026-12-07T00:00:00.000Z",
      files: {
        "converged.md": {
          sha256: "old-sha",
          gitBlobSha: "old-blob",
          mtime: 10,
          size: 3,
        },
      },
    };

    const localFiles = new Map<string, LocalFileSnapshot>([
      ["converged.md", snap("converged.md", "new-sha-hello")],
    ]);
    const remoteFiles = new Map<string, string>([["converged.md", helloBlobSha]]);

    const result = await computeThreeWayDiff(
      localFiles,
      state,
      remoteFiles,
      async () => new Uint8Array(helloBytes).buffer,
    );

    expect(result).toHaveLength(1);
    expect(result[0].kind).toBe("unchanged");
  });
});
