import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { Quote } from "../api/types";
import { FundamentalSignals } from "../components/FundamentalSignals";
import { LoadError } from "../components/LoadError";
import { useFundamentals } from "../hooks/useFundamentals";
import { formatPercent, formatPrice, gainClass } from "../lib/format";

// A watchlist row with an on-demand fundamentals disclosure. Fundamentals are
// fetched (via the cached hook) only once the row is expanded.
function WatchRow({
  q,
  onOpen,
  onRemove,
}: {
  q: Quote;
  onOpen: () => void;
  onRemove: (e: React.MouseEvent) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { fundamentals, analysts, loading } = useFundamentals(q.symbol, expanded);
  return (
    <>
      <tr
        className="clickable"
        role="button"
        tabIndex={0}
        aria-label={`Open ${q.symbol}`}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            if (e.key === " ") e.preventDefault();
            onOpen();
          }
        }}
      >
        <td style={{ paddingRight: 0 }}>
          <button
            className="star-btn on"
            aria-label="Remove from watchlist"
            title="Remove from watchlist"
            onClick={onRemove}
          >
            ★
          </button>
        </td>
        <td style={{ paddingRight: 0 }}>
          <button
            className="fund-toggle"
            aria-expanded={expanded}
            aria-label={expanded ? `Hide ${q.symbol} fundamentals` : `Show ${q.symbol} fundamentals`}
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
          >
            {expanded ? "▾" : "▸"}
          </button>
        </td>
        <td>
          <div style={{ fontWeight: 600 }}>{q.symbol}</div>
          <div className="muted" style={{ fontSize: 13 }}>
            {q.name}
          </div>
        </td>
        <td>{formatPrice(q.price)}</td>
        <td className={gainClass(q.change)}>{formatPercent(q.changePercent)}</td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={5} style={{ paddingTop: 0 }}>
            <div className="fund-disclosure">
              <FundamentalSignals
                fundamentals={fundamentals}
                analysts={analysts}
                price={q.price}
                loading={loading}
              />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

export default function WatchlistPage() {
  const [items, setItems] = useState<Quote[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const navigate = useNavigate();

  function load() {
    api
      .get<{ items: Quote[] }>("/watchlist")
      .then((r) => {
        setItems(r.items);
        setError(false);
      })
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, []);

  async function remove(symbol: string, e: React.MouseEvent) {
    e.stopPropagation();
    await api.del(`/watchlist/${symbol}`);
    load();
  }

  if (loading) return <div className="loading">Loading…</div>;

  return (
    <div>
      <h1 className="page-title">Watchlist</h1>
      <p className="page-sub">Track symbols you're interested in.</p>

      {error && items.length === 0 ? (
        <LoadError message="Couldn't load your watchlist." onRetry={load} />
      ) : items.length === 0 ? (
        <div className="card empty">
          Your watchlist is empty. To begin adding symbols, open an asset from the{" "}
          <Link to="/market" className="inline-link">Market</Link> or{" "}
          <Link to="/portfolio" className="inline-link">Portfolio</Link> and tap “Add to
          watchlist”.
        </div>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th style={{ width: 44 }}></th>
                <th style={{ width: 44 }}></th>
                <th>Symbol</th>
                <th>Price</th>
                <th>Today</th>
              </tr>
            </thead>
            <tbody>
              {items.map((q) => (
                <WatchRow
                  key={q.symbol}
                  q={q}
                  onOpen={() => navigate(`/asset/${q.symbol}`)}
                  onRemove={(e) => remove(q.symbol, e)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
