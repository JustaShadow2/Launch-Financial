import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api } from "../api/client";
import type { PortfolioAnalytics } from "../api/types";
import { formatMoney, formatPercent, gainClass } from "../lib/format";

const RANGES = ["1W", "1M", "3M", "1Y"] as const;
type Range = (typeof RANGES)[number];

// Donut colours drawn from the design tokens + a few complementary hues.
const SLICE_COLORS = [
  "#32d296",
  "#4f9dff",
  "#f5a623",
  "#c77dff",
  "#ff6b6b",
  "#2fce8f",
  "#7ee0ff",
  "#ffd166",
];

const tooltipStyle = {
  background: "#161b22",
  border: "1px solid #263041",
  borderRadius: 12,
  color: "#e6edf3",
};

export default function AnalyticsPage() {
  const [range, setRange] = useState<Range>("1M");
  const [data, setData] = useState<PortfolioAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(false);
    api
      .get<PortfolioAnalytics>(`/reports/analytics?range=${range}`)
      .then((r) => {
        if (!cancelled) setData(r);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [range]);

  if (loading) return <div className="loading">Loading analytics…</div>;

  if (error || !data) {
    return (
      <div>
        <h1 className="page-title">Analytics</h1>
        <div className="card empty">Couldn't load analytics right now. Try again shortly.</div>
      </div>
    );
  }

  const hasHoldings = data.allocation.bySymbol.length > 0;

  if (!hasHoldings) {
    return (
      <div>
        <h1 className="page-title">Analytics</h1>
        <div className="card empty-state">
          <div style={{ fontSize: 40 }}>🧭</div>
          <h3 style={{ margin: "8px 0 4px" }}>Nothing to analyze yet</h3>
          <p className="muted" style={{ maxWidth: 440, margin: "0 auto 28px" }}>
            Buy a few positions and your allocation, concentration, and performance-vs-benchmark
            will show up here.
          </p>
          <Link to="/market" className="btn">
            Explore the market
          </Link>
        </div>
      </div>
    );
  }

  const bySymbolData = data.allocation.bySymbol.map((s) => ({
    name: s.symbol,
    value: s.marketValue,
    weight: s.weight,
  }));

  // Merge portfolio + benchmark index series by timestamp for the line chart.
  const perfMap = new Map<number, { t: number; portfolio: number; benchmark?: number }>();
  for (const p of data.performance.portfolio) {
    perfMap.set(p.t, { t: p.t, portfolio: p.index });
  }
  if (data.performance.benchmark) {
    for (const b of data.performance.benchmark) {
      const row = perfMap.get(b.t) || { t: b.t, portfolio: NaN };
      row.benchmark = b.index;
      perfMap.set(b.t, row);
    }
  }
  const perfData = Array.from(perfMap.values()).sort((a, b) => a.t - b.t);
  const fmtDate = (t: number) =>
    new Date(Number(t)).toLocaleDateString(undefined, { month: "short", day: "numeric" });

  return (
    <div>
      <h1 className="page-title">Analytics</h1>

      <div className="grid grid-3">
        <div className="card">
          <div className="stat-label">Portfolio value</div>
          <div className="stat-value">{formatMoney(data.totalValue)}</div>
        </div>
        <div className="card">
          <div className="stat-label">Day change</div>
          <div className={`stat-value ${gainClass(data.dayChange.amount)}`}>
            {formatMoney(data.dayChange.amount, { sign: true })}
          </div>
          <div className={gainClass(data.dayChange.amount)}>
            {formatPercent(data.dayChange.percent)}
          </div>
        </div>
        <div className="card">
          <div className="stat-label">Largest position</div>
          <div className="stat-value">{formatPercent(data.concentration.largestPositionPct, false)}</div>
          <div className="muted" style={{ fontSize: 13 }}>
            Top 5 hold {formatPercent(data.concentration.top5Pct, false)}
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="stat-label">Diversification</div>
        <div style={{ fontSize: 18, fontWeight: 600, margin: "6px 0" }}>
          {data.concentration.interpretation}
        </div>
        <div className="muted" style={{ fontSize: 14 }}>
          Herfindahl index {data.concentration.herfindahl.toFixed(3)} (0 = perfectly diversified,
          1 = a single position).
        </div>
      </div>

      <div className="grid grid-2" style={{ marginTop: 16 }}>
        <div className="card">
          <h2 style={{ fontSize: 18, marginTop: 0 }}>Allocation by holding</h2>
          <ResponsiveContainer width="100%" height={260}>
            <PieChart>
              <Pie
                data={bySymbolData}
                dataKey="value"
                nameKey="name"
                cx="50%"
                cy="50%"
                innerRadius={60}
                outerRadius={100}
                paddingAngle={2}
              >
                {bySymbolData.map((_, i) => (
                  <Cell key={i} fill={SLICE_COLORS[i % SLICE_COLORS.length]} />
                ))}
              </Pie>
              <Tooltip
                contentStyle={tooltipStyle}
                formatter={(v: number, _n, p) => [
                  `${formatMoney(v)} (${formatPercent((p?.payload as { weight: number }).weight, false)})`,
                  (p?.payload as { name: string }).name,
                ]}
              />
              <Legend />
            </PieChart>
          </ResponsiveContainer>
        </div>

        <div className="card">
          <h2 style={{ fontSize: 18, marginTop: 0 }}>Allocation by asset type</h2>
          <div style={{ padding: "4px 0" }}>
            {data.allocation.byAssetType.map((t, i) => (
              <div key={t.assetType} style={{ marginBottom: 14 }}>
                <div className="row spread" style={{ marginBottom: 6 }}>
                  <span style={{ fontWeight: 600 }}>{t.assetType}</span>
                  <span className="muted">
                    {formatMoney(t.marketValue)} · {formatPercent(t.weight, false)}
                  </span>
                </div>
                <div
                  style={{
                    height: 10,
                    borderRadius: 999,
                    background: "var(--surface-2)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${Math.min(t.weight, 100)}%`,
                      height: "100%",
                      background: SLICE_COLORS[i % SLICE_COLORS.length],
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="row spread" style={{ marginBottom: 8 }}>
          <h2 style={{ fontSize: 18, margin: 0 }}>
            Performance vs {data.performance.benchmarkSymbol}
          </h2>
          <div className="seg seg-range">
            {RANGES.map((r) => (
              <button key={r} className={range === r ? "active" : ""} onClick={() => setRange(r)}>
                {r}
              </button>
            ))}
          </div>
        </div>
        {perfData.length > 1 ? (
          <ResponsiveContainer width="100%" height={260}>
            <LineChart data={perfData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid stroke="#263041" strokeDasharray="3 3" />
              <XAxis
                dataKey="t"
                type="number"
                domain={["dataMin", "dataMax"]}
                tickFormatter={fmtDate}
                stroke="#8b949e"
                fontSize={12}
              />
              <YAxis stroke="#8b949e" fontSize={12} domain={["auto", "auto"]} />
              <Tooltip
                contentStyle={tooltipStyle}
                labelFormatter={(t) => fmtDate(Number(t))}
                formatter={(v: number, name) => [v?.toFixed?.(2) ?? v, name]}
              />
              <Legend />
              <Line
                type="monotone"
                dataKey="portfolio"
                name="Your portfolio"
                stroke="#32d296"
                strokeWidth={2}
                dot={false}
                connectNulls
              />
              {data.performance.benchmark && (
                <Line
                  type="monotone"
                  dataKey="benchmark"
                  name={data.performance.benchmarkSymbol}
                  stroke="#4f9dff"
                  strokeWidth={2}
                  dot={false}
                  connectNulls
                />
              )}
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="muted" style={{ fontSize: 14 }}>
            Not enough history yet to plot a performance curve.
          </div>
        )}
        <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>
          Both lines indexed to 100 at the start of the range.
          {!data.performance.benchmark &&
            ` Benchmark (${data.performance.benchmarkSymbol}) data is unavailable right now.`}
        </div>
      </div>

      {data.dividends && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="stat-label">Projected annual dividends</div>
          <div className="stat-value">{formatMoney(data.dividends.projectedAnnualDividends)}</div>
          {data.dividends.holdings.length > 0 && (
            <div style={{ overflowX: "auto", marginTop: 12 }}>
              <table>
                <thead>
                  <tr>
                    <th>Symbol</th>
                    <th>Per share (TTM)</th>
                    <th>Quantity</th>
                    <th>Projected annual</th>
                  </tr>
                </thead>
                <tbody>
                  {data.dividends.holdings.map((h) => (
                    <tr key={h.symbol}>
                      <td style={{ fontWeight: 600 }}>{h.symbol}</td>
                      <td>{formatMoney(h.annualDividendPerShare)}</td>
                      <td>{h.quantity}</td>
                      <td>{formatMoney(h.projectedAnnual)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
