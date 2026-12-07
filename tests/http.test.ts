import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestUrlParam, RequestUrlResponse } from "obsidian";
import { __resetObsidian, __setRequestUrlHandler } from "./mocks/obsidian";
import { assertAllowedUrl, httpRequest } from "../src/http";

describe("http origin guard", () => {
  beforeEach(() => {
    __resetObsidian();
  });

  it("allows https://api.github.com URLs and delegates to requestUrl", async () => {
    const expectedResponse: RequestUrlResponse = {
      status: 200,
      headers: { "content-type": "application/json" },
      arrayBuffer: new ArrayBuffer(0),
      text: '{"ok":true}',
      json: { ok: true },
    };

    const spy = vi.fn(async (_params: RequestUrlParam) => expectedResponse);
    __setRequestUrlHandler(spy);

    const parsed = assertAllowedUrl("https://api.github.com/repos/owner/vault/git/refs/heads/main");
    expect(parsed.origin).toBe("https://api.github.com");

    const params: RequestUrlParam = {
      url: "https://api.github.com/repos/owner/vault",
      method: "GET",
      headers: {
        Authorization: "Bearer ghp_example",
        Accept: "application/vnd.github+json",
      },
      throw: false,
    };

    const response = await httpRequest(params);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(params);
    expect(response).toBe(expectedResponse);
  });

  it("rejects non-GitHub-API origins before calling requestUrl", async () => {
    const spy = vi.fn(async () => {
      throw new Error("requestUrl must not be called for disallowed URLs");
    });
    __setRequestUrlHandler(spy);

    const disallowed = [
      "https://github.com/login/device/code",
      "https://evil.example.com/repos",
      "http://api.github.com/repos/a/b",
      "/repos/a/b",
      "",
    ];

    for (const url of disallowed) {
      expect(() => assertAllowedUrl(url)).toThrow();
      await expect(httpRequest({ url })).rejects.toThrow();
    }

    expect(spy).not.toHaveBeenCalled();
  });
});
