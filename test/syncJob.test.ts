import { beforeEach, describe, expect, it, vi } from "vitest";
import { TrialStore } from "../src/store.js";
import { runSync } from "../src/syncJob.js";
import { clientWith, fakeRegistry, jsonResponse, loadFixture } from "./helpers.js";

const asFetch = (fn: unknown) => fn as typeof fetch;
let store: TrialStore;

beforeEach(() => {
  store = new TrialStore(":memory:");
});

describe("runSync", () => {
  it("first run saves every study and moves the checkpoint to the newest update date", async () => {
    const { fetchImpl } = fakeRegistry();
    const result = await runSync(clientWith(asFetch(fetchImpl)), store, { condition: "glioblastoma", since: "2026-10-01" });

    expect(result.status).toBe("succeeded");
    expect(result.counts).toMatchObject({ pagesFetched: 2, recordsSeen: 5, created: 5, updated: 0, unchanged: 0 });
    expect(result.checkpointAfter).toBe("2026-11-18");
    expect(store.countTrials()).toBe(5);
  });

  it("is idempotent: re-running with the same data creates no duplicates and changes nothing", async () => {
    const { fetchImpl } = fakeRegistry();
    const client = clientWith(asFetch(fetchImpl));
    await runSync(client, store, { condition: "glioblastoma", since: "2026-10-01" });
    const second = await runSync(client, store, { condition: "glioblastoma" });

    expect(second.counts).toMatchObject({ created: 0, updated: 0, unchanged: 5 });
    expect(store.countTrials()).toBe(5);
    // Second run asks only for studies updated on/after the saved checkpoint.
    expect(decodeURIComponent(String(fetchImpl.mock.calls.at(-2)![0]))).toContain("RANGE[2026-11-18,MAX]");
  });

  it("detects a real change, bumps the version, and keeps the old snapshot for audit", async () => {
    await runSync(clientWith(asFetch(fakeRegistry().fetchImpl)), store, { condition: "glioblastoma" });

    const changed = fakeRegistry((page1) => {
      page1.studies[0].protocolSection.statusModule.overallStatus = "ACTIVE_NOT_RECRUITING";
    });
    const result = await runSync(clientWith(asFetch(changed.fetchImpl)), store, { condition: "glioblastoma" });

    expect(result.counts).toMatchObject({ created: 0, updated: 1, unchanged: 4 });
    const trial = store.getTrial("NCT07708961")!;
    expect(trial.version).toBe(2);
    expect(trial.overallStatus).toBe("ACTIVE_NOT_RECRUITING");
    expect(trial.history.map((entry) => entry.version)).toEqual([1, 2]);
    expect(store.getTrialVersion("NCT07708961", 1)?.overallStatus).toBe("RECRUITING");
  });

  it("parks a bad record in dead letters and still saves the rest", async () => {
    const { fetchImpl } = fakeRegistry((page1) => {
      page1.studies[1].protocolSection.identificationModule.nctId = "not-an-id";
    });
    const result = await runSync(clientWith(asFetch(fetchImpl)), store, { condition: "glioblastoma" });

    expect(result.status).toBe("succeeded_with_errors");
    expect(result.counts).toMatchObject({ created: 4, deadLettered: 1 });
    const [deadLetter] = store.listDeadLetters(result.runId);
    expect(deadLetter).toMatchObject({ nct_id: "not-an-id" });
    expect(String(deadLetter!.error)).toMatch(/nctId/);
  });

  it("on failure mid-run, keeps saved pages but does NOT move the checkpoint; the next run recovers", async () => {
    const page1 = loadFixture("studies-page-1.json");
    const failingFetch = vi.fn(async (url: string) =>
      url.includes("pageToken") ? jsonResponse("upstream error", 500) : jsonResponse(page1),
    );
    const failed = await runSync(clientWith(asFetch(failingFetch)), store, { condition: "glioblastoma" });

    expect(failed.status).toBe("failed");
    expect(failed.errorMessage).toMatch(/HTTP 500/);
    expect(failed.counts.created).toBe(3); // page 1 was saved
    expect(store.getCheckpoint("condition=glioblastoma|sponsor=")).toBeNull();

    const recovered = await runSync(clientWith(asFetch(fakeRegistry().fetchImpl)), store, { condition: "glioblastoma" });
    expect(recovered.status).toBe("succeeded");
    expect(recovered.counts).toMatchObject({ created: 2, unchanged: 3 }); // no duplicates
    expect(store.getCheckpoint("condition=glioblastoma|sponsor=")).toBe("2026-11-18");
    expect(store.listRuns().map((run) => run.status)).toEqual(["succeeded", "failed"]);
  });

  it("refuses to sync the whole registry by accident", async () => {
    await expect(runSync(clientWith(asFetch(vi.fn())), store, {})).rejects.toThrow(/condition or sponsor/);
  });
});
