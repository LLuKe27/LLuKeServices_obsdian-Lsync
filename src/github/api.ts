import type { RequestUrlResponse } from "obsidian";
import { GITHUB_API_BASE } from "../constants";
import { httpRequest } from "../http";
import { base64ToArrayBuffer } from "../sync/hash";
import type {
  ConnectionTestResult,
  GitHubConfig,
  GitHubPort,
  GitHubTreeEntry,
} from "../types";
import { type TransientRetryOptions, withTransientRetry } from "../util/network";
import { sanitizeErrorMessage } from "../util/security";

export type GitHubApiErrorCode =
  | "empty-repo"
  | "non-fast-forward"
  | "unauthorized"
  | "forbidden"
  | "not-found"
  | "api-error";

/**
 * Typed error representing a failed GitHub API response with sanitized message.
 */
export class GitHubApiError extends Error {
  readonly status: number;
  readonly code: GitHubApiErrorCode;

  constructor(message: string, status: number, code: GitHubApiErrorCode) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Encodes each `/` segment of a repository path independently so nested vault
 * paths keep `/` separators intact while escaping spaces and accents.
 */
export function encodeRepoPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseResponseJson(response: RequestUrlResponse): unknown {
  try {
    if (response.json !== undefined && response.json !== null) {
      return response.json;
    }
  } catch {
    // Obsidian's response.json getter may throw on empty or non-JSON responses.
  }

  if (typeof response.text === "string" && response.text.trim().length > 0) {
    try {
      return JSON.parse(response.text);
    } catch {
      return null;
    }
  }

  return null;
}

function extractGitHubErrorMessage(response: RequestUrlResponse, token: string): string {
  const parsed = parseResponseJson(response);
  let raw = "";

  if (isPlainRecord(parsed) && typeof parsed.message === "string" && parsed.message.trim().length > 0) {
    raw = parsed.message.trim();
  } else if (typeof response.text === "string" && response.text.trim().length > 0) {
    raw = response.text.trim();
  } else {
    raw = `HTTP ${response.status}`;
  }

  return sanitizeErrorMessage(raw, token);
}

function mapStatusToErrorCode(
  status: number,
  nonFastForwardOnConflict = false,
): GitHubApiErrorCode {
  if (nonFastForwardOnConflict && (status === 422 || status === 409)) {
    return "non-fast-forward";
  }
  switch (status) {
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    case 404:
      return "not-found";
    case 409:
      return "empty-repo";
    default:
      return "api-error";
  }
}

function buildApiError(
  response: RequestUrlResponse,
  token: string,
  nonFastForwardOnConflict = false,
): GitHubApiError {
  return new GitHubApiError(
    extractGitHubErrorMessage(response, token),
    response.status,
    mapStatusToErrorCode(response.status, nonFastForwardOnConflict),
  );
}

function sanitizeThrownError(err: unknown, token: string): Error {
  if (err instanceof GitHubApiError) {
    const sanitized = sanitizeErrorMessage(err.message, token);
    return sanitized === err.message ? err : new GitHubApiError(sanitized, err.status, err.code);
  }
  const rawMessage = err instanceof Error ? err.message : String(err);
  const sanitized = sanitizeErrorMessage(rawMessage, token);
  if (err instanceof Error && sanitized === rawMessage) {
    return err;
  }
  return new Error(sanitized);
}

function buildRepoBaseUrl(config: GitHubConfig): string {
  const owner = encodeURIComponent(config.repoOwner.trim());
  const repo = encodeURIComponent(config.repoName.trim());
  return `${GITHUB_API_BASE}/repos/${owner}/${repo}`;
}

function buildHeaders(token: string, hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (hasBody) {
    headers["Content-Type"] = "application/json";
  }
  return headers;
}

function requireJsonRecord(
  response: RequestUrlResponse,
  token: string,
  contextLabel: string,
): Record<string, unknown> {
  const parsed = parseResponseJson(response);
  if (!isPlainRecord(parsed)) {
    throw new GitHubApiError(
      sanitizeErrorMessage(`Resposta JSON inválida do GitHub em ${contextLabel}.`, token),
      response.status,
      "api-error",
    );
  }
  return parsed;
}

function failedConnectionResult(
  status: number,
  repoFullName: string,
  message: string,
  token: string,
): ConnectionTestResult {
  return {
    ok: false,
    status,
    repoFullName,
    canPush: false,
    branchExists: false,
    isEmptyRepo: false,
    headCommitSha: null,
    message: sanitizeErrorMessage(message, token),
  };
}

function formatConnectionFailureMessage(
  status: number,
  repoFullName: string,
  detail: string,
): string {
  switch (status) {
    case 401:
      return `Falha de autenticação (401): token inválido ou expirado. (${detail})`;
    case 403:
      return `Acesso negado (403): verifique se o Fine-grained PAT possui permissão para "${repoFullName}". (${detail})`;
    case 404:
      return `Repositório "${repoFullName}" não encontrado (404) ou sem permissão de visualização. (${detail})`;
    default:
      return `Erro na API do GitHub (${status}) para "${repoFullName}": ${detail}`;
  }
}

function formatConnectionSuccessMessage(
  repoFullName: string,
  branch: string,
  canPush: boolean,
  branchExists: boolean,
  isEmptyRepo: boolean,
): string {
  if (!canPush) {
    if (isEmptyRepo) {
      return `Conexão apenas de leitura para "${repoFullName}" (repositório vazio e sem permissão de escrita/push).`;
    }
    if (!branchExists) {
      return `Conexão apenas de leitura para "${repoFullName}" (branch "${branch}" ausente e sem permissão de escrita/push).`;
    }
    return `Conexão apenas de leitura para "${repoFullName}" (sem permissão de escrita/push; habilite Contents: Read and write).`;
  }

  if (isEmptyRepo) {
    return `Conexão verificada com sucesso para "${repoFullName}" (escrita ativa; repositório vazio pronto para o Push inicial).`;
  }
  if (!branchExists) {
    return `Conexão verificada com sucesso para "${repoFullName}" (escrita ativa; a branch "${branch}" ainda não existe remotamente).`;
  }
  return `Conexão verificada com sucesso para "${repoFullName}" (escrita ativa; branch "${branch}" encontrada).`;
}

/**
 * GitHub REST + Git Data API client routed strictly through `httpRequest`.
 */
export class GitHubClient implements GitHubPort {
  constructor(private readonly retryOpts: TransientRetryOptions = {}) {}

  private async requestGet(url: string, config: GitHubConfig): Promise<RequestUrlResponse> {
    return withTransientRetry(async () => {
      let response: RequestUrlResponse;
      try {
        response = await httpRequest({
          url,
          method: "GET",
          headers: buildHeaders(config.githubToken, false),
          throw: false,
        });
      } catch (err) {
        throw sanitizeThrownError(err, config.githubToken);
      }

      if (response.status >= 500) {
        const detail = extractGitHubErrorMessage(response, config.githubToken);
        // Include "request failed" so withTransientRetry treats 5xx responses as transient.
        throw new GitHubApiError(
          `GitHub API request failed (HTTP ${response.status}): ${detail}`,
          response.status,
          "api-error",
        );
      }

      return response;
    }, this.retryOpts);
  }

  private async requestWrite(
    method: "POST" | "PATCH" | "PUT",
    url: string,
    config: GitHubConfig,
    bodyPayload: unknown,
    nonFastForwardOnConflict = false,
  ): Promise<RequestUrlResponse> {
    let response: RequestUrlResponse;
    try {
      response = await httpRequest({
        url,
        method,
        headers: buildHeaders(config.githubToken, true),
        body: JSON.stringify(bodyPayload),
        throw: false,
      });
    } catch (err) {
      throw sanitizeThrownError(err, config.githubToken);
    }

    if (response.status >= 400) {
      throw buildApiError(response, config.githubToken, nonFastForwardOnConflict);
    }

    return response;
  }

  private async postGitDataForSha(
    pathSuffix: string,
    config: GitHubConfig,
    payload: unknown,
    contextLabel: string,
    invalidMessage: string,
  ): Promise<string> {
    const url = `${buildRepoBaseUrl(config)}${pathSuffix}`;
    const response = await this.requestWrite("POST", url, config, payload);
    const json = requireJsonRecord(response, config.githubToken, contextLabel);

    if (typeof json.sha !== "string" || !json.sha) {
      throw new GitHubApiError(invalidMessage, response.status, "api-error");
    }

    return json.sha;
  }

  async testConnection(config: GitHubConfig): Promise<ConnectionTestResult> {
    const rawOwner = config.repoOwner.trim();
    const rawRepo = config.repoName.trim();
    const rawBranch = config.branch.trim();
    const fallbackFullName = `${rawOwner}/${rawRepo}`;
    let resolvedFullName = fallbackFullName;
    const repoUrl = buildRepoBaseUrl(config);

    try {
      const repoResponse = await this.requestGet(repoUrl, config);
      if (repoResponse.status >= 400) {
        const detail = extractGitHubErrorMessage(repoResponse, config.githubToken);
        return failedConnectionResult(
          repoResponse.status,
          resolvedFullName,
          formatConnectionFailureMessage(repoResponse.status, resolvedFullName, detail),
          config.githubToken,
        );
      }

      const repoJson = requireJsonRecord(repoResponse, config.githubToken, "GET /repos");
      const repoFullName =
        typeof repoJson.full_name === "string" && repoJson.full_name.length > 0
          ? repoJson.full_name
          : fallbackFullName;
      resolvedFullName = repoFullName;
      const canPush = isPlainRecord(repoJson.permissions) && repoJson.permissions.push === true;

      const refUrl = `${repoUrl}/git/ref/heads/${encodeURIComponent(rawBranch)}`;
      const refResponse = await this.requestGet(refUrl, config);

      let branchExists = false;
      let isEmptyRepo = false;
      let headCommitSha: string | null = null;

      if (refResponse.status === 200) {
        const refJson = requireJsonRecord(refResponse, config.githubToken, "GET /git/ref");
        if (
          !isPlainRecord(refJson.object) ||
          typeof refJson.object.sha !== "string" ||
          !refJson.object.sha
        ) {
          return failedConnectionResult(
            200,
            repoFullName,
            `Resposta inválida do GitHub ao consultar a branch "${rawBranch}".`,
            config.githubToken,
          );
        }
        branchExists = true;
        headCommitSha = refJson.object.sha;
      } else if (refResponse.status === 409) {
        isEmptyRepo = true;
      } else if (refResponse.status !== 404) {
        const detail = extractGitHubErrorMessage(refResponse, config.githubToken);
        return failedConnectionResult(
          refResponse.status,
          repoFullName,
          `Erro ao consultar a branch "${rawBranch}" (${refResponse.status}): ${detail}`,
          config.githubToken,
        );
      }

      return {
        ok: canPush,
        status: 200,
        repoFullName,
        canPush,
        branchExists,
        isEmptyRepo,
        headCommitSha,
        message: sanitizeErrorMessage(
          formatConnectionSuccessMessage(
            repoFullName,
            rawBranch,
            canPush,
            branchExists,
            isEmptyRepo,
          ),
          config.githubToken,
        ),
      };
    } catch (err) {
      if (err instanceof GitHubApiError) {
        return failedConnectionResult(
          err.status,
          resolvedFullName,
          err.message,
          config.githubToken,
        );
      }

      const sanitized = sanitizeThrownError(err, config.githubToken).message;
      return failedConnectionResult(
        0,
        resolvedFullName,
        `Erro de rede ao conectar com "${resolvedFullName}": ${sanitized}`,
        config.githubToken,
      );
    }
  }

  async getBranchHead(config: GitHubConfig, branch: string): Promise<{ commitSha: string } | null> {
    const url = `${buildRepoBaseUrl(config)}/git/ref/heads/${encodeURIComponent(branch.trim())}`;
    const response = await this.requestGet(url, config);

    if (response.status === 409 || response.status === 404) {
      return null;
    }
    if (response.status >= 400) {
      throw buildApiError(response, config.githubToken);
    }

    const json = requireJsonRecord(response, config.githubToken, "GET /git/ref");
    if (!isPlainRecord(json.object) || typeof json.object.sha !== "string" || !json.object.sha) {
      throw new GitHubApiError(
        "Resposta inválida do GitHub ao obter HEAD da branch.",
        response.status,
        "api-error",
      );
    }
    return { commitSha: json.object.sha };
  }

  async getCommit(
    config: GitHubConfig,
    commitSha: string,
  ): Promise<{ sha: string; treeSha: string }> {
    const url = `${buildRepoBaseUrl(config)}/git/commits/${encodeURIComponent(commitSha)}`;
    const response = await this.requestGet(url, config);

    if (response.status >= 400) {
      throw buildApiError(response, config.githubToken);
    }

    const json = requireJsonRecord(response, config.githubToken, "GET /git/commits");
    if (
      typeof json.sha !== "string" ||
      !isPlainRecord(json.tree) ||
      typeof json.tree.sha !== "string"
    ) {
      throw new GitHubApiError(
        "Resposta inválida do GitHub ao obter commit.",
        response.status,
        "api-error",
      );
    }

    return { sha: json.sha, treeSha: json.tree.sha };
  }

  async getTreeRecursive(
    config: GitHubConfig,
    treeSha: string,
  ): Promise<{ files: Map<string, string>; truncated: boolean }> {
    const url = `${buildRepoBaseUrl(config)}/git/trees/${encodeURIComponent(treeSha)}?recursive=1`;
    const response = await this.requestGet(url, config);

    if (response.status >= 400) {
      throw buildApiError(response, config.githubToken);
    }

    const json = requireJsonRecord(response, config.githubToken, "GET /git/trees");
    if (!Array.isArray(json.tree)) {
      throw new GitHubApiError(
        "Resposta inválida do GitHub ao obter árvore recursiva.",
        response.status,
        "api-error",
      );
    }

    const files = new Map<string, string>();
    for (const node of json.tree) {
      if (
        isPlainRecord(node) &&
        node.type === "blob" &&
        typeof node.path === "string" &&
        typeof node.sha === "string"
      ) {
        files.set(node.path, node.sha);
      }
    }

    return {
      files,
      truncated: Boolean(json.truncated),
    };
  }

  async getBlob(config: GitHubConfig, blobSha: string): Promise<ArrayBuffer> {
    const url = `${buildRepoBaseUrl(config)}/git/blobs/${encodeURIComponent(blobSha)}`;
    const response = await this.requestGet(url, config);

    if (response.status >= 400) {
      throw buildApiError(response, config.githubToken);
    }

    const json = requireJsonRecord(response, config.githubToken, "GET /git/blobs");
    if (typeof json.content !== "string") {
      throw new GitHubApiError(
        "Resposta inválida do GitHub ao obter blob.",
        response.status,
        "api-error",
      );
    }

    if (typeof json.encoding === "string" && json.encoding !== "base64") {
      throw new GitHubApiError(
        `Codificação de blob não suportada: ${json.encoding}`,
        response.status,
        "api-error",
      );
    }

    return base64ToArrayBuffer(json.content);
  }

  async createBlob(config: GitHubConfig, contentBase64: string): Promise<string> {
    return this.postGitDataForSha(
      "/git/blobs",
      config,
      { content: contentBase64, encoding: "base64" },
      "POST /git/blobs",
      "Resposta inválida do GitHub ao criar blob.",
    );
  }

  async createTree(
    config: GitHubConfig,
    entries: GitHubTreeEntry[],
    baseTreeSha?: string,
  ): Promise<string> {
    const tree = entries.map((entry) => ({
      path: entry.path,
      mode: entry.mode ?? "100644",
      type: entry.type ?? "blob",
      sha: entry.sha,
    }));

    const payload: { tree: typeof tree; base_tree?: string } = { tree };
    if (baseTreeSha !== undefined) {
      payload.base_tree = baseTreeSha;
    }

    return this.postGitDataForSha(
      "/git/trees",
      config,
      payload,
      "POST /git/trees",
      "Resposta inválida do GitHub ao criar árvore.",
    );
  }

  async createCommit(
    config: GitHubConfig,
    message: string,
    treeSha: string,
    parents: string[],
  ): Promise<string> {
    return this.postGitDataForSha(
      "/git/commits",
      config,
      { message, tree: treeSha, parents },
      "POST /git/commits",
      "Resposta inválida do GitHub ao criar commit.",
    );
  }

  async updateBranchRef(config: GitHubConfig, branch: string, commitSha: string): Promise<void> {
    const url = `${buildRepoBaseUrl(config)}/git/refs/heads/${encodeURIComponent(branch.trim())}`;
    await this.requestWrite(
      "PATCH",
      url,
      config,
      { sha: commitSha, force: false },
      true,
    );
  }

  async createInitialFileViaContentsApi(
    config: GitHubConfig,
    path: string,
    contentBase64: string,
    message: string,
  ): Promise<{ commitSha: string; blobSha: string }> {
    const url = `${buildRepoBaseUrl(config)}/contents/${encodeRepoPath(path)}`;
    const response = await this.requestWrite("PUT", url, config, {
      message,
      content: contentBase64,
      branch: config.branch.trim(),
    });

    const json = requireJsonRecord(response, config.githubToken, "PUT /contents");
    if (
      !isPlainRecord(json.commit) ||
      typeof json.commit.sha !== "string" ||
      !isPlainRecord(json.content) ||
      typeof json.content.sha !== "string"
    ) {
      throw new GitHubApiError(
        "Resposta inválida do GitHub ao criar arquivo inicial.",
        response.status,
        "api-error",
      );
    }

    return {
      commitSha: json.commit.sha,
      blobSha: json.content.sha,
    };
  }
}
