import { config } from "./config";

/**
 * Minimal in-house JSON logger (no dependency). Emits one single-line JSON
 * object per call — { level, time, msg, ...fields } — to stdout (info/warn) and
 * stderr (error). Output is gated by config.logLevel: a message below the
 * configured threshold is dropped (error > warn > info).
 *
 * Note: seed.ts (a standalone CLI script) and lib/validateEnv.ts (runs at boot
 * before the logging config is meaningful) intentionally keep using console.*.
 */

type Level = "info" | "warn" | "error";

const RANK: Record<Level, number> = { error: 3, warn: 2, info: 1 };

function threshold(): number {
  const lvl = (config.logLevel as Level) in RANK ? (config.logLevel as Level) : "info";
  return RANK[lvl];
}

// JSON.stringify only serializes own-enumerable properties, but an Error's
// name/message/stack are non-enumerable — so a bare `JSON.stringify(error)`
// collapses to `{}`. This replacer unwraps any Error value (including nested
// ones) into a loggable object carrying its name/message/stack plus any
// status/code attached to it (read defensively; either may be undefined).
function errorReplacer(_key: string, value: unknown): unknown {
  if (value instanceof Error) {
    const e = value as Error & { status?: unknown; code?: unknown };
    return { name: e.name, message: e.message, stack: e.stack, status: e.status, code: e.code };
  }
  return value;
}

function emit(level: Level, msg: string, fields?: Record<string, unknown>): void {
  if (RANK[level] < threshold()) return;
  const line = JSON.stringify(
    { level, time: new Date().toISOString(), msg, ...fields },
    errorReplacer
  );
  if (level === "error") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
}

export const logger = {
  info: (msg: string, fields?: Record<string, unknown>) => emit("info", msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => emit("warn", msg, fields),
  error: (msg: string, fields?: Record<string, unknown>) => emit("error", msg, fields),
};
