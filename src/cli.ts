#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.js";
import { ClinicalTrialsClient } from "./ctgovClient.js";
import { createLogger } from "./logger.js";
import { RateLimiter } from "./rateLimiter.js";
import { createApp } from "./server.js";
import { TrialStore } from "./store.js";
import { runSync, type SyncOptions } from "./syncJob.js";

const USAGE = `Usage:
  ctgov-sync sync  --condition "glioblastoma" [--sponsor "Mayo Clinic"] [--since 2026-01-01] [--max-pages 5] [--page-size 100]
  ctgov-sync serve [--port 3000]

Environment: DB_PATH (default data/trials.db), CTGOV_BASE_URL, REQUESTS_PER_MINUTE, LOG_LEVEL`;

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      condition: { type: "string" },
      sponsor: { type: "string" },
      since: { type: "string" },
      "max-pages": { type: "string" },
      "page-size": { type: "string" },
      port: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });

  const command = positionals[0];
  if (values.help || !command || !["sync", "serve"].includes(command)) {
    console.log(USAGE);
    return command ? 1 : 0;
  }

  const config = loadConfig();
  const logger = createLogger((process.env.LOG_LEVEL as "debug" | "info" | "warn" | "error") ?? "info");
  const store = new TrialStore(config.dbPath);
  const client = new ClinicalTrialsClient(config.baseUrl, config.retry, {
    rateLimiter: new RateLimiter(config.requestsPerMinute),
    logger,
  });

  if (command === "sync") {
    const options: SyncOptions = {
      condition: values.condition,
      sponsor: values.sponsor,
      since: values.since,
      maxPages: values["max-pages"] ? Number(values["max-pages"]) : undefined,
      pageSize: values["page-size"] ? Number(values["page-size"]) : undefined,
    };
    const result = await runSync(client, store, options, logger);
    store.close();
    return result.status === "failed" ? 1 : 0;
  }

  // Resolves to dist/web whether this file runs from src/ or dist/.
  const webDir = fileURLToPath(new URL("../dist/web", import.meta.url));
  const app = createApp({ store, logger, webDir, runSyncNow: (options) => runSync(client, store, options, logger) });
  const port = values.port ? Number(values.port) : config.port;
  app.listen(port, () => logger.info("API listening", { url: `http://localhost:${port}` }));
  return new Promise(() => {}); // keep running until stopped (Ctrl+C)
}

main()
  .then((exitCode) => process.exit(exitCode))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
