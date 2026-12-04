import { afterEach, describe, expect, it, vi } from "vitest";

// config.logLevel gates emit(); force "info" so every level is written.
vi.mock("./config", () => ({ config: { logLevel: "info" } }));

import { logger } from "./logger";

// Capture a single JSON log line written to stderr (error) or stdout (info/warn).
function captureLine(stream: "stdout" | "stderr", fn: () => void): Record<string, unknown> {
  let captured = "";
  const spy = vi
    .spyOn(process[stream], "write")
    .mockImplementation((chunk: string | Uint8Array) => {
      captured += typeof chunk === "string" ? chunk : chunk.toString();
      return true;
    });
  try {
    fn();
  } finally {
    spy.mockRestore();
  }
  return JSON.parse(captured.trim());
}

afterEach(() => vi.restoreAllMocks());

describe("logger Error serialization", () => {
  it("serializes an Error field into name/message/stack (not {})", () => {
    const parsed = captureLine("stderr", () =>
      logger.error("unhandled error", { err: new Error("boom"), status: 500 })
    );
    const err = parsed.err as Record<string, unknown>;
    expect(err.message).toBe("boom");
    expect(err.name).toBe("Error");
    expect(typeof err.stack).toBe("string");
    expect((err.stack as string).length).toBeGreaterThan(0);
    // sibling fields still serialize normally
    expect(parsed.status).toBe(500);
    expect(parsed.msg).toBe("unhandled error");
  });

  it("carries own status/code off the Error object", () => {
    const e = new Error("not found") as Error & { status?: number; code?: string };
    e.status = 404;
    e.code = "P2002";
    const parsed = captureLine("stderr", () => logger.error("boom", { err: e }));
    const err = parsed.err as Record<string, unknown>;
    expect(err.status).toBe(404);
    expect(err.code).toBe("P2002");
    expect(err.message).toBe("not found");
  });

  it("leaves non-Error fields serializing normally", () => {
    const parsed = captureLine("stdout", () =>
      logger.info("request", { path: "/api/accounts", status: 200, meta: { a: 1 } })
    );
    expect(parsed.path).toBe("/api/accounts");
    expect(parsed.status).toBe(200);
    expect(parsed.meta).toEqual({ a: 1 });
  });
});
