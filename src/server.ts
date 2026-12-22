import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { silentLogger, type Logger } from "./logger.js";
import type { TrialStore } from "./store.js";
import type { SyncOptions, SyncResult } from "./syncJob.js";

export type AppDependencies = {
  store: TrialStore;
  runSyncNow: (options: SyncOptions) => Promise<SyncResult>;
  logger?: Logger;
  webDir?: string; // folder holding the built search screen
};

const syncRequestSchema = z
  .object({
    condition: z.string().trim().min(1).optional(),
    sponsor: z.string().trim().min(1).optional(),
    since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD").optional(),
    maxPages: z.number().int().positive().max(100).optional(),
  })
  .refine((body) => body.condition || body.sponsor, { message: "condition or sponsor is required" });

// Query strings can arrive as arrays (?status=a&status=b); take the first.
const firstString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : Array.isArray(value) && typeof value[0] === "string" ? value[0] : undefined;

const optionalInt = (value: unknown): number | undefined => {
  const text = firstString(value);
  const number = text === undefined ? NaN : Number.parseInt(text, 10);
  return Number.isNaN(number) ? undefined : number;
};

export function createApp({ store, runSyncNow, logger = silentLogger, webDir }: AppDependencies) {
  const app = express();
  app.use(express.json());
  if (webDir) app.use(express.static(webDir)); // serves index.html, JavaScript, and CSS
  let syncInProgress = false; // stops two syncs writing at the same time

  app.get("/health", (_request, response) => {
    response.json({ status: "ok", trials: store.countTrials() });
  });

  app.get("/trials", (request, response) => {
    const trials = store.listTrials({
      status: firstString(request.query.status),
      phase: firstString(request.query.phase),
      condition: firstString(request.query.condition),
      limit: optionalInt(request.query.limit),
      offset: optionalInt(request.query.offset),
    });
    response.json({ count: trials.length, trials });
  });

  app.get("/trials/:nctId", (request, response) => {
    const trial = store.getTrial(String(request.params.nctId).toUpperCase());
    if (!trial) {
      response.status(404).json({ error: "Trial not found" });
      return;
    }
    response.json(trial);
  });

  app.get("/trials/:nctId/versions/:version", (request, response) => {
    const snapshot = store.getTrialVersion(String(request.params.nctId).toUpperCase(), Number(request.params.version));
    if (!snapshot) {
      response.status(404).json({ error: "Version not found" });
      return;
    }
    response.json(snapshot);
  });

  app.get("/sync-runs", (request, response) => {
    response.json({ runs: store.listRuns(optionalInt(request.query.limit) ?? 20) });
  });

  app.get("/dead-letters", (request, response) => {
    response.json({ deadLetters: store.listDeadLetters(optionalInt(request.query.runId)) });
  });

  app.post("/sync", async (request, response) => {
    const parsed = syncRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      response.status(400).json({ error: "Invalid request", issues: parsed.error.issues });
      return;
    }
    if (syncInProgress) {
      response.status(409).json({ error: "A sync is already running; try again when it finishes" });
      return;
    }
    syncInProgress = true;
    try {
      const result = await runSyncNow(parsed.data);
      // 502 = we're fine, but the upstream system (ClinicalTrials.gov) failed us.
      response.status(result.status === "failed" ? 502 : 200).json(result);
    } finally {
      syncInProgress = false;
    }
  });

  // Last-resort handler: log the details, return a generic message.
  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    logger.error("unhandled request error", { error: error instanceof Error ? error.message : String(error) });
    response.status(500).json({ error: "Internal server error" });
  });

  return app;
}
