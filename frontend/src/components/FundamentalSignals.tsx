import { AnalystData, Fundamentals } from "../api/types";
import { formatPercent, formatPrice, gainClass } from "../lib/format";

/**
 * Compact presentational block shown inside an expanded row disclosure
 * (Portfolio / Watchlist / Market). Given an already-fetched fundamentals
 * bundle it renders dividend yield, P/E and an analyst target-vs-current-price
 * upside/downside badge. Any field may be null ("unavailable"); when every
 * value is null it renders the subtle "not available" line instead of an error.
 *
 * `price` is the current live price (Position.currentPrice or Quote.price); the
 * upside/downside badge is only computed when both it and the analyst target
 * exist.
 */
export function FundamentalSignals({
  fundamentals,
  analysts,
  price,
  loading,
}: {
  fundamentals: Fundamentals | null;
  analysts: AnalystData | null;
  price?: number;
  loading: boolean;
}) {
  if (loading) {
    return <div className="muted" style={{ fontSize: 12 }}>Loading…</div>;
  }

  const pe = fundamentals?.metrics.peRatio ?? null;
  const divYield = fundamentals?.metrics.dividendYield ?? null;
  const target = analysts?.priceTarget.target ?? null;

  const hasUpside = target !== null && price != null && price > 0;
  const upside = hasUpside ? ((target - price) / price) * 100 : null;

  if (pe === null && divYield === null && target === null) {
    return (
      <div className="muted" style={{ fontSize: 12 }}>
        Fundamentals not available for this symbol.
      </div>
    );
  }

  return (
    <div className="fund-inline">
      {divYield !== null && (
        <span className="fund-badge">
          Div yield <strong>{formatPercent(divYield, false)}</strong>
        </span>
      )}
      {pe !== null && (
        <span className="fund-badge">
          P/E <strong>{pe.toFixed(2)}</strong>
        </span>
      )}
      {target !== null && (
        <span className="fund-badge">
          Target <strong>{formatPrice(target)}</strong>
          {upside !== null && (
            <span className={gainClass(upside)}>({formatPercent(upside)})</span>
          )}
        </span>
      )}
    </div>
  );
}
