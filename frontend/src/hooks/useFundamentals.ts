import { useEffect, useState } from "react";
import { AnalystData, CompanyProfile, Fundamentals } from "../api/types";
import { getFundamentals } from "../lib/fundamentalsCache";

/**
 * Loads the shared fundamentals bundle (profile + fundamentals + analysts) for a
 * symbol via the module-level cache, which dedupes concurrent callers. When
 * `enabled` is false the hook stays idle and fetches nothing — pass true only
 * when the data is about to be shown (e.g. a disclosure opens). All fields may
 * be null ("unavailable"); the hook never surfaces an error.
 */
export function useFundamentals(symbol: string, enabled: boolean) {
  const [profile, setProfile] = useState<CompanyProfile | null>(null);
  const [fundamentals, setFundamentals] = useState<Fundamentals | null>(null);
  const [analysts, setAnalysts] = useState<AnalystData | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!enabled || !symbol) return;
    let active = true;
    setLoading(true);
    getFundamentals(symbol).then((bundle) => {
      if (!active) return;
      setProfile(bundle.profile);
      setFundamentals(bundle.fundamentals);
      setAnalysts(bundle.analysts);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [symbol, enabled]);

  return { profile, fundamentals, analysts, loading };
}
