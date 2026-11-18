import type { ClinicalTrialsClient } from "./ctgovClient.js";
import { silentLogger, type Logger } from "./logger.js";
import { mapStudy } from "./mapper.js";
import type { RunCounts, RunStatus, TrialStore } from "./store.js";

export type SyncOptions = {
  condition?: string;
  sponsor?: string;
  since?: string; // overrides the saved checkpoint, e.g. for a backfill
  pageSize?: number;
  maxPages?: number;
};

export type SyncResult = {
  runId: number;
  syncKey: string;
  status: RunStatus;
  checkpointBefore: string | null;
  checkpointAfter: string | null;
  counts: RunCounts;
  durationMs: number;
  errorMessage?: string;
};

// The same query always gets the same key, so each query has its own checkpoint.
export function buildSyncKey(options: SyncOptions): string {
  const condition = options.condition?.trim().toLowerCase() ?? "";
  const sponsor = options.sponsor?.trim().toLowerCase() ?? "";
  return `condition=${condition}|sponsor=${sponsor}`;
}

const laterDate = (first: string | null, second: string) => (first && first > second ? first : second);

export async function runSync(
  client: ClinicalTrialsClient,
  store: TrialStore,
  options: SyncOptions,
  logger: Logger = silentLogger,
): Promise<SyncResult> {
  if (!options.condition && !options.sponsor) {
    throw new Error("Provide a condition or sponsor; syncing the whole registry is out of scope.");
  }

  const startedAt = Date.now();
  const syncKey = buildSyncKey(options);
  const checkpointBefore = store.getCheckpoint(syncKey);
  // Re-ask for the checkpoint day itself (inclusive range). Overlap is safe
  // because saving is idempotent: repeats come back as "unchanged".
  const updatedSince = options.since ?? checkpointBefore ?? undefined;
  const runId = store.startRun(syncKey, checkpointBefore);
  const counts: RunCounts = { pagesFetched: 0, recordsSeen: 0, created: 0, updated: 0, unchanged: 0, deadLettered: 0 };
  let newestUpdateDate = checkpointBefore;

  logger.info("sync started", { runId, syncKey, updatedSince: updatedSince ?? "beginning" });

  try {
    const pages = client.listStudyPages({
      condition: options.condition,
      sponsor: options.sponsor,
      updatedSince,
      pageSize: options.pageSize,
      maxPages: options.maxPages,
    });

    for await (const page of pages) {
      counts.pagesFetched++;
      const validRecords = [];

      for (const rawStudy of page.studies) {
        counts.recordsSeen++;
        const result = mapStudy(rawStudy);
        if (result.ok) {
          validRecords.push(result.record);
          newestUpdateDate = laterDate(newestUpdateDate, result.record.lastUpdatePostDate);
        } else {
          // One bad record shouldn't stop the other 99: park it and move on.
          store.addDeadLetter(runId, result.nctId, result.error, rawStudy);
          counts.deadLettered++;
          logger.warn("record failed validation", { runId, nctId: result.nctId, error: result.error });
        }
      }

      const outcomes = store.upsertTrials(validRecords, runId);
      counts.created += outcomes.created;
      counts.updated += outcomes.updated;
      counts.unchanged += outcomes.unchanged;
      logger.info("page saved", { runId, page: page.pageNumber, ...outcomes, hasMore: Boolean(page.nextPageToken) });
    }

    const status: RunStatus = counts.deadLettered > 0 ? "succeeded_with_errors" : "succeeded";
    store.completeRun(runId, syncKey, status, counts, newestUpdateDate);
    const result = { runId, syncKey, status, checkpointBefore, checkpointAfter: newestUpdateDate, counts, durationMs: Date.now() - startedAt };
    logger.info("sync finished", result);
    return result;
  } catch (error) {
    // Pages already saved stay saved, but the checkpoint does NOT move,
    // so the next run re-covers this window and fills any gap.
    const errorMessage = error instanceof Error ? error.message : String(error);
    store.completeRun(runId, syncKey, "failed", counts, checkpointBefore, errorMessage);
    const result = { runId, syncKey, status: "failed" as const, checkpointBefore, checkpointAfter: checkpointBefore, counts, durationMs: Date.now() - startedAt, errorMessage };
    logger.error("sync failed", result);
    return result;
  }
}
