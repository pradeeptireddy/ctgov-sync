import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server.js";
import { TrialStore } from "../src/store.js";
import { runSync, type SyncResult } from "../src/syncJob.js";
import { clientWith, fakeRegistry } from "./helpers.js";

let store: TrialStore;

beforeEach(async () => {
  store = new TrialStore(":memory:");
  await runSync(clientWith(fakeRegistry().fetchImpl as unknown as typeof fetch), store, { condition: "glioblastoma" });
});

const appWith = (runSyncNow = vi.fn()) => createApp({ store, runSyncNow });

describe("REST API", () => {
  it("GET /trials filters by status and phase", async () => {
    const response = await request(appWith()).get("/trials?status=recruiting&phase=phase2");
    expect(response.status).toBe(200);
    // Fixtures: 2 recruiting (one phase 2, one with no phase), 3 phase 2 (one recruiting).
    expect(response.body.trials.map((trial: { nctId: string }) => trial.nctId)).toEqual(["NCT07708961"]);
  });

  it("GET /trials/:nctId returns the trial with its version history, or 404", async () => {
    const found = await request(appWith()).get("/trials/nct07708961");
    expect(found.body).toMatchObject({ nctId: "NCT07708961", version: 1, history: [{ version: 1 }] });
    expect((await request(appWith()).get("/trials/NCT00000000")).status).toBe(404);
  });

  it("POST /sync validates the body", async () => {
    const response = await request(appWith()).post("/sync").send({ since: "yesterday" });
    expect(response.status).toBe(400);
  });

  it("POST /sync returns 409 if a sync is already running", async () => {
    let finishFirstSync!: (result: SyncResult) => void;
    const slowSync = vi.fn(() => new Promise<SyncResult>((resolve) => (finishFirstSync = resolve)));
    const app = appWith(slowSync);

    const first = request(app).post("/sync").send({ condition: "glioblastoma" }).then((response) => response);
    await vi.waitFor(() => expect(slowSync).toHaveBeenCalled());
    const second = await request(app).post("/sync").send({ condition: "glioblastoma" });

    expect(second.status).toBe(409);
    finishFirstSync({ status: "succeeded" } as SyncResult);
    expect((await first).status).toBe(200);
  });

  it("POST /sync returns 502 when the upstream registry fails", async () => {
    const response = await request(appWith(vi.fn(async () => ({ status: "failed" }) as SyncResult)))
      .post("/sync")
      .send({ condition: "glioblastoma" });
    expect(response.status).toBe(502);
  });
});
