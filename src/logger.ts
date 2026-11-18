// Tiny structured logger: every line is one JSON object, so log tools
// (Datadog, CloudWatch, etc.) can search by field instead of parsing text.

type Level = "debug" | "info" | "warn" | "error";
type LogFields = Record<string, unknown>;
export type Logger = Record<Level, (message: string, fields?: LogFields) => void>;

const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(minimumLevel: Level = "info"): Logger {
  const write = (level: Level) => (message: string, fields: LogFields = {}) => {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[minimumLevel]) return;
    const line = JSON.stringify({ time: new Date().toISOString(), level, message, ...fields });
    (level === "error" ? process.stderr : process.stdout).write(line + "\n");
  };
  return { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
}

const doNothing = () => {};
export const silentLogger: Logger = { debug: doNothing, info: doNothing, warn: doNothing, error: doNothing };
