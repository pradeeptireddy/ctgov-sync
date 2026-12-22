# ctgov-sync

[![CI](https://github.com/pradeeptireddy/ctgov-sync/actions/workflows/ci.yml/badge.svg)](https://github.com/pradeeptireddy/ctgov-sync/actions/workflows/ci.yml)

A TypeScript/Node.js service that keeps a local database in sync with **ClinicalTrials.gov** and serves the data through a small REST API (an HTTP interface other apps can call).

Integrations in regulated industries have to be reliable, auditable, and safe to re-run. This project shows those patterns end to end against a real public API (application programming interface):

- **Incremental sync.** Each query keeps a checkpoint, so later runs fetch only studies updated since the last run.
- **Idempotent writes.** Running the same sync twice never creates duplicates. A content hash tells real changes apart from identical re-sends.
- **Resilient HTTP.** Timeouts, retries with exponential backoff and jitter, `Retry-After` support, and no retries on client errors (4xx).
- **Client-side rate limiting.** Requests stay within ClinicalTrials.gov's ~50 requests/minute guidance.
- **Runtime validation.** Each record is checked against a schema. Bad records go to a dead-letter table with the raw payload instead of crashing the run.
- **Audit trail.** Every change to a trial stores a versioned snapshot, plus a log of every sync run (counts, status, checkpoints).
- **Tested.** 34 tests cover retries, pagination, idempotency, failure recovery, the API, and the search screen. CI (continuous integration) runs them on Node 22 and 24.

## Architecture

```mermaid
flowchart LR
  CT["ClinicalTrials.gov<br/>API v2"] -->|pages of JSON| HC["HTTP client<br/>timeout, retry, backoff,<br/>rate limit"]
  HC --> CL["Registry client<br/>follows nextPageToken"]
  CL --> SJ["Sync job<br/>orchestrates a run"]
  SJ --> MP["Mapper<br/>zod schema validation"]
  MP -->|valid| TR[("trials +<br/>trial_versions")]
  MP -->|invalid| DL[("dead_letters")]
  SJ -->|run log + checkpoint,<br/>one transaction| RUNS[("sync_runs +<br/>checkpoints")]
  TR --> API["REST API<br/>Express"]
  RUNS --> API
  DL --> API
```

## How a sync works, in plain English

Think of a librarian keeping a copy of a huge public catalog up to date.

1. **Check the bookmark.** Look up the checkpoint for this query: the newest "last updated" date saved last time.
2. **Ask only for what's new.** Request studies updated on or after that date, 100 at a time. Each response includes a ticket (`nextPageToken`) for the next batch.
3. **Pace yourself.** Wait between requests so the server isn't flooded. If the server is busy (429/503), wait a bit longer each time and try again. If the request itself is wrong (404), stop.
4. **Inspect each record.** Check that it has a valid NCT ID (National Clinical Trial identifier), a title, a status, and an update date. Records that fail go to the "problem pile" (dead letters), and the rest keep moving.
5. **File it.** For each good record, compute a fingerprint (SHA-256 hash) of its contents.
   - New ID: insert it as version 1.
   - Known ID with a different fingerprint: update it, increase the version, and keep a snapshot of the new version.
   - Same fingerprint: nothing changed, so just note that it was seen.

   Each page is saved in one database transaction, so a page is saved completely or not at all.
6. **Move the bookmark only at the end.** If every page succeeds, the checkpoint advances to the newest update date seen. If anything fails, the run is marked `failed` and the bookmark stays put, so the next run covers the same window again. Re-covering is safe because step 5 is idempotent.

## Quick start

Requires Node.js 22.12 or newer.

```bash
npm install

# Sync glioblastoma studies updated since Oct 1, 2026
npm run sync -- --condition "glioblastoma" --since 2026-10-01

# Run it again: only fetches the newest day, finds nothing new
npm run sync -- --condition "glioblastoma"

# Serve the data
npm run serve
curl "http://localhost:3000/trials?status=recruiting&phase=phase2"

npm test
```

Settings come from environment variables: `DB_PATH` (default `data/trials.db`), `PORT`, `REQUESTS_PER_MINUTE`, `HTTP_MAX_ATTEMPTS`, `HTTP_TIMEOUT_MS`, `CTGOV_BASE_URL`, `LOG_LEVEL`.

## Sample run (live data, Nov 18, 2026)

Logs are structured JSON, one object per line (trimmed here):

```text
# Run 1: backfill since 2026-10-01
{"message":"page saved","runId":1,"page":1,"created":50,"updated":0,"unchanged":0,"hasMore":true}
...
{"message":"page saved","runId":1,"page":4,"created":23,"updated":0,"unchanged":0,"hasMore":false}
{"message":"sync finished","runId":1,"status":"succeeded","checkpointBefore":null,"checkpointAfter":"2026-11-18",
 "counts":{"pagesFetched":4,"recordsSeen":173,"created":173,"updated":0,"unchanged":0,"deadLettered":0},"durationMs":3677}

# Run 2: same query, picks up from the checkpoint
{"message":"sync finished","runId":2,"status":"succeeded","checkpointBefore":"2026-11-18","checkpointAfter":"2026-11-18",
 "counts":{"pagesFetched":1,"recordsSeen":11,"created":0,"updated":0,"unchanged":11,"deadLettered":0},"durationMs":140}
```

Run 2 fetched 11 records instead of 173 and wrote no duplicates.

## Search screen

A React page for searching the synced studies by condition, status, and phase, 25 per page.

```bash
npm run build && node dist/cli.js serve   # open http://localhost:3000
npm run dev:web                           # live reload while editing (also run `npm run serve`)
```

### Load test

Local run on a 2-core Linux machine, 10,000 studies synced with `--condition cancer --max-pages 100`, 10 concurrent connections for 10 seconds, two runs each (`npx autocannon -c 10 -d 10 <url>`):

| `GET /trials?limit=26&offset=0` plus | Requests per second | p99 latency |
|---|---|---|
| nothing | 468 to 491 | 33 to 35 ms |
| `condition=breast` (slowest: text match inside JSON) | 114 to 121 | 125 to 130 ms |
| `status=RECRUITING&phase=PHASE2` | 579 to 642 | 26 to 29 ms |

p99 means 99 of every 100 requests finished within that time. The load generator ran on the same machine, so these numbers do not include network delay.

## REST API

| Method and path | What it returns |
|---|---|
| `GET /health` | Service status and trial count |
| `GET /trials?status=&phase=&condition=&limit=&offset=` | Trials, newest update first |
| `GET /trials/:nctId` | One trial plus its version history |
| `GET /trials/:nctId/versions/:version` | The exact snapshot of an earlier version |
| `GET /sync-runs?limit=` | Recent runs with counts, status, and checkpoints |
| `GET /dead-letters?runId=` | Records that failed validation, with error and raw payload |
| `POST /sync` `{ "condition": "...", "since": "YYYY-MM-DD" }` | Starts a sync. Returns `409` if one is already running and `502` if the registry fails |

## Design decisions

- **The checkpoint uses `LastUpdatePostDate`, and the range includes the checkpoint day.** Dates have day-level precision, so an exclusive range could miss studies posted later on the same day. The overlap costs a few repeat records, and the idempotent upsert absorbs them. The result is at-least-once delivery without duplicates.
- **The checkpoint only moves forward, and only on success.** Run status and checkpoint are written in the same transaction. A crash never leaves a gap, only a window to redo.
- **Dead letters instead of failing the whole run.** One malformed record shouldn't block 99 good ones. The raw payload is kept for review or replay. The run is marked `succeeded_with_errors` so it can trigger an alert.
- **A content hash instead of comparing fields.** Change detection stays one line, even when fields are added later.
- **Only requested fields.** The `fields` parameter keeps responses small. To store more, add the field to `STUDY_FIELDS`, the zod schema and mapper, and the `trials` table.
- **Injected dependencies.** `fetch`, `sleep`, the clock, and randomness are passed in, so tests can simulate a 503, a `Retry-After`, or a mid-run failure instantly and deterministically, with no real network calls.
- **SQLite for portability.** `TrialStore` is the only module that knows SQL. Moving to Postgres means rewriting that one class.

## Project layout

```text
src/
  httpClient.ts   fetch with timeout, retry, backoff, Retry-After
  rateLimiter.ts  evenly spaced requests (N per minute)
  ctgovClient.ts  query building + pagination (async generator)
  mapper.ts       zod schema, raw JSON -> TrialRecord, content hash
  store.ts        SQLite schema, idempotent upsert, versions, checkpoints, runs
  syncJob.ts      orchestrates one run end to end
  server.ts       Express REST API
  cli.ts          `sync` and `serve` commands
web/              React search screen and its 3 tests
test/             31 service tests + real API fixtures
```

## Libraries used

| Library | What it does here |
|---|---|
| [Express](https://expressjs.com/) | Web framework: maps URLs like `GET /trials` to functions that return JSON (JavaScript Object Notation) |
| [zod](https://zod.dev/) | Runtime schema validation: checks that data from the API has the shape we expect, and explains what's wrong when it doesn't |
| [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) | Fast SQLite driver: a full SQL (Structured Query Language) database stored in one file, with transactions |
| [Vitest](https://vitest.dev/) | Test runner and mocking (`vi.fn` creates fake functions that record how they were called) |
| [Supertest](https://github.com/ladjs/supertest) | Sends HTTP requests to the Express app in tests without opening a real port |
| [tsx](https://tsx.is/) | Runs TypeScript directly during development, with no build step |
| Node built-ins | `fetch` (HTTP requests), `AbortSignal.timeout` (cancels slow requests), `crypto.createHash` (SHA-256 fingerprints), `util.parseArgs` (command-line flags) |

## Production next steps

- Postgres with versioned migrations, and a distributed lock instead of the in-process `syncInProgress` flag
- Scheduled runs (cron or a queue worker), plus a `replay-dead-letters` command
- Metrics and alerts (OpenTelemetry): run duration, failure rate, dead-letter count
- Authentication on the API, and field-level change diffs between versions

## Data source

Data comes from the public [ClinicalTrials.gov API v2](https://clinicaltrials.gov/data-api/api), maintained by the U.S. National Library of Medicine. This project is not affiliated with or endorsed by ClinicalTrials.gov or the NLM.

## License

MIT
