import { requestUrl, type RequestUrlParam, type RequestUrlResponse } from "obsidian";
import { GITHUB_API_BASE } from "./constants";

/**
 * Parses and validates that an outbound URL targets only the GitHub REST API origin.
 */
export function assertAllowedUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid request URL: ${url}`);
  }

  if (parsed.origin !== GITHUB_API_BASE) {
    throw new Error(`Blocked request to disallowed origin: ${parsed.origin} (expected ${GITHUB_API_BASE})`);
  }

  if (parsed.username || parsed.password) {
    throw new Error("Blocked request URL containing embedded credentials.");
  }

  return parsed;
}

/**
 * Executes an Obsidian network request after enforcing the GitHub API origin guard.
 */
export async function httpRequest(params: RequestUrlParam): Promise<RequestUrlResponse> {
  assertAllowedUrl(params.url);
  return requestUrl(params);
}
