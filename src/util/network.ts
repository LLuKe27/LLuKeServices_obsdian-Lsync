/** Errors Obsidian Android often throws after returning from the system browser. */
export function isTransientNetworkError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();

  if (
    lower.includes("unknownhost") ||
    lower.includes("unable to resolve host") ||
    lower.includes("no address associated with hostname") ||
    lower.includes("connectexception") ||
    lower.includes("connection refused") ||
    lower.includes("connection reset") ||
    lower.includes("network is unreachable") ||
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("econnreset") ||
    lower.includes("request failed")
  ) {
    return true;
  }

  return false;
}

export interface TransientRetryOptions {
  /** Delay before each retry after the first attempt (ms). */
  delaysMs?: number[];
  onRetry?: (attempt: number, err: unknown) => void;
}

const DEFAULT_DELAYS_MS = [500, 1500, 3000];

/**
 * Re-run `fn` when it fails with a transient network error (e.g. mobile resume
 * or temporary DNS/socket reset against `api.github.com`).
 */
export async function withTransientRetry<T>(
  fn: () => Promise<T>,
  opts: TransientRetryOptions = {}
): Promise<T> {
  const delays = opts.delaysMs ?? DEFAULT_DELAYS_MS;
  let lastErr: unknown;

  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientNetworkError(err) || attempt >= delays.length) {
        throw err;
      }
      opts.onRetry?.(attempt + 1, err);
      await sleep(delays[attempt]);
    }
  }

  throw lastErr;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}