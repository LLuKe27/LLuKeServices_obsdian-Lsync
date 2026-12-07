# Manual GitHub Vault Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and ship the personal `manual-github-vault-sync` Obsidian plugin (Desktop & Mobile) refactored from `giljae/obsidian-github-sync`, using only Obsidian `requestUrl` against `https://api.github.com`, Fine-grained PAT auth, SHA-256 local state tracking, manual Pull/Push/Status commands, and clean publication to `https://github.com/LLuKe27/LLuKeServices_obsdian-Lsync.git`.

**Architecture:** Clone-audit-strip upstream tooling and cross-platform utilities (`exclude`, `path-safety`, `network`, `conflict-diff`, `status-bar`), delete all `isomorphic-git`/OAuth/auto-sync code, and implement focused pure/injected modules under `src/http.ts`, `src/util/security.ts`, `src/github/api.ts`, `src/sync/*`, `src/ui/*`, and a thin `src/main.ts` with zero background listeners.

**Tech Stack:** TypeScript 5.6 (strict), Obsidian Plugin API (`requestUrl`, `Vault`, `Plugin`, `Modal`, `PluginSettingTab`), Web Crypto API (`crypto.subtle`), esbuild (CJS/ES2018), Vitest (Node 24).

**Spec:** `docs/superpowers/specs/2026-12-07-manual-github-vault-sync-design.md`

---

## Global Constraints

- Zero `vault.on(...)`, zero `registerInterval(...)`, zero `setInterval`, zero network calls in `onload()` or `onLayoutReady()`.
- Zero runtime `dependencies` in `package.json`; compiled `main.js` contains zero Node.js built-in imports (`fs`, `path`, `child_process`, `crypto`, `http`, `https`, `os`, `stream`, `buffer`).
- All network calls route through `src/http.ts` (`requestUrl`) and must pass `new URL(url).origin === "https://api.github.com"`.
- Hardcoded exclusions always block `${configDir}/plugins/manual-github-vault-sync/data.json`, `${configDir}/plugins/manual-github-vault-sync/sync-state.json`, `${configDir}/plugins/manual-github-vault-sync/sync-state.corrupt.json`, `.git`, `.git/*` regardless of `includeConfigDir` or user `excludePatterns`.
- Never log the Fine-grained PAT; sanitize any token occurrence to `"[REDACTED]"` in errors/notices.
- Metadata fixed: `id: "manual-github-vault-sync"`, `name: "Manual GitHub Vault Sync"`, `version: "1.0.0"`, `minAppVersion: "1.5.0"`, `author: "LLuKe"`, `authorUrl: "https://github.com/LLuKe27"`, `isDesktopOnly: false`.
- UI strings, commands, and notices match the Portuguese copy in the spec.
- `PATCH /git/refs/heads/{branch}` always uses `force: false`; commit messages follow `vault sync [mobile|desktop]: YYYY-MM-DD HH:mm`; blob concurrency capped at `4`.

## Review Focus

- Large binary attachments (>200 KB) and GitHub Base64 payloads with embedded `\r\n` newlines must round-trip byte-for-byte without stack overflow → pinned in **Task 3**.
- Partial network failure during Pull blob downloads must NOT advance `lastSyncedCommitSha` in `sync-state.json` → pinned in **Task 6**.
- Vault paths with spaces, Portuguese accents, and nested folders (`Notas/Projeto Final/Café 2026.md`) must encode cleanly per segment in Contents API and auto-create parent folders on Pull → pinned in **Task 5** and **Task 6**.
- Concurrent push race condition (`422` non-fast-forward on `PATCH /git/refs/heads/{branch}`) must surface the exact Fast-Forward blocked message without mutating `sync-state.json` → pinned in **Task 5** and **Task 6**.
- Enabling `includeConfigDir: true` and clearing user `excludePatterns` must still block `data.json`, `sync-state.json`, `sync-state.corrupt.json`, and `.git/*` from both Push and Pull → pinned in **Task 2** and **Task 7**.

---

## File Structure

- `manifest.json` — Plugin manifest (`manual-github-vault-sync`, `isDesktopOnly: false`).
- `package.json` — Dev-only toolchain and verification/packaging scripts (no runtime `dependencies`).
- `esbuild.config.mjs`, `vitest.config.ts`, `tsconfig.json`, `.gitignore` — Build, test, TypeScript, and Git ignore configuration audited from upstream.
- `scripts/audit-bundle.mjs` — Post-build check asserting `main.js` has no Node built-ins and no non-GitHub-API URLs.
- `scripts/package-dist.mjs` — Copies `main.js`, `manifest.json`, `styles.css` into `dist/manual-github-vault-sync/`.
- `src/constants.ts` — Plugin constants (`PLUGIN_ID`, `GITHUB_API_BASE`, `MAX_BLOB_CONCURRENCY = 4`, etc.).
- `src/types.ts` — Shared domain, settings, GitHub, diff, and sync result types.
- `src/http.ts` — `assertAllowedUrl` and `httpRequest` wrapping Obsidian `requestUrl`.
- `src/util/exclude.ts`, `src/util/path-safety.ts`, `src/util/network.ts`, `src/util/conflict-diff.ts` — Audited upstream utilities.
- `src/util/security.ts` — Token sanitization, hardcoded ignore list, effective exclusion builder, CSV pattern parsing.
- `src/sync/hash.ts` — Web Crypto `sha256Hex`, `gitBlobSha1`, chunked Base64, UTF-8 / text vs binary detection.
- `src/sync/state-store.ts` — `StateStore` reading/writing `sync-state.json` with corrupt-JSON backup recovery.
- `src/sync/vault-scanner.ts` — `scanVaultFiles` with `mtime`/`size` hash caching, optional `.obsidian/` traversal, and `path-safety` filtering.
- `src/sync/diff.ts` — Pure `computeLocalStatus` and `computeThreeWayDiff` (all 8 states + `gitBlobSha1` bootstrap).
- `src/sync/conflict-path.ts` — `buildConflictRemotePath` generating non-colliding `.conflict-remote` filenames.
- `src/github/api.ts` — `GitHubClient` (GitHub REST + Git Data API + `testConnection`) and `GitHubApiError`.
- `src/sync/engine.ts` — `SyncEngine` (`getLocalStatus`, `pull`, `push`) injected with `VaultPort`, `GitHubPort`, `ConflictResolverPort`, `PlatformPort`.
- `src/ui/status-bar.ts`, `src/ui/settings-tab.ts`, `src/ui/conflict-modal.ts`, `src/ui/status-modal.ts`, `styles.css` — Obsidian UI components and styles.
- `src/main.ts` — Thin Obsidian `Plugin` wiring commands, ribbon icons, settings tab, status bar, and `isSyncing` lock.
- `tests/mocks/obsidian.ts`, `tests/setup.ts`, `tests/helpers/memory-vault.ts`, `tests/helpers/fake-github.ts`, `tests/helpers/http-github-server.ts` — Test harness and in-memory adapters.
- `tests/**/*.test.ts` — Unit, integration matrix (6 scenarios), and plugin lifecycle tests.
- `README.md` — Portuguese guide for Fine-grained PAT setup, Desktop/Android/iOS install, and daily Pull/Push usage.

---

### Task 1: Upstream Clone-Audit-Strip, Metadata & Build/Test Scaffolding

**Files:**
- Move: `plano_de_desenvolvimento_obsidian_manual_github_sync.md` -> `docs/plano_de_desenvolvimento_obsidian_manual_github_sync.md`
- Create/Copy: `esbuild.config.mjs`, `vitest.config.ts`, `tsconfig.json`, `.gitignore`, `manifest.json`, `package.json`, `src/constants.ts`, `src/types.ts`, `src/util/exclude.ts`, `src/util/path-safety.ts`, `src/util/network.ts`, `src/util/conflict-diff.ts`, `styles.css`, `scripts/audit-bundle.mjs`, `scripts/package-dist.mjs`, `tests/setup.ts`, `tests/mocks/obsidian.ts`, `tests/scaffold.test.ts`

**Interfaces:**
- Produces in `src/constants.ts`: `PLUGIN_ID`, `PLUGIN_NAME`, `GITHUB_API_BASE`, `DEFAULT_BRANCH`, `STATE_FILE_NAME`, `CORRUPT_STATE_FILE_NAME`, `MAX_BLOB_CONCURRENCY`
- Produces in `src/types.ts`: `PluginSettings`, `DEFAULT_SETTINGS`, `FileStateEntry`, `SyncState`, `LocalFileSnapshot`, `RemoteTreeResult`, `DiffKind`, `DiffEntry`, `LocalStatusSummary`, `ConflictResolutionChoice`, `SyncStatus`, `ConnectionTestResult`, `PullResult`, `PushResult`, `GitHubConfig`, `VaultPort`, `GitHubPort`, `ConflictResolverPort`, `PlatformPort`

- [ ] **Step 1: Clone upstream to a temp folder, strip `.git`, copy only audited files, and relocate original plan**

Run in PowerShell:
```powershell
$tmp = Join-Path $env:TEMP "obsidian-github-sync-audit"
if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
git clone --depth 1 https://github.com/giljae/obsidian-github-sync.git $tmp
Remove-Item -Recurse -Force (Join-Path $tmp ".git")
New-Item -ItemType Directory -Force -Path "docs","scripts","src/util","src/sync","src/github","src/ui","tests/mocks","tests/helpers","tests/util","tests/sync","tests/github","tests/ui","tests/integration" | Out-Null
Copy-Item "$tmp/esbuild.config.mjs","$tmp/vitest.config.ts","$tmp/tsconfig.json","$tmp/styles.css" -Destination "." -Force
Copy-Item "$tmp/src/util/exclude.ts","$tmp/src/util/path-safety.ts","$tmp/src/util/network.ts","$tmp/src/util/conflict-diff.ts" -Destination "src/util/" -Force
Copy-Item "$tmp/tests/setup.ts" -Destination "tests/setup.ts" -Force
Copy-Item "$tmp/tests/mocks/obsidian.ts" -Destination "tests/mocks/obsidian.ts" -Force
Remove-Item -Recurse -Force $tmp
if (Test-Path "plano_de_desenvolvimento_obsidian_manual_github_sync.md") {
  Move-Item "plano_de_desenvolvimento_obsidian_manual_github_sync.md" "docs/plano_de_desenvolvimento_obsidian_manual_github_sync.md" -Force
}
```
Update `src/util/network.ts` so `sleep` uses `globalThis.setTimeout` and `DEFAULT_DELAYS_MS = [500, 1500, 3000]` (fast tests, mobile-safe without requiring `window`).

- [ ] **Step 2: Write `manifest.json`, `package.json`, `.gitignore`, `scripts/audit-bundle.mjs`, `scripts/package-dist.mjs`**

Set exact `manifest.json` fields from the spec (`id: "manual-github-vault-sync"`, `name: "Manual GitHub Vault Sync"`, `version: "1.0.0"`, `minAppVersion: "1.5.0"`, `author: "LLuKe"`, `authorUrl: "https://github.com/LLuKe27"`, `isDesktopOnly: false`).
Set `package.json` with zero `dependencies` and scripts `dev`, `build`, `test`, `typecheck`, `audit:bundle`, `package:dist`.
Add `dist/`, `node_modules/`, `main.js`, `.env`, `*.log`, `.superpowers/`, `/data.json`, `sync-state.json` to `.gitignore`.
Implement `scripts/audit-bundle.mjs` (reads `main.js`, fails non-zero on Node built-in `require("...")` / `require("node:...")` or any `http(s)://` literal outside `https://api.github.com`) and `scripts/package-dist.mjs` (copies `main.js`, `manifest.json`, `styles.css` to `dist/manual-github-vault-sync/`).

- [ ] **Step 3: Write `tests/scaffold.test.ts` (RED)**

```ts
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
```

- [ ] **Step 4: Install devDependencies and verify RED**

Run: `npm install; npm test`
Expected: `npm install` succeeds with zero runtime `dependencies`; `tests/scaffold.test.ts` FAILS because `src/constants.ts` and `src/types.ts` do not exist yet.

- [ ] **Step 5: Implement `src/constants.ts` and `src/types.ts` (GREEN)**

Define all constants and exact TypeScript interfaces listed in `**Interfaces:**` (including `VaultPort`, `GitHubPort`, `ConflictResolverPort`, `PlatformPort` used by `SyncEngine` and UI in Tasks 4–8).

- [ ] **Step 6: Verify tests and typecheck pass**

Run: `npm test; npm run typecheck`
Expected: PASS on `tests/scaffold.test.ts` and zero TypeScript errors.

- [ ] **Step 7: Commit**

```powershell
git add .gitignore manifest.json package.json package-lock.json esbuild.config.mjs vitest.config.ts tsconfig.json styles.css docs/plano_de_desenvolvimento_obsidian_manual_github_sync.md scripts/ src/constants.ts src/types.ts src/util/ tests/setup.ts tests/mocks/obsidian.ts tests/scaffold.test.ts
git commit -m "chore: scaffold manual-github-vault-sync from audited upstream base"
```

---

### Task 2: Network Origin Guard (`src/http.ts`) & Security/Exclusion Utilities (`src/util/security.ts`)

**Files:**
- Create: `src/http.ts`, `src/util/security.ts`
- Test: `tests/http.test.ts`, `tests/util/security.test.ts`

**Interfaces:**
- Consumes: `PLUGIN_ID`, `STATE_FILE_NAME`, `CORRUPT_STATE_FILE_NAME` from `src/constants.ts`; `defaultExcludePatterns`, `isExcluded` from `src/util/exclude.ts`
- Produces in `src/http.ts`:
  - `assertAllowedUrl(url: string): URL`
  - `httpRequest(params: RequestUrlParam): Promise<RequestUrlResponse>`
- Produces in `src/util/security.ts`:
  - `sanitizeErrorMessage(message: string, token: string): string`
  - `getHardcodedIgnoredPaths(configDir: string): string[]`
  - `buildEffectiveExcludePatterns(configDir: string, includeConfigDir: boolean, userPatterns: string[]): string[]`
  - `parseExcludePatternsInput(raw: string): string[]`
  - `formatExcludePatternsInput(patterns: string[]): string`

- [ ] **Step 1: Write failing tests in `tests/http.test.ts` and `tests/util/security.test.ts` (RED)**

```ts
// tests/http.test.ts
describe("http origin guard", () => {
  it("allows https://api.github.com URLs and delegates to requestUrl", async () => { /* ... */ });
  it("rejects non-GitHub-API origins before calling requestUrl", async () => {
    await expect(httpRequest({ url: "https://github.com/login/device/code" })).rejects.toThrow();
    await expect(httpRequest({ url: "https://evil.example.com/repos" })).rejects.toThrow();
    await expect(httpRequest({ url: "http://api.github.com/repos/a/b" })).rejects.toThrow();
    await expect(httpRequest({ url: "/repos/a/b" })).rejects.toThrow();
  });
});

// tests/util/security.test.ts
describe("security & hardcoded exclusions", () => {
  it("redacts raw and URL-encoded tokens from messages", () => { /* ... */ });
  it("blocks data.json, sync-state.json, sync-state.corrupt.json, and .git/* even when includeConfigDir is true and user patterns are empty", () => {
    const patterns = buildEffectiveExcludePatterns(".obsidian", true, []);
    expect(isExcluded(".obsidian/plugins/manual-github-vault-sync/data.json", patterns)).toBe(true);
    expect(isExcluded(".obsidian/plugins/manual-github-vault-sync/sync-state.json", patterns)).toBe(true);
    expect(isExcluded(".obsidian/plugins/manual-github-vault-sync/sync-state.corrupt.json", patterns)).toBe(true);
    expect(isExcluded(".git/config", patterns)).toBe(true);
  });
  it("parses and formats comma-separated exclude patterns cleanly", () => { /* ... */ });
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run tests/http.test.ts tests/util/security.test.ts`
Expected: FAIL (modules missing).

- [ ] **Step 3: Implement `src/http.ts` and `src/util/security.ts` (GREEN)**

In `src/http.ts`: validate `new URL(url).origin === "https://api.github.com"` in `assertAllowedUrl` before calling `requestUrl`.
In `src/util/security.ts`: redact raw + `encodeURIComponent(token)` in `sanitizeErrorMessage`, build hardcoded paths with normalized `configDir`, merge with `defaultExcludePatterns(configDir, includeConfigDir)` and trimmed `userPatterns`.

- [ ] **Step 4: Run full test suite and typecheck**

Run: `npm test; npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/http.ts src/util/security.ts tests/http.test.ts tests/util/security.test.ts
git commit -m "feat: add api.github.com origin guard and credential exclusion utilities"
```

---

### Task 3: Web Crypto Hashing, Chunked Base64 & Text/Binary Detection (`src/sync/hash.ts`)

**Files:**
- Create: `src/sync/hash.ts`
- Test: `tests/sync/hash.test.ts`

**Interfaces:**
- Consumes: Web Crypto (`globalThis.crypto.subtle`), `TextEncoder`, `TextDecoder`
- Produces in `src/sync/hash.ts`:
  - `sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string>`
  - `gitBlobSha1(bytes: ArrayBuffer | Uint8Array): Promise<string>`
  - `arrayBufferToBase64(buffer: ArrayBuffer): string`
  - `base64ToArrayBuffer(base64: string): ArrayBuffer`
  - `isLikelyTextFile(path: string, bytes: Uint8Array): boolean`
  - `decodeUtf8(bytes: Uint8Array): string`
  - `encodeUtf8(text: string): Uint8Array`

- [ ] **Step 1: Write failing tests in `tests/sync/hash.test.ts` (RED)**

Include tests for:
- Known SHA-256 hex digest (`"abc"` -> `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`)
- Known Git blob SHA-1 (`"hello\n"` -> `ce013625030ba8dba906f756967f9e9ca394464a`)
- Round-trip `arrayBufferToBase64` / `base64ToArrayBuffer` on a **256 KB (>200 KB)** binary buffer and stripping embedded `\r\n` newlines from GitHub API Base64 responses (Review Focus #1)
- `isLikelyTextFile` returning `true` for UTF-8 Markdown with Portuguese accents (`"Café — Notas\n"`) and `false` for PNG bytes containing `0x00` or invalid UTF-8 sequences.

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run tests/sync/hash.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/sync/hash.ts` (GREEN)**

Use `crypto.subtle.digest`, 8192-byte chunking for `btoa`, whitespace stripping before `atob`, and `new TextDecoder("utf-8", { fatal: true })` + null-byte check in first 8192 bytes for `isLikelyTextFile`.

- [ ] **Step 4: Run full test suite and typecheck**

Run: `npm test; npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/sync/hash.ts tests/sync/hash.test.ts
git commit -m "feat: add Web Crypto SHA-256/SHA-1 hashing and chunked Base64 helpers"
```

---

### Task 4: State Store, Vault Scanner, Pure Three-Way Diff & Conflict Paths

**Files:**
- Create: `src/sync/state-store.ts`, `src/sync/vault-scanner.ts`, `src/sync/diff.ts`, `src/sync/conflict-path.ts`
- Test: `tests/sync/state-store.test.ts`, `tests/sync/vault-scanner.test.ts`, `tests/sync/diff.test.ts`, `tests/sync/conflict-path.test.ts`

**Interfaces:**
- Consumes: `PLUGIN_ID`, `STATE_FILE_NAME`, `CORRUPT_STATE_FILE_NAME` (`src/constants.ts`); `SyncState`, `LocalFileSnapshot`, `DiffEntry`, `LocalStatusSummary`, `VaultPort` (`src/types.ts`); `buildEffectiveExcludePatterns` (`src/util/security.ts`); `isExcluded` (`src/util/exclude.ts`); `findUnsafePaths` (`src/util/path-safety.ts`); `sha256Hex`, `gitBlobSha1` (`src/sync/hash.ts`)
- Produces:
  - `StateStore` (`load(): Promise<{ state: SyncState; recoveredFromCorrupt: boolean }>`, `save(state: SyncState): Promise<void>`, `getStatePath(): string`)
  - `scanVaultFiles(vault: VaultPort, opts: { includeConfigDir: boolean; excludePatterns: string[]; previousState?: SyncState }): Promise<{ files: Map<string, LocalFileSnapshot>; skippedUnsafe: UnsafePath[] }>`
  - `computeLocalStatus(localFiles: Map<string, LocalFileSnapshot>, state: SyncState, skippedUnsafe?: UnsafePath[]): LocalStatusSummary`
  - `computeThreeWayDiff(localFiles: Map<string, LocalFileSnapshot>, state: SyncState, remoteFiles: Map<string, string>, readLocalBytes?: (path: string) => Promise<ArrayBuffer>): Promise<DiffEntry[]>`
  - `buildConflictRemotePath(originalPath: string, exists: (path: string) => Promise<boolean> | boolean): Promise<string>`

- [ ] **Step 1: Write failing tests for all 4 modules (RED)**

Write focused tests covering:
- `state-store.test.ts`: missing file returns empty state; valid JSON loads schema; corrupt JSON backs up to `sync-state.corrupt.json` and returns `recoveredFromCorrupt: true` + empty state; `save` ensures parent folder exists.
- `vault-scanner.test.ts`: skips hardcoded secrets even with `includeConfigDir: true` and `excludePatterns: []`; skips `findUnsafePaths` (e.g. `bad:name.md`, case collisions) and returns them in `skippedUnsafe`; reuses `state.files[path].sha256` without calling `readBinary` when `mtime` and `size` match, and recomputes when either changes; recurses `configDir` when `includeConfigDir: true`.
- `diff.test.ts`: `computeLocalStatus` lists `created`, `modified`, `deleted`; `computeThreeWayDiff` covers all 8 `DiffKind` values (`unchanged`, `local-created`, `local-modified`, `local-deleted`, `remote-created`, `remote-modified`, `remote-deleted`, `conflict` including modified-local + deleted-remote and bootstrap identical-content check via `gitBlobSha1` producing `unchanged`).
- `conflict-path.test.ts`: `Notas/Nota.md` -> `Notas/Nota.conflict-remote.md`, `README` -> `README.conflict-remote`, existing collision -> `Notas/Nota.conflict-remote-2.md` -> `-3.md`.

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run tests/sync/state-store.test.ts tests/sync/vault-scanner.test.ts tests/sync/diff.test.ts tests/sync/conflict-path.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `state-store.ts`, `vault-scanner.ts`, `diff.ts`, `conflict-path.ts` (GREEN)**

Keep functions small, pure where possible, and free of direct Obsidian `TFile` imports inside `diff.ts` and `conflict-path.ts`.

- [ ] **Step 4: Run full test suite and typecheck**

Run: `npm test; npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/sync/state-store.ts src/sync/vault-scanner.ts src/sync/diff.ts src/sync/conflict-path.ts tests/sync/state-store.test.ts tests/sync/vault-scanner.test.ts tests/sync/diff.test.ts tests/sync/conflict-path.test.ts
git commit -m "feat: add sync state store, cached vault scanner, three-way diff, and conflict path builder"
```

---

### Task 5: GitHub REST & Git Data API Client (`src/github/api.ts`)

**Files:**
- Create: `src/github/api.ts`
- Test: `tests/github/api.test.ts`

**Interfaces:**
- Consumes: `GITHUB_API_BASE` (`src/constants.ts`), `httpRequest` (`src/http.ts`), `sanitizeErrorMessage` (`src/util/security.ts`), `withTransientRetry` (`src/util/network.ts`), `base64ToArrayBuffer` (`src/sync/hash.ts`), `ConnectionTestResult`, `GitHubConfig`, `GitHubPort` (`src/types.ts`)
- Produces in `src/github/api.ts`:
  - `GitHubApiError` (`status: number`, `code: "empty-repo" | "non-fast-forward" | "unauthorized" | "forbidden" | "not-found" | "api-error"`)
  - `GitHubClient` implementing `GitHubPort` (`testConnection`, `getBranchHead`, `getCommit`, `getTreeRecursive`, `getBlob`, `createBlob`, `createTree`, `createCommit`, `updateBranchRef`, `createInitialFileViaContentsApi`)

- [ ] **Step 1: Write failing tests in `tests/github/api.test.ts` (RED)**

Test via `__setRequestUrlHandler`:
- `testConnection`: `200` with `permissions.push: true` + existing branch vs `409` empty repo vs `403`/`401` with token masked as `"[REDACTED]"` in thrown/returned message.
- `getBranchHead`: returns `{ commitSha }` on `200`, `null` on `409` (empty repo) or `404`.
- `getCommit` and `getTreeRecursive`: filters `node.type === "blob"` and preserves `truncated` flag.
- `getBlob`: strips `\r\n` and returns exact `ArrayBuffer` bytes.
- `createBlob`, `createTree` (including `sha: null` deletion entries), `createCommit`, `updateBranchRef` (sends `force: false`, maps `422` to `GitHubApiError` with `code: "non-fast-forward"` — Review Focus #4).
- `createInitialFileViaContentsApi`: encodes each path segment cleanly (`Notas/Projeto Final/Café 2026.md` -> `Notas/Projeto%20Final/Caf%C3%A9%202026.md` — Review Focus #3) and extracts `{ commitSha, blobSha }`.

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run tests/github/api.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/github/api.ts` (GREEN)**

Ensure every error message passes through `sanitizeErrorMessage(msg, config.githubToken)` and `encodeRepoPath` encodes segment-by-segment (`path.split("/").map(encodeURIComponent).join("/")`).

- [ ] **Step 4: Run full test suite and typecheck**

Run: `npm test; npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/github/api.ts tests/github/api.test.ts
git commit -m "feat: add GitHub REST and Git Data API client with token sanitization"
```

---

### Task 6: Manual Sync Engine (`src/sync/engine.ts`) — `getLocalStatus`, `pull`, `push`

**Files:**
- Create: `src/sync/engine.ts`, `tests/helpers/memory-vault.ts`, `tests/helpers/fake-github.ts`
- Test: `tests/sync/engine.test.ts`

**Interfaces:**
- Consumes: `MAX_BLOB_CONCURRENCY` (`src/constants.ts`), `SyncEngine` dependencies (`VaultPort`, `GitHubPort`, `ConflictResolverPort`, `PlatformPort`), `StateStore`, `scanVaultFiles`, `computeLocalStatus`, `computeThreeWayDiff`, `buildConflictRemotePath`, `GitHubApiError`, `hash.ts` helpers
- Produces in `src/sync/engine.ts`:
  - `SyncEngine` with `getLocalStatus(config): Promise<LocalStatusSummary>`, `pull(config): Promise<PullResult>`, `push(config): Promise<PushResult>`

- [ ] **Step 1: Build `tests/helpers/memory-vault.ts` and `tests/helpers/fake-github.ts`, then write failing tests in `tests/sync/engine.test.ts` (RED)**

Write explicit tests for:
- `getLocalStatus`: offline (`GitHubPort` methods never called).
- `pull`:
  - Empty repo -> `{ status: "empty-repo" }`.
  - Matching `commitSha` -> `{ status: "up-to-date" }`, zero `getBlob` calls.
  - `truncated: true` -> throws error without modifying vault or state.
  - Creates nested parent folders (`Notas/Projeto Final/Café 2026.md`) automatically on Pull (Review Focus #3).
  - Partial failure on `getBlob` -> throws AND preserves old `lastSyncedCommitSha` in `sync-state.json` (Review Focus #2).
  - `remote-deleted` removes unchanged local files only.
  - Conflict modified-local + deleted-remote keeps local file, removes stale `sync-state` entry, emits warning.
  - Binary conflict auto-saves `<name>.conflict-remote.<ext>` without calling `ConflictResolverPort`.
  - Text conflict invokes `ConflictResolverPort` and handles `"keep-local"`, `"use-remote"`, and `"save-both"`.
- `push`:
  - Throws exact message `"Push bloqueado: existem alterações mais recentes no GitHub que ainda não foram baixadas. Execute o comando PULL antes de enviar."` when remote head differs from `lastSyncedCommitSha`.
  - `422` non-fast-forward on `updateBranchRef` throws the same Fast-Forward message without mutating `sync-state.json` (Review Focus #4).
  - Empty repo bootstrap with 1 file and with multiple files (1st via `createInitialFileViaContentsApi`, remaining in one atomic Git Data API commit).
  - Normal push with created + modified + deleted (`sha: null`), commit message matching `/^vault sync \[(desktop|mobile)\]: \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/`, peak concurrent `createBlob` calls `<= 4`.

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run tests/sync/engine.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/sync/engine.ts` (GREEN)**

Implement bounded concurrency worker pool (`MAX_BLOB_CONCURRENCY = 4`), `SyncEngine` validation, `getLocalStatus`, `pull`, and `push`.

- [ ] **Step 4: Run full test suite and typecheck**

Run: `npm test; npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add src/sync/engine.ts tests/helpers/memory-vault.ts tests/helpers/fake-github.ts tests/sync/engine.test.ts
git commit -m "feat: implement manual Pull, Push, and Status sync engine"
```

---

### Task 7: End-to-End 6-Scenario Integration Matrix (`tests/integration/sync-matrix.test.ts`)

**Files:**
- Create: `tests/helpers/http-github-server.ts`, `tests/integration/sync-matrix.test.ts`

**Interfaces:**
- Consumes: Real `httpRequest` (`src/http.ts`), `GitHubClient` (`src/github/api.ts`), `StateStore`, `SyncEngine`, `MemoryVault`, and `__setRequestUrlHandler` (`tests/mocks/obsidian.ts`)
- Produces: Executable verification of all 6 Phase 5.4 tests over simulated GitHub REST/Git Data HTTP endpoints.

- [ ] **Step 1: Implement `tests/helpers/http-github-server.ts` and write `tests/integration/sync-matrix.test.ts` (RED/Verify)**

Implement an in-memory HTTP router for `__setRequestUrlHandler` handling `GET /repos/:o/:r`, `GET /git/ref/heads/:b`, `GET /git/commits/:sha`, `GET /git/trees/:sha`, `GET /git/blobs/:sha`, `POST /git/blobs`, `POST /git/trees`, `POST /git/commits`, `PATCH /git/refs/heads/:b` (with `force: false` enforcement), and `PUT /contents/*`.
Assert all 6 scenarios from Phase 5.4:
1. **Teste 1 (Push Inicial — Desktop):** Markdown notes + binary PNG -> single commit on GitHub, exact PNG byte integrity.
2. **Teste 2 (Pull Limpo — Mobile):** Clean Mobile vault pulls everything and populates `sync-state.json`.
3. **Teste 3 (Trava de Segurança Pré-Push):** Desktop pushes, Mobile edits locally without pulling and tries Push -> blocked requiring Pull first.
4. **Teste 4 (Resolução de Conflito):** Same-line Markdown conflict (all 3 choices verified) + binary conflict creating `.conflict-remote.<ext>` with zero data loss.
5. **Teste 5 (Exclusão Segura):** Mobile deletes note -> Push -> Desktop Pull deletes cleanly (while preserving another note with unsynced local edits).
6. **Teste 6 (Isolamento de Credenciais):** Even with `includeConfigDir: true` and `excludePatterns: []`, neither `data.json`, `sync-state.json`, `sync-state.corrupt.json`, `.git/*`, nor the PAT ever appears in any remote blob/tree or error message (Review Focus #5).

- [ ] **Step 2: Run integration matrix and full test suite**

Run: `npx vitest run tests/integration/sync-matrix.test.ts; npm test`
Expected: All 6 scenarios and full suite PASS.

- [ ] **Step 3: Commit**

```powershell
git add tests/helpers/http-github-server.ts tests/integration/sync-matrix.test.ts
git commit -m "test: add end-to-end 6-scenario sync matrix through HTTP GitHub client"
```

---

### Task 8: Obsidian UI (`src/ui/*`, `styles.css`) & Plugin Entrypoint (`src/main.ts`)

**Files:**
- Modify: `tests/mocks/obsidian.ts`, `styles.css`
- Create: `src/ui/status-bar.ts`, `src/ui/settings-tab.ts`, `src/ui/conflict-modal.ts`, `src/ui/status-modal.ts`, `src/main.ts`
- Test: `tests/ui/conflict-modal.test.ts`, `tests/main.test.ts`

**Interfaces:**
- Consumes: `PLUGIN_ID`, `PLUGIN_NAME`, `DEFAULT_BRANCH` (`src/constants.ts`); `PluginSettings`, `DEFAULT_SETTINGS`, `SyncStatus`, `LocalStatusSummary` (`src/types.ts`); `GitHubClient` (`src/github/api.ts`); `SyncEngine` (`src/sync/engine.ts`); `diffLines` (`src/util/conflict-diff.ts`); `sanitizeErrorMessage`, `parseExcludePatternsInput`, `formatExcludePatternsInput` (`src/util/security.ts`)
- Produces:
  - `StatusBarItem` (`src/ui/status-bar.ts`)
  - `ManualGitHubSyncSettingTab` (`src/ui/settings-tab.ts`)
  - `ConflictResolutionModal` (`src/ui/conflict-modal.ts`)
  - `LocalStatusModal` (`src/ui/status-modal.ts`)
  - `default class ManualGitHubVaultSyncPlugin extends Plugin` (`src/main.ts`)

- [ ] **Step 1: Extend `tests/mocks/obsidian.ts` with DOM helpers (`createEl`/`createDiv`/`empty`/`addClass`/`toggleClass`/`setText`/`setAttribute`/`onClickEvent`), `addStatusBarItem`, `registerInterval` spy, `app.vault.on` spy, `app.workspace.onLayoutReady` spy, `Platform`, `Setting` input capture, and write failing tests in `tests/ui/conflict-modal.test.ts` and `tests/main.test.ts` (RED)**

Tests must verify:
- `ConflictResolutionModal`: resolves `"keep-local"`, `"use-remote"`, `"save-both"` on button click, and resolves `"save-both"` if closed without clicking (Esc / close).
- `ManualGitHubVaultSyncPlugin` (`src/main.ts`):
  - `onload()` registers the exact 3 Command Palette commands, 2 Ribbon Icons (`download-cloud`, `upload-cloud`), `StatusBarItem`, and `SettingsTab`.
  - `onload()` makes **zero** calls to `requestUrl`, **zero** calls to `app.vault.on`, **zero** calls to `registerInterval`, and **zero** calls to `app.workspace.onLayoutReady`.
  - Concurrency lock prevents overlapping Pull/Push runs and always releases on error; error `Notice` sanitizes PAT.

- [ ] **Step 2: Run UI & main tests to verify failure**

Run: `npx vitest run tests/ui/conflict-modal.test.ts tests/main.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `styles.css`, `src/ui/status-bar.ts`, `src/ui/settings-tab.ts`, `src/ui/conflict-modal.ts`, `src/ui/status-modal.ts`, and `src/main.ts` (GREEN)**

Key details:
- Rename CSS classes in `styles.css` to `.manual-github-vault-sync-*` and add clean styling for `StatusModal` and the test-connection diagnostic box.
- `settings-tab.ts`: masked `password` input for `Fine-grained PAT`, `GitHub Owner`, `Repository Name`, `Branch` (default `main`), toggle `Sincronizar pasta .obsidian/`, `Pastas/Padrões Excluídos`, and button `Testar Conexão & Permissões` calling `GitHubClient.testConnection`.
- `main.ts`: `ObsidianVaultAdapter` implementing `VaultPort`, `isSyncing` guard, zero `console.log(token)`.

- [ ] **Step 4: Run full test suite and typecheck**

Run: `npm test; npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add styles.css tests/mocks/obsidian.ts src/ui/ src/main.ts tests/ui/conflict-modal.test.ts tests/main.test.ts
git commit -m "feat: add Obsidian settings tab, conflict/status modals, and manual plugin entrypoint"
```

---

### Task 9: `README.md`, Full Verification Gate, Packaging & Push to GitHub

**Files:**
- Create: `README.md`

- [ ] **Step 1: Write `README.md` in Portuguese**

Cover:
- Visão geral de segurança e arquitetura (zero background sync, Fine-grained PAT com `Contents: Read and write` + `Metadata: Read-only`, apenas `api.github.com`, `data.json`/`sync-state.json` protegidos).
- Guia passo a passo para criar o Fine-grained PAT no GitHub e configurar o plugin.
- Fluxo diário (`Pull` ao iniciar sessão, `Status` offline, `Push` ao encerrar sessão).
- Instalação local de `dist/manual-github-vault-sync/` (`main.js`, `manifest.json`, `styles.css`) no **Desktop (Windows/macOS/Linux)**, **Android** e **iOS/iPadOS**.
- Comandos de desenvolvimento (`npm test`, `npm run typecheck`, `npm run build`, `npm run audit:bundle`, `npm run package:dist`).

- [ ] **Step 2: Run full verification gate**

Run:
```powershell
npm run typecheck
npm test
npm run build
npm run audit:bundle
npm run package:dist
```
Expected:
- `tsc --noEmit` exits 0
- `vitest run` passes 100% of unit, integration, and UI/main tests
- `main.js` builds cleanly and `audit:bundle` reports 0 Node built-ins and 0 unauthorized URLs
- `dist/manual-github-vault-sync/` contains exclusively `main.js`, `manifest.json`, `styles.css`

- [ ] **Step 3: Commit `README.md` and push clean history to `origin/main`**

Run:
```powershell
git add README.md
git commit -m "docs: add setup, mobile installation, and usage guide"
git status
git push -u origin main
git ls-remote --heads origin main
```
Expected: Clean working tree (no untracked build artifacts committed; `dist/`, `main.js`, `node_modules/` ignored) and `origin/main` updated at `https://github.com/LLuKe27/LLuKeServices_obsdian-Lsync.git`.
