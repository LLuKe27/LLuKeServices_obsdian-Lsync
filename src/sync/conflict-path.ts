function splitPathParts(originalPath: string): { dirPrefix: string; base: string; ext: string } {
  const lastSlash = originalPath.lastIndexOf("/");
  const dirPrefix = lastSlash >= 0 ? originalPath.slice(0, lastSlash + 1) : "";
  const fileName = lastSlash >= 0 ? originalPath.slice(lastSlash + 1) : originalPath;

  const lastDot = fileName.lastIndexOf(".");
  if (lastDot > 0) {
    return {
      dirPrefix,
      base: fileName.slice(0, lastDot),
      ext: fileName.slice(lastDot),
    };
  }

  return {
    dirPrefix,
    base: fileName,
    ext: "",
  };
}

/**
 * Generates a non-colliding `.conflict-remote` copy path alongside `originalPath`,
 * appending `-2`, `-3`, ... when earlier candidates already exist.
 */
export async function buildConflictRemotePath(
  originalPath: string,
  exists: (path: string) => Promise<boolean> | boolean,
): Promise<string> {
  const { dirPrefix, base, ext } = splitPathParts(originalPath);
  const initialCandidate = `${dirPrefix}${base}.conflict-remote${ext}`;
  if (!(await exists(initialCandidate))) {
    return initialCandidate;
  }

  let suffix = 2;
  while (true) {
    const candidate = `${dirPrefix}${base}.conflict-remote-${suffix}${ext}`;
    if (!(await exists(candidate))) {
      return candidate;
    }
    suffix++;
  }
}
