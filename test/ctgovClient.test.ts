import { describe, expect, it, vi } from "vitest";
import { buildStudiesUrl } from "../src/ctgovClient.js";
import { clientWith, fakeRegistry, jsonResponse } from "./helpers.js";

const collect = async <T>(pages: AsyncGenerator<T>) => {
  const all: T[] = [];
  for await (const page of pages) all.push(page);
  return all;
};

describe("buildStudiesUrl", () => {
  it("builds the query, field list, incremental filter, and page token", () => {
    const url = new URL(
      buildStudiesUrl("https://clinicaltrials.gov/api/v2", { condition: "glioblastoma", updatedSince: "2026-10-01", pageSize: 50 }, "abc"),
    );
    expect(url.pathname).toBe("/api/v2/studies");
    expect(url.searchParams.get("query.cond")).toBe("glioblastoma");
    expect(url.searchParams.get("pageSize")).toBe("50");
    expect(url.searchParams.get("filter.advanced")).toBe("AREA[LastUpdatePostDate]RANGE[2026-10-01,MAX]");
    expect(url.searchParams.get("fields")).toContain("NCTId");
    expect(url.searchParams.get("pageToken")).toBe("abc");
  });
});

describe("ClinicalTrialsClient.listStudyPages", () => {
  it("follows nextPageToken until the last page", async () => {
    const { fetchImpl } = fakeRegistry();
    const pages = await collect(clientWith(fetchImpl as unknown as typeof fetch).listStudyPages({ condition: "glioblastoma" }));

    expect(pages.map((page) => page.studies.length)).toEqual([3, 2]);
    expect(String(fetchImpl.mock.calls[1]![0])).toContain("pageToken=PAGE_2_TOKEN");
  });

  it("stops early at maxPages", async () => {
    const { fetchImpl } = fakeRegistry();
    const pages = await collect(clientWith(fetchImpl as unknown as typeof fetch).listStudyPages({ condition: "x", maxPages: 1 }));
    expect(pages).toHaveLength(1);
  });

  it("fails loudly if the API changes shape", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ results: [] }));
    await expect(collect(clientWith(fetchImpl as unknown as typeof fetch).listStudyPages({ condition: "x" }))).rejects.toThrow(
      /missing "studies" array/,
    );
  });
});
