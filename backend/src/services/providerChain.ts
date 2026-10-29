import { config } from "../lib/config";

/**
 * Generic provider-chain helper with an in-memory 429 cooldown.
 *
 * `runChain` tries a list of named providers in order and returns the first
 * non-null result. Providers currently in cooldown (because they recently
 * returned a 429) are skipped. There is NO persistence and NO quota counting —
 * cooldown is a best-effort, process-local backoff so we stop hammering a
 * provider that just rate-limited us.
 */

interface Provider<T> {
  name: string;
  run: () => Promise<T | null>;
}

// Map of provider name -> epoch ms at which its cooldown expires.
const cooldownUntil = new Map<string, number>();

/** Put a provider into cooldown for config.providerCooldownMs from now. */
export function markRateLimited(name: string): void {
  cooldownUntil.set(name, Date.now() + config.providerCooldownMs);
}

/** True if the provider is currently cooling down after a recent 429. */
export function isInCooldown(name: string): boolean {
  const until = cooldownUntil.get(name);
  if (until === undefined) return false;
  if (Date.now() >= until) {
    cooldownUntil.delete(name);
    return false;
  }
  return true;
}

/**
 * Run each provider in order (skipping any in cooldown) and return the first
 * non-null result, or null if every provider yields null.
 */
export async function runChain<T>(providers: Provider<T>[]): Promise<T | null> {
  for (const provider of providers) {
    if (isInCooldown(provider.name)) continue;
    const result = await provider.run();
    if (result !== null && result !== undefined) return result;
  }
  return null;
}
