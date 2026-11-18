import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { contentHash, type TrialRecord } from "./mapper.js";

export type UpsertOutcome = "created" | "updated" | "unchanged";
export type RunStatus = "running" | "succeeded" | "succeeded_with_errors" | "failed";

export type RunCounts = {
  pagesFetched: number;
  recordsSeen: number;
  created: number;
  updated: number;
  unchanged: number;
  deadLettered: number;
};

export type StoredTrial = TrialRecord & {
  version: number;
  firstSeenAt: string;
  lastChangedAt: string;
  lastSyncedAt: string;
};

export type TrialFilter = { status?: string; phase?: string; condition?: string; limit?: number; offset?: number };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sync_runs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  sync_key          TEXT NOT NULL,
  status            TEXT NOT NULL,
  started_at        TEXT NOT NULL,
  finished_at       TEXT,
  checkpoint_before TEXT,
  checkpoint_after  TEXT,
  pages_fetched     INTEGER NOT NULL DEFAULT 0,
  records_seen      INTEGER NOT NULL DEFAULT 0,
  created           INTEGER NOT NULL DEFAULT 0,
  updated           INTEGER NOT NULL DEFAULT 0,
  unchanged         INTEGER NOT NULL DEFAULT 0,
  dead_lettered     INTEGER NOT NULL DEFAULT 0,
  error_message     TEXT
);

CREATE TABLE IF NOT EXISTS trials (
  nct_id                TEXT PRIMARY KEY,
  brief_title           TEXT NOT NULL,
  overall_status        TEXT NOT NULL,
  study_type            TEXT,
  phases                TEXT NOT NULL,  -- JSON array
  conditions            TEXT NOT NULL,  -- JSON array
  lead_sponsor          TEXT,
  enrollment_count      INTEGER,
  start_date            TEXT,
  last_update_post_date TEXT NOT NULL,
  source_url            TEXT NOT NULL,
  content_hash          TEXT NOT NULL,
  version               INTEGER NOT NULL,
  first_seen_at         TEXT NOT NULL,
  last_changed_at       TEXT NOT NULL,
  last_synced_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trials_status ON trials (overall_status);

-- Audit trail: a full snapshot every time a trial's content changes.
CREATE TABLE IF NOT EXISTS trial_versions (
  nct_id       TEXT NOT NULL REFERENCES trials (nct_id),
  version      INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  snapshot     TEXT NOT NULL,
  run_id       INTEGER NOT NULL REFERENCES sync_runs (id),
  recorded_at  TEXT NOT NULL,
  PRIMARY KEY (nct_id, version)
);

-- Where a sync left off, per query, so the next run only asks for what's new.
CREATE TABLE IF NOT EXISTS checkpoints (
  sync_key              TEXT PRIMARY KEY,
  last_update_post_date TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);

-- Records that failed validation: kept with the raw payload for review/replay.
CREATE TABLE IF NOT EXISTS dead_letters (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id     INTEGER NOT NULL REFERENCES sync_runs (id),
  nct_id     TEXT,
  error      TEXT NOT NULL,
  payload    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

type TrialRow = {
  nct_id: string;
  brief_title: string;
  overall_status: string;
  study_type: string | null;
  phases: string;
  conditions: string;
  lead_sponsor: string | null;
  enrollment_count: number | null;
  start_date: string | null;
  last_update_post_date: string;
  source_url: string;
  content_hash: string;
  version: number;
  first_seen_at: string;
  last_changed_at: string;
  last_synced_at: string;
};

export class TrialStore {
  private readonly db: Database.Database;

  constructor(
    dbPath = ":memory:",
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL"); // readers don't block the writer
    this.db.pragma("foreign_keys = ON");
    this.db.exec(SCHEMA);
  }

  startRun(syncKey: string, checkpointBefore: string | null): number {
    const result = this.db
      .prepare(`INSERT INTO sync_runs (sync_key, status, started_at, checkpoint_before) VALUES (?, 'running', ?, ?)`)
      .run(syncKey, this.now(), checkpointBefore);
    return Number(result.lastInsertRowid);
  }

  // One transaction per page: either the whole page is saved or none of it.
  upsertTrials(records: TrialRecord[], runId: number): Record<UpsertOutcome, number> {
    const outcomes: Record<UpsertOutcome, number> = { created: 0, updated: 0, unchanged: 0 };
    const findExisting = this.db.prepare<[string], { content_hash: string; version: number }>(
      `SELECT content_hash, version FROM trials WHERE nct_id = ?`,
    );
    const insertTrial = this.db.prepare(`
      INSERT INTO trials (nct_id, brief_title, overall_status, study_type, phases, conditions, lead_sponsor,
        enrollment_count, start_date, last_update_post_date, source_url, content_hash, version,
        first_seen_at, last_changed_at, last_synced_at)
      VALUES (@nctId, @briefTitle, @overallStatus, @studyType, @phases, @conditions, @leadSponsor,
        @enrollmentCount, @startDate, @lastUpdatePostDate, @sourceUrl, @hash, 1, @now, @now, @now)`);
    const updateTrial = this.db.prepare(`
      UPDATE trials SET brief_title = @briefTitle, overall_status = @overallStatus, study_type = @studyType,
        phases = @phases, conditions = @conditions, lead_sponsor = @leadSponsor,
        enrollment_count = @enrollmentCount, start_date = @startDate,
        last_update_post_date = @lastUpdatePostDate, source_url = @sourceUrl, content_hash = @hash,
        version = version + 1, last_changed_at = @now, last_synced_at = @now
      WHERE nct_id = @nctId`);
    const markSeen = this.db.prepare(`UPDATE trials SET last_synced_at = ? WHERE nct_id = ?`);
    const insertVersion = this.db.prepare(`
      INSERT INTO trial_versions (nct_id, version, content_hash, snapshot, run_id, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?)`);

    const saveAll = this.db.transaction((batch: TrialRecord[]) => {
      const now = this.now();
      for (const record of batch) {
        const hash = contentHash(record);
        const existing = findExisting.get(record.nctId);
        const row = {
          ...record,
          phases: JSON.stringify(record.phases),
          conditions: JSON.stringify(record.conditions),
          hash,
          now,
        };

        if (!existing) {
          insertTrial.run(row);
          insertVersion.run(record.nctId, 1, hash, JSON.stringify(record), runId, now);
          outcomes.created++;
        } else if (existing.content_hash !== hash) {
          updateTrial.run(row);
          insertVersion.run(record.nctId, existing.version + 1, hash, JSON.stringify(record), runId, now);
          outcomes.updated++;
        } else {
          markSeen.run(now, record.nctId);
          outcomes.unchanged++;
        }
      }
    });
    saveAll(records);
    return outcomes;
  }

  addDeadLetter(runId: number, nctId: string | null, error: string, payload: unknown): void {
    this.db
      .prepare(`INSERT INTO dead_letters (run_id, nct_id, error, payload, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(runId, nctId, error, JSON.stringify(payload), this.now());
  }

  getCheckpoint(syncKey: string): string | null {
    const row = this.db
      .prepare<[string], { last_update_post_date: string }>(
        `SELECT last_update_post_date FROM checkpoints WHERE sync_key = ?`,
      )
      .get(syncKey);
    return row?.last_update_post_date ?? null;
  }

  // Closing the run and moving the checkpoint happen together, or not at all.
  completeRun(
    runId: number,
    syncKey: string,
    status: RunStatus,
    counts: RunCounts,
    checkpointAfter: string | null,
    errorMessage: string | null = null,
  ): void {
    const finish = this.db.transaction(() => {
      const now = this.now();
      this.db
        .prepare(`
          UPDATE sync_runs SET status = ?, finished_at = ?, checkpoint_after = ?, pages_fetched = ?,
            records_seen = ?, created = ?, updated = ?, unchanged = ?, dead_lettered = ?, error_message = ?
          WHERE id = ?`)
        .run(
          status,
          now,
          checkpointAfter,
          counts.pagesFetched,
          counts.recordsSeen,
          counts.created,
          counts.updated,
          counts.unchanged,
          counts.deadLettered,
          errorMessage,
          runId,
        );
      if (status !== "failed" && checkpointAfter) {
        this.db
          .prepare(`
            INSERT INTO checkpoints (sync_key, last_update_post_date, updated_at) VALUES (?, ?, ?)
            ON CONFLICT (sync_key) DO UPDATE SET
              last_update_post_date = excluded.last_update_post_date, updated_at = excluded.updated_at`)
          .run(syncKey, checkpointAfter, now);
      }
    });
    finish();
  }

  listTrials(filter: TrialFilter = {}): StoredTrial[] {
    const conditions: string[] = [];
    const params: Record<string, unknown> = {
      limit: Math.min(Math.max(filter.limit ?? 50, 1), 500),
      offset: Math.max(filter.offset ?? 0, 0),
    };
    if (filter.status) {
      conditions.push("overall_status = @status");
      params.status = filter.status.toUpperCase();
    }
    if (filter.phase) {
      // json_each lets SQL look inside the JSON array column.
      conditions.push("EXISTS (SELECT 1 FROM json_each(trials.phases) WHERE value = @phase)");
      params.phase = filter.phase.toUpperCase();
    }
    if (filter.condition) {
      conditions.push("EXISTS (SELECT 1 FROM json_each(trials.conditions) WHERE lower(value) LIKE @condition)");
      params.condition = `%${filter.condition.toLowerCase()}%`;
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM trials ${where} ORDER BY last_update_post_date DESC, nct_id LIMIT @limit OFFSET @offset`)
      .all(params) as TrialRow[];
    return rows.map(toStoredTrial);
  }

  getTrial(nctId: string): (StoredTrial & { history: { version: number; recordedAt: string; runId: number }[] }) | null {
    const row = this.db.prepare(`SELECT * FROM trials WHERE nct_id = ?`).get(nctId) as TrialRow | undefined;
    if (!row) return null;
    const history = this.db
      .prepare(
        `SELECT version, recorded_at AS recordedAt, run_id AS runId FROM trial_versions WHERE nct_id = ? ORDER BY version`,
      )
      .all(nctId) as { version: number; recordedAt: string; runId: number }[];
    return { ...toStoredTrial(row), history };
  }

  getTrialVersion(nctId: string, version: number): TrialRecord | null {
    const row = this.db
      .prepare(`SELECT snapshot FROM trial_versions WHERE nct_id = ? AND version = ?`)
      .get(nctId, version) as { snapshot: string } | undefined;
    return row ? (JSON.parse(row.snapshot) as TrialRecord) : null;
  }

  listRuns(limit = 20): Record<string, unknown>[] {
    return this.db.prepare(`SELECT * FROM sync_runs ORDER BY id DESC LIMIT ?`).all(limit) as Record<string, unknown>[];
  }

  listDeadLetters(runId?: number): Record<string, unknown>[] {
    const sql = runId
      ? `SELECT * FROM dead_letters WHERE run_id = ? ORDER BY id`
      : `SELECT * FROM dead_letters ORDER BY id DESC LIMIT 100`;
    const rows = (runId ? this.db.prepare(sql).all(runId) : this.db.prepare(sql).all()) as Record<string, unknown>[];
    return rows;
  }

  countTrials(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS total FROM trials`).get() as { total: number }).total;
  }

  close(): void {
    this.db.close();
  }
}

function toStoredTrial(row: TrialRow): StoredTrial {
  return {
    nctId: row.nct_id,
    briefTitle: row.brief_title,
    overallStatus: row.overall_status,
    studyType: row.study_type,
    phases: JSON.parse(row.phases) as string[],
    conditions: JSON.parse(row.conditions) as string[],
    leadSponsor: row.lead_sponsor,
    enrollmentCount: row.enrollment_count,
    startDate: row.start_date,
    lastUpdatePostDate: row.last_update_post_date,
    sourceUrl: row.source_url,
    version: row.version,
    firstSeenAt: row.first_seen_at,
    lastChangedAt: row.last_changed_at,
    lastSyncedAt: row.last_synced_at,
  };
}
