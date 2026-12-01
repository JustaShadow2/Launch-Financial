// Boot-time environment validation (H1).
//
// In production we must never run with a missing/insecure JWT secret or a
// missing database URL, so we fail fast and exit non-zero. In development we
// keep the convenient fallbacks (see lib/config.ts) but log a clear warning so
// the insecure default is never silently relied upon.

const INSECURE_JWT_DEFAULT = "insecure-dev-secret";

/**
 * Validate required environment variables.
 *
 * @param env  the environment to read (defaults to process.env; injectable for tests)
 * @returns    a non-empty array of error strings when validation fails in
 *             production, or an empty array when startup may proceed.
 */
export function checkEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const isProd = env.NODE_ENV === "production";
  const errors: string[] = [];

  const jwtSecret = env.JWT_SECRET;
  const databaseUrl = env.DATABASE_URL;

  if (isProd) {
    if (!jwtSecret || jwtSecret.trim() === "") {
      errors.push("JWT_SECRET is required in production but is missing.");
    } else if (jwtSecret === INSECURE_JWT_DEFAULT) {
      errors.push("JWT_SECRET is set to the insecure development default; set a strong random value.");
    }
    if (!databaseUrl || databaseUrl.trim() === "") {
      errors.push("DATABASE_URL is required in production but is missing.");
    }
  }

  return errors;
}

/**
 * Enforce env validation at startup. In production a failure prints the
 * problems and exits the process with a non-zero code. In development it only
 * logs a warning when the insecure JWT fallback would be used.
 */
export function validateEnv(env: NodeJS.ProcessEnv = process.env): void {
  const isProd = env.NODE_ENV === "production";
  const errors = checkEnv(env);

  if (errors.length > 0) {
    console.error("[config] Startup aborted — invalid production environment:");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  if (!isProd && (!env.JWT_SECRET || env.JWT_SECRET === INSECURE_JWT_DEFAULT)) {
    console.warn(
      "[config] WARNING: using the insecure development JWT secret. " +
        "Set JWT_SECRET to a strong random value before deploying to production."
    );
  }
}
