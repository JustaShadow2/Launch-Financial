import { describe, expect, it } from "vitest";
import { checkEnv } from "./validateEnv";

describe("checkEnv", () => {
  it("passes in development with no secret set", () => {
    expect(checkEnv({ NODE_ENV: "development" } as NodeJS.ProcessEnv)).toEqual([]);
  });

  it("fails in production when JWT_SECRET is missing", () => {
    const errors = checkEnv({ NODE_ENV: "production", DATABASE_URL: "postgres://x" } as NodeJS.ProcessEnv);
    expect(errors.some((e) => e.includes("JWT_SECRET is required"))).toBe(true);
  });

  it("fails in production when JWT_SECRET is the insecure default", () => {
    const errors = checkEnv({
      NODE_ENV: "production",
      JWT_SECRET: "insecure-dev-secret",
      DATABASE_URL: "postgres://x",
    } as NodeJS.ProcessEnv);
    expect(errors.some((e) => e.includes("insecure development default"))).toBe(true);
  });

  it("fails in production when DATABASE_URL is missing", () => {
    const errors = checkEnv({ NODE_ENV: "production", JWT_SECRET: "a-strong-secret" } as NodeJS.ProcessEnv);
    expect(errors.some((e) => e.includes("DATABASE_URL is required"))).toBe(true);
  });

  it("passes in production with a strong secret and database url", () => {
    expect(
      checkEnv({
        NODE_ENV: "production",
        JWT_SECRET: "a-strong-random-secret",
        DATABASE_URL: "postgres://x",
      } as NodeJS.ProcessEnv)
    ).toEqual([]);
  });
});
