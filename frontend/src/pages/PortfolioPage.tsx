import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAccounts } from "../hooks/useAccounts";
import { api, getToken } from "../api/client";
import type { Position, RealizedPnlReport } from "../api/types";
import { FundamentalSignals } from "../components/FundamentalSignals";
import { useFundamentals } from "../hooks/useFundamentals";
import { formatMoney, formatPercent, formatPrice, formatQty, gainClass } from "../lib/format";

// A single holdings row with an on-demand fundamentals disclosure. Collapsed by
// default; fundamentals are fetched (via the cached hook) only once expanded.
function HoldingRow({ p, onOpen }: { p: Position; onOpen: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const { fundamentals, analysts, loading } = useFundamentals(p.symbol, expanded);
  return (
    <>
      <tr
        className="clickable"
        role="button"
        tabIndex={0}
        aria-label={`Open ${p.symbol}`}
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
            className="fund-toggle"
            aria-expanded={expanded}
            aria-label={expanded ? `Hide ${p.symbol} fundamentals` : `Show ${p.symbol} fundamentals`}
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
          >
            {expanded ? "▾" : "▸"}
          </button>
        </td>
        <td>
          <div style={{ fontWeight: 600 }}>{p.symbol}</div>
          <div className="muted" style={{ fontSize: 13 }}>
            {p.name}
          </div>
        </td>
        <td>{formatQty(p.quantity)}</td>
        <td>{formatPrice(p.avgCost)}</td>
        <td>{formatPrice(p.currentPrice)}</td>
        <td style={{ fontWeight: 600 }}>{formatMoney(p.marketValue)}</td>
        <td className={gainClass(p.unrealizedPL)}>
          {formatMoney(p.unrealizedPL, { sign: true })}
          <div style={{ fontSize: 13 }}>{formatPercent(p.unrealizedPLPercent)}</div>
        </td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={7} style={{ paddingTop: 0 }}>
            <div className="fund-disclosure">
              <FundamentalSignals
                fundamentals={fundamentals}
                analysts={analysts}
                price={p.currentPrice}
                loading={loading}
              />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

export default function PortfolioPage() {
  const { accounts, loading } = useAccounts();
  const [activeId, setActiveId] = useState<string | null>(null);
  const navigate = useNavigate();

  const active = accounts.find((a) => a.accountId === activeId) || accounts[0];
  const accountId = active?.accountId;

  const [report, setReport] = useState<RealizedPnlReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    setReportLoading(true);
    setReport(null);
    api
      .get<RealizedPnlReport>(`/reports/realized-pnl?accountId=${encodeURIComponent(accountId)}`)
      .then((r) => {
        if (!cancelled) setReport(r);
      })
      .catch(() => {
        if (!cancelled) setReport(null);
      })
      .finally(() => {
        if (!cancelled) setReportLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  async function downloadCsv() {
    if (!accountId) return;
    setDownloading(true);
    try {
      const headers: Record<string, string> = {};
      const token = getToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(
        `/api/reports/realized-pnl.csv?accountId=${encodeURIComponent(accountId)}`,
        { headers }
      );
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "realized-pnl-all.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setDownloading(false);
    }
  }

  if (loading) return <div className="loading">Loading…</div>;

  if (!active) {
    return (
      <div>
        <h1 className="page-title">Portfolio</h1>
        <div className="card empty-state">
          <div style={{ fontSize: 40 }}>📈</div>
          <h3 style={{ margin: "8px 0 4px" }}>No accounts yet</h3>
          <p className="muted" style={{ maxWidth: 420, margin: "0 auto 28px" }}>
            Open an account and add money to start building your portfolio.
          </p>
          <Link to="/funding" className="btn">
            Open an account
          </Link>
        </div>
      </div>
    );
  }

  const years = report ? Object.keys(report.byYear).sort((a, b) => Number(b) - Number(a)) : [];
  const symbols = report
    ? Object.entries(report.bySymbol).sort((a, b) => b[1].realizedPL - a[1].realizedPL)
    : [];
  const hasRealized = report != null && report.events.length > 0;

  return (
    <div>
      <h1 className="page-title">Portfolio</h1>
      <div className="seg" style={{ marginBottom: 20 }}>
        {accounts.map((a) => (
          <button
            key={a.accountId}
            className={a.accountId === active.accountId ? "active" : ""}
            onClick={() => setActiveId(a.accountId)}
          >
            {a.name}
          </button>
        ))}
      </div>

      <div className="grid grid-3">
        <div className="card">
          <div className="stat-label">Total value</div>
          <div className="stat-value">{formatMoney(active.totalValue)}</div>
        </div>
        <div className="card">
          <div className="stat-label">Unrealized P/L</div>
          <div className={`stat-value ${gainClass(active.totalUnrealizedPL)}`}>
            {formatMoney(active.totalUnrealizedPL, { sign: true })}
          </div>
          <div className={gainClass(active.totalUnrealizedPL)}>
            {formatPercent(active.totalUnrealizedPLPercent)}
          </div>
        </div>
        <div className="card">
          <div className="stat-label">Realized P/L</div>
          {reportLoading ? (
            <div className="stat-value muted">…</div>
          ) : (
            <div className={`stat-value ${gainClass(report?.totalRealizedPL ?? 0)}`}>
              {formatMoney(report?.totalRealizedPL ?? 0, { sign: true })}
            </div>
          )}
          <div className="muted" style={{ fontSize: 13 }}>
            Cash balance {formatMoney(active.cashBalance)}
          </div>
        </div>
      </div>

      <h2 style={{ fontSize: 20, marginTop: 28 }}>Holdings</h2>
      {active.positions.length === 0 ? (
        <div className="card empty">
          No positions in this account yet. Head to the Market to make your first trade.
        </div>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th style={{ width: 44 }}></th>
                <th>Symbol</th>
                <th>Qty</th>
                <th>Avg cost</th>
                <th>Price</th>
                <th>Market value</th>
                <th>P/L</th>
              </tr>
            </thead>
            <tbody>
              {active.positions.map((p) => (
                <HoldingRow
                  key={p.symbol}
                  p={p}
                  onOpen={() => navigate(`/asset/${p.symbol}`)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginTop: 28,
        }}
      >
        <h2 style={{ fontSize: 20, margin: 0 }}>Realized P/L</h2>
        {hasRealized && (
          <button className="btn" onClick={downloadCsv} disabled={downloading}>
            {downloading ? "Preparing…" : "Download CSV"}
          </button>
        )}
      </div>

      {reportLoading ? (
        <div className="card empty" style={{ marginTop: 12 }}>
          Loading realized gains…
        </div>
      ) : !hasRealized ? (
        <div className="card empty" style={{ marginTop: 12 }}>
          No realized gains yet. Sell a position to record realized P/L.
        </div>
      ) : (
        <>
          {years.length > 0 && (
            <div className="card" style={{ marginTop: 12, padding: 0 }}>
              <table>
                <thead>
                  <tr>
                    <th>Year</th>
                    <th>Proceeds</th>
                    <th>Cost basis</th>
                    <th>Realized P/L</th>
                  </tr>
                </thead>
                <tbody>
                  {years.map((y) => {
                    const a = report!.byYear[y];
                    return (
                      <tr key={y}>
                        <td style={{ fontWeight: 600 }}>{y}</td>
                        <td>{formatMoney(a.proceeds)}</td>
                        <td>{formatMoney(a.costBasis)}</td>
                        <td className={gainClass(a.realizedPL)}>
                          {formatMoney(a.realizedPL, { sign: true })}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="card" style={{ marginTop: 12, padding: 0 }}>
            <table>
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Qty sold</th>
                  <th>Proceeds</th>
                  <th>Cost basis</th>
                  <th>Realized P/L</th>
                </tr>
              </thead>
              <tbody>
                {symbols.map(([sym, a]) => (
                  <tr key={sym}>
                    <td style={{ fontWeight: 600 }}>{sym}</td>
                    <td>{formatQty(a.quantity)}</td>
                    <td>{formatMoney(a.proceeds)}</td>
                    <td>{formatMoney(a.costBasis)}</td>
                    <td className={gainClass(a.realizedPL)}>
                      {formatMoney(a.realizedPL, { sign: true })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
