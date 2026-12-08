import type { LocalFileSnapshot, SyncState, VaultFileMeta, VaultPort } from "../types";
import { findUnsafePaths, type UnsafePath } from "../util/path-safety";
import { buildEffectiveExcludePatterns, isPathExcluded } from "../util/security";
import { sha256Hex } from "./hash";

export interface ScanVaultOptions {
  includeConfigDir: boolean;
  excludePatterns: string[];
  previousState?: SyncState;
}

export interface ScanVaultResult {
  files: Map<string, LocalFileSnapshot>;
  skippedUnsafe: UnsafePath[];
}

function comparePaths(a: VaultFileMeta, b: VaultFileMeta): number {
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;
  return 0;
}

/**
 * Scans eligible vault (and optionally configDir) files, enforces exclusions before
 * cross-platform path-safety checks, and reuses SHA-256 hashes when `mtime` and `size` match.
 */
export async function scanVaultFiles(
  vault: VaultPort,
  opts: ScanVaultOptions,
): Promise<ScanVaultResult> {
  const byPath = new Map<string, VaultFileMeta>();
  for (const meta of vault.listVaultFiles()) {
    if (!byPath.has(meta.path)) {
      byPath.set(meta.path, meta);
    }
  }

  if (opts.includeConfigDir) {
    const configMetas = await vault.listConfigFiles();
    for (const meta of configMetas) {
      if (!byPath.has(meta.path)) {
        byPath.set(meta.path, meta);
      }
    }
  }

  const configDir = vault.getConfigDir();
  const effectivePatterns = buildEffectiveExcludePatterns(
    configDir,
    opts.includeConfigDir,
    opts.excludePatterns,
  );

  const eligibleMetas: VaultFileMeta[] = [];
  for (const meta of byPath.values()) {
    if (!isPathExcluded(meta.path, configDir, effectivePatterns)) {
      eligibleMetas.push(meta);
    }
  }

  const skippedUnsafe = findUnsafePaths(eligibleMetas.map((meta) => meta.path));
  const unsafePathSet = new Set(skippedUnsafe.map((entry) => entry.path));

  const safeMetas = eligibleMetas.filter((meta) => !unsafePathSet.has(meta.path)).sort(comparePaths);
  const previousFiles = opts.previousState?.files;
  const files = new Map<string, LocalFileSnapshot>();

  for (const meta of safeMetas) {
    const previous =
      previousFiles && Object.prototype.hasOwnProperty.call(previousFiles, meta.path)
        ? previousFiles[meta.path]
        : undefined;

    let sha256: string;
    if (previous && previous.mtime === meta.mtime && previous.size === meta.size) {
      sha256 = previous.sha256;
    } else {
      const bytes = await vault.readBinary(meta.path);
      sha256 = await sha256Hex(bytes);
    }

    files.set(meta.path, {
      path: meta.path,
      sha256,
      mtime: meta.mtime,
      size: meta.size,
    });
  }

  return { files, skippedUnsafe };
}
