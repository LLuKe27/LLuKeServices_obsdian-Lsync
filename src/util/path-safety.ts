/**
 * Detect vault paths that cannot round-trip across Windows, macOS, Linux,
 * Android and iOS. Offending files are skipped (with a warning) rather than
 * failing the whole sync.
 */
export type UnsafeKind = "case-collision" | "windows-invalid" | "non-nfc";

export interface UnsafePath {
  path: string;
  kind: UnsafeKind;
  detail: string;
}

const WINDOWS_INVALID_CHARS = /[<>:"\\|?*]/;
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function windowsInvalidReason(path: string): string | null {
  if (!path || path.startsWith("/") || path.endsWith("/") || path.includes("//")) {
    return "invalid path segment";
  }
  for (const segment of path.split("/")) {
    if (segment === "" || segment === "." || segment === "..") {
      return "invalid path segment";
    }
    if (WINDOWS_INVALID_CHARS.test(segment)) {
      return `illegal character in "${segment}"`;
    }
    if (/[. ]$/.test(segment)) {
      return `"${segment}" ends with a dot or space`;
    }
    const stem = segment.replace(/\.[^.]*$/, "");
    if (RESERVED_NAME.test(stem)) {
      return `"${segment}" is a reserved Windows name`;
    }
  }
  return null;
}

export function findUnsafePaths(paths: string[]): UnsafePath[] {
  const out: UnsafePath[] = [];

  const byLower = new Map<string, string[]>();
  for (const path of paths) {
    const key = path.toLowerCase();
    const group = byLower.get(key);
    if (group) group.push(path);
    else byLower.set(key, [path]);
  }
  for (const group of byLower.values()) {
    if (group.length > 1) {
      for (const path of group) {
        const others = group.filter((p) => p !== path).join(", ");
        out.push({ path, kind: "case-collision", detail: `collides with ${others}` });
      }
    }
  }

  for (const path of paths) {
    const reason = windowsInvalidReason(path);
    if (reason) out.push({ path, kind: "windows-invalid", detail: reason });
    if (path.normalize("NFC") !== path) {
      out.push({ path, kind: "non-nfc", detail: "filename is not NFC-normalised" });
    }
  }

  return out;
}
