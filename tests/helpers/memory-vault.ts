import { decodeUtf8, encodeUtf8 } from "../../src/sync/hash";
import type { VaultFileMeta, VaultPort } from "../../src/types";

interface StoredFile {
  bytes: Uint8Array;
  mtime: number;
  size: number;
}

export interface MemoryVaultOptions {
  configDir?: string;
  initialFiles?: Record<string, string | Uint8Array | ArrayBuffer>;
}

function normalizeConfigDir(configDir: string): string {
  const trimmed = configDir.trim().replace(/^\/+|\/+$/g, "");
  return trimmed || ".obsidian";
}

function toUint8Array(data: string | Uint8Array | ArrayBuffer): Uint8Array {
  if (typeof data === "string") {
    return encodeUtf8(data);
  }
  if (data instanceof Uint8Array) {
    return new Uint8Array(data);
  }
  return new Uint8Array(data);
}

function compareLex(a: VaultFileMeta, b: VaultFileMeta): number {
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;
  return 0;
}

/**
 * In-memory `VaultPort` implementation for unit and integration tests.
 * Tracks monotonic file `mtime`/`size`, records implicitly created parent folders,
 * and separates `listVaultFiles` from `listConfigFiles`.
 */
export class MemoryVault implements VaultPort {
  private readonly configDir: string;
  private readonly normalizedConfigDir: string;
  private readonly files = new Map<string, StoredFile>();
  private readonly folders = new Set<string>();
  private clock = 1_700_000_000_000;

  constructor(options: MemoryVaultOptions = {}) {
    this.configDir = options.configDir ?? ".obsidian";
    this.normalizedConfigDir = normalizeConfigDir(this.configDir);

    if (options.initialFiles) {
      for (const [path, content] of Object.entries(options.initialFiles)) {
        this.setFile(path, content);
      }
    }
  }

  private nextMtime(): number {
    this.clock = Math.max(this.clock + 1, Date.now());
    return this.clock;
  }

  private isConfigPath(path: string): boolean {
    return path === this.normalizedConfigDir || path.startsWith(`${this.normalizedConfigDir}/`);
  }

  private ensureParentFolders(path: string): void {
    const segments = path.split("/");
    for (let i = 1; i < segments.length; i++) {
      const folderPath = segments.slice(0, i).join("/");
      if (folderPath) {
        this.folders.add(folderPath);
      }
    }
  }

  setFile(path: string, content: string | Uint8Array | ArrayBuffer, mtime?: number): void {
    const bytes = toUint8Array(content);
    const effectiveMtime = mtime ?? this.nextMtime();
    if (effectiveMtime > this.clock) {
      this.clock = effectiveMtime;
    }
    this.ensureParentFolders(path);
    this.files.set(path, {
      bytes,
      mtime: effectiveMtime,
      size: bytes.byteLength,
    });
  }

  hasFile(path: string): boolean {
    return this.files.has(path);
  }

  hasFolder(folderPath: string): boolean {
    return this.folders.has(folderPath);
  }

  getFolders(): string[] {
    return Array.from(this.folders).sort();
  }

  getBinary(path: string): Uint8Array | undefined {
    const entry = this.files.get(path);
    return entry ? new Uint8Array(entry.bytes) : undefined;
  }

  getText(path: string): string | undefined {
    const entry = this.files.get(path);
    return entry ? decodeUtf8(entry.bytes) : undefined;
  }

  listAllPaths(): string[] {
    return Array.from(this.files.keys()).sort();
  }

  getConfigDir(): string {
    return this.configDir;
  }

  listVaultFiles(): VaultFileMeta[] {
    const result: VaultFileMeta[] = [];
    for (const [path, entry] of this.files.entries()) {
      if (!this.isConfigPath(path)) {
        result.push({ path, mtime: entry.mtime, size: entry.size });
      }
    }
    return result.sort(compareLex);
  }

  async listConfigFiles(): Promise<VaultFileMeta[]> {
    const result: VaultFileMeta[] = [];
    for (const [path, entry] of this.files.entries()) {
      if (this.isConfigPath(path)) {
        result.push({ path, mtime: entry.mtime, size: entry.size });
      }
    }
    return result.sort(compareLex);
  }

  async readBinary(path: string): Promise<ArrayBuffer> {
    const entry = this.files.get(path);
    if (!entry) {
      throw new Error(`File not found: ${path}`);
    }
    return new Uint8Array(entry.bytes).buffer;
  }

  async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
    this.setFile(path, data);
  }

  async deleteFile(path: string): Promise<void> {
    if (!this.files.delete(path)) {
      throw new Error(`File not found: ${path}`);
    }
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async readText(path: string): Promise<string> {
    const entry = this.files.get(path);
    if (!entry) {
      throw new Error(`File not found: ${path}`);
    }
    return decodeUtf8(entry.bytes);
  }

  async writeText(path: string, content: string): Promise<void> {
    this.setFile(path, content);
  }
}
