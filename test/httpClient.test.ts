import { describe, expect, it, vi } from "vitest";
import { backoffDelayMs, fetchJsonWithRetry, HttpError, parseRetryAfterMs } from "../src/httpClient.js";
import { fastRetry, jsonResponse } from "./helpers.js";

const setup = (...responses: Array<Response | Error>) => {
  const fetchImpl = vi.fn(async () => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next!;
  });
  const sleep = vi.fn(async (_milliseconds: number) => {});
  return { fetchImpl, sleep, deps: { fetchImpl: fetchImpl as unknown as typeof fetch, sleep, random: () => 0.5 } };
};

describe("fetchJsonWithRetry", () => {
  it("returns parsed JSON on success", async () => {
    const { deps } = setup(jsonResponse({ hello: "world" }));
    await expect(fetchJsonWithRetry("https://x.test", fastRetry, deps)).resolves.toEqual({ hello: "world" });
  });

  it("retries a 503 and then succeeds", async () => {
    const { deps, fetchImpl, sleep } = setup(jsonResponse("down", 503), jsonResponse({ ok: true }));
    await expect(fetchJsonWithRetry("https://x.test", fastRetry, deps)).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("waits as long as Retry-After asks on a 429", async () => {
    const { deps, sleep } = setup(jsonResponse("slow down", 429, { "retry-after": "2" }), jsonResponse({ ok: true }));
    await fetchJsonWithRetry("https://x.test", fastRetry, deps);
    expect(sleep).toHaveBeenCalledWith(2_000);
  });

  it("does not retry a 404, because retrying won't fix a bad request", async () => {
    const { deps, fetchImpl } = setup(jsonResponse("not found", 404));
    const error = (await fetchJsonWithRetry("https://x.test", fastRetry, deps).catch((caught) => caught)) as HttpError;
    expect(error).toBeInstanceOf(HttpError);
    expect(error.status).toBe(404);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("gives up after maxAttempts on a persistent 500", async () => {
    const { deps, fetchImpl } = setup(jsonResponse("err", 500), jsonResponse("err", 500), jsonResponse("err", 500));
    await expect(fetchJsonWithRetry("https://x.test", fastRetry, deps)).rejects.toMatchObject({ status: 500, attempts: 3 });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("retries network errors (dropped connection, timeout)", async () => {
    const { deps, fetchImpl } = setup(new TypeError("fetch failed"), jsonResponse({ ok: true }));
    await expect(fetchJsonWithRetry("https://x.test", fastRetry, deps)).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("backoffDelayMs", () => {
  it("doubles the ceiling each attempt and never exceeds maxDelayMs", () => {
    const alwaysMax = () => 1;
    expect(backoffDelayMs(1, fastRetry, alwaysMax)).toBe(100);
    expect(backoffDelayMs(2, fastRetry, alwaysMax)).toBe(200);
    expect(backoffDelayMs(3, fastRetry, alwaysMax)).toBe(400);
    expect(backoffDelayMs(10, fastRetry, alwaysMax)).toBe(1_000);
  });
});

describe("parseRetryAfterMs", () => {
  it("reads seconds, HTTP dates, and ignores junk", () => {
    expect(parseRetryAfterMs("3")).toBe(3_000);
    const now = Date.parse("2026-11-18T19:00:00Z");
    expect(parseRetryAfterMs("Wed, 18 Nov 2026 19:00:05 GMT", now)).toBe(5_000);
    expect(parseRetryAfterMs("soon")).toBeUndefined();
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });
});
