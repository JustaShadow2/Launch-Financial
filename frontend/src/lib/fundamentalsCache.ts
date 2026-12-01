import { api } from "../api/client";
import { AnalystData, CompanyProfile, Fundamentals } from "../api/types";

/**
 * The bundle of Eulerpool capabilities the fundamentals surfaces consume. Any
 * field may be null when the provider is unconfigured or has no data for the
 * symbol — callers must treat null as "unavailable", never as an error.
 */
export interface FundamentalsBundle {
  profile: CompanyProfile | null;
  fundamentals: Fundamentals | null;
  analysts: AnalystData | null;
}

const EMPTY: FundamentalsBundle = { profile: null, fundamentals: null, analysts: null };

// Module-scoped cache keyed by normalized uppercase symbol. Stores the in-flight
// Promise so concurrent callers dedupe to a single provider burst (the sole
// mechanism preventing an N+1 fetch when many rows request the same symbol).
const cache = new Map<string, Promise<FundamentalsBundle>>();

/**
 * Fetch (or return the cached/in-flight) fundamentals bundle for a symbol.
 * Fetches profile, fundamentals and analysts in parallel. On any rejection it
 * resolves to the all-null bundle, matching AssetPage's silent-catch convention
 * so fundamentals failures never surface an error. Dividends are intentionally
 * not fetched here (the AssetPage Dividends tab keeps its own lazy load).
 */
export function getFundamentals(symbol: string): Promise<FundamentalsBundle> {
  const key = symbol.trim().toUpperCase();
  const existing = cache.get(key);
  if (existing) return existing;

  const promise = Promise.all([
    api.get<{ profile: CompanyProfile | null }>(`/market/profile/${key}`),
    api.get<{ fundamentals: Fundamentals | null }>(`/market/fundamentals/${key}`),
    api.get<{ analysts: AnalystData | null }>(`/market/analysts/${key}`),
  ])
    .then(([p, f, a]) => ({
      profile: p.profile,
      fundamentals: f.fundamentals,
      analysts: a.analysts,
    }))
    .catch(() => EMPTY);

  cache.set(key, promise);
  return promise;
}
