import { describe, expect, it } from "vitest";
import { corsOriginAllowed } from "./cors";

describe("corsOriginAllowed", () => {
  it("allows requests with no Origin header (same-origin / non-browser)", () => {
    expect(corsOriginAllowed(undefined, [], false)).toBe(true);
    expect(corsOriginAllowed(undefined, ["https://app.example.com"], true)).toBe(true);
  });

  it("allows an origin that is in the configured allowlist", () => {
    expect(
      corsOriginAllowed("https://app.example.com", ["https://app.example.com"], true)
    ).toBe(true);
  });

  it("denies a disallowed origin without throwing (returns false, not an Error)", () => {
    const decide = () =>
      corsOriginAllowed("https://evil.example.com", ["https://app.example.com"], true);
    expect(decide).not.toThrow();
    expect(decide()).toBe(false);
  });

  it("allows any origin in production when the allowlist is empty (single-service same-origin deploy)", () => {
    expect(corsOriginAllowed("https://launch-financial.onrender.com", [], true)).toBe(true);
  });

  it("denies a disallowed origin in dev (non-prod, empty-prod fallback does not apply)", () => {
    expect(corsOriginAllowed("https://evil.example.com", ["http://localhost:5173"], false)).toBe(
      false
    );
  });
});
