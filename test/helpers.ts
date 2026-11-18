import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { ClinicalTrialsClient } from "../src/ctgovClient.js";
import type { RetryOptions } from "../src/httpClient.js";

// Real responses captured from ClinicalTrials.gov (glioblastoma, Nov 2026).
export const loadFixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as {
    studies: any[];
    nextPageToken?: string;
  };

export const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export const fastRetry: RetryOptions = { maxAttempts: 3, baseDelayMs: 100, maxDelayMs: 1_000, timeoutMs: 1_000 };

// A fake ClinicalTrials.gov: page 1 points to page 2 via nextPageToken.
// Pass edits to change what the "API" returns for a test.
export function fakeRegistry(edit: (page1: any, page2: any) => void = () => {}) {
  const page1 = loadFixture("studies-page-1.json");
  const page2 = loadFixture("studies-page-2.json");
  edit(page1, page2);
  const fetchImpl = vi.fn(async (url: string | URL | Request) =>
    jsonResponse(String(url).includes("pageToken=PAGE_2_TOKEN") ? page2 : page1),
  );
  return { fetchImpl, page1, page2 };
}

export function clientWith(fetchImpl: typeof fetch) {
  return new ClinicalTrialsClient("https://example.test/api/v2/", fastRetry, {
    fetchImpl,
    sleep: async () => {},
  });
}
