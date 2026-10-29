import {
  AnalystData,
  CompanyProfile,
  DividendHistory,
  Fundamentals,
} from "../api/types";
import { formatMoney, formatPercent, formatPrice } from "../lib/format";

/**
 * Presentational panels for the Eulerpool capability tabs on AssetPage. Each
 * panel is given already-fetched data (or null) plus a loading flag; it renders
 * a `.loading` state, a tasteful "Not available" `.empty` card when the payload
 * is null/empty, or `.card` blocks reusing the shared stat/grid classes.
 */

function Loading({ label }: { label: string }) {
  return <div className="loading">Loading {label}…</div>;
}

function NotAvailable({ what }: { what: string }) {
  return (
    <div className="card">
      <div className="empty muted">{what} not available for this symbol.</div>
    </div>
  );
}

/** A labelled stat; renders an em-dash when the value is null. */
function Stat({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="card">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value ?? "—"}</div>
    </div>
  );
}

const num = (v: number | null): string | null =>
  v === null ? null : v.toLocaleString("en-US", { maximumFractionDigits: 0 });

const money = (v: number | null): string | null => (v === null ? null : formatMoney(v));

const pct = (v: number | null): string | null => (v === null ? null : formatPercent(v, false));

const ratio = (v: number | null): string | null => (v === null ? null : v.toFixed(2));

const price = (v: number | null): string | null => (v === null ? null : formatPrice(v));

// ── Profile ───────────────────────────────────────────────────────────────────

export function ProfilePanel({
  data,
  loading,
}: {
  data: CompanyProfile | null;
  loading: boolean;
}) {
  if (loading) return <Loading label="profile" />;
  if (!data) return <NotAvailable what="Company profile" />;

  return (
    <>
      <div className="card">
        <div className="row" style={{ gap: 12, alignItems: "center" }}>
          {data.logo && (
            <img
              src={data.logo}
              alt=""
              width={40}
              height={40}
              style={{ borderRadius: 8 }}
            />
          )}
          <div>
            <div className="stat-value" style={{ fontSize: 22 }}>
              {data.name ?? data.symbol}
            </div>
            <div className="muted">
              {[data.exchange, data.sector, data.industry].filter(Boolean).join(" · ") || "—"}
            </div>
          </div>
        </div>
        {data.description && (
          <p className="muted" style={{ marginTop: 12 }}>
            {data.description}
          </p>
        )}
        {data.website && (
          <a
            href={data.website}
            target="_blank"
            rel="noreferrer"
            className="muted"
            style={{ display: "inline-block", marginTop: 8 }}
          >
            {data.website}
          </a>
        )}
      </div>

      <div className="grid grid-3" style={{ marginTop: 16 }}>
        <Stat label="Market cap" value={money(data.marketCap)} />
        <Stat label="Shares outstanding" value={num(data.sharesOutstanding)} />
        <Stat label="Employees" value={num(data.employees)} />
        <Stat label="Country" value={data.country} />
        <Stat label="Currency" value={data.currency} />
        <Stat label="IPO date" value={data.ipoDate} />
      </div>
    </>
  );
}

// ── Fundamentals ────────────────────────────────────────────────────────────

export function FundamentalsPanel({
  data,
  loading,
}: {
  data: Fundamentals | null;
  loading: boolean;
}) {
  if (loading) return <Loading label="fundamentals" />;
  if (!data) return <NotAvailable what="Fundamentals" />;

  return (
    <>
      <div className="card">
        <div className="stat-label">
          Key metrics
          {data.fiscalDate ? ` · as of ${data.fiscalDate}` : ""}
        </div>
        <div className="grid grid-3" style={{ marginTop: 12 }}>
          <Stat label="P/E ratio" value={ratio(data.metrics.peRatio)} />
          <Stat label="P/B ratio" value={ratio(data.metrics.pbRatio)} />
          <Stat label="Dividend yield" value={pct(data.metrics.dividendYield)} />
          <Stat label="Profit margin" value={pct(data.metrics.profitMargin)} />
          <Stat label="Return on equity" value={pct(data.metrics.returnOnEquity)} />
          <Stat label="Debt / equity" value={ratio(data.metrics.debtToEquity)} />
        </div>
      </div>

      <div className="card">
        <div className="stat-label">Income statement</div>
        <div className="grid grid-3" style={{ marginTop: 12 }}>
          <Stat label="Revenue" value={money(data.income.revenue)} />
          <Stat label="Gross profit" value={money(data.income.grossProfit)} />
          <Stat label="Operating income" value={money(data.income.operatingIncome)} />
          <Stat label="Net income" value={money(data.income.netIncome)} />
          <Stat label="EPS" value={money(data.income.eps)} />
        </div>
      </div>

      <div className="card">
        <div className="stat-label">Balance sheet</div>
        <div className="grid grid-3" style={{ marginTop: 12 }}>
          <Stat label="Total assets" value={money(data.balance.totalAssets)} />
          <Stat label="Total liabilities" value={money(data.balance.totalLiabilities)} />
          <Stat label="Total equity" value={money(data.balance.totalEquity)} />
          <Stat label="Cash" value={money(data.balance.cash)} />
          <Stat label="Total debt" value={money(data.balance.totalDebt)} />
        </div>
      </div>

      <div className="card">
        <div className="stat-label">Cash flow</div>
        <div className="grid grid-3" style={{ marginTop: 12 }}>
          <Stat label="Operating cash flow" value={money(data.cashFlow.operatingCashFlow)} />
          <Stat label="Free cash flow" value={money(data.cashFlow.freeCashFlow)} />
          <Stat label="Capital expenditure" value={money(data.cashFlow.capitalExpenditure)} />
        </div>
      </div>
    </>
  );
}

// ── Dividends ─────────────────────────────────────────────────────────────────

export function DividendsPanel({
  data,
  loading,
}: {
  data: DividendHistory | null;
  loading: boolean;
}) {
  if (loading) return <Loading label="dividends" />;
  if (!data || data.dividends.length === 0) return <NotAvailable what="Dividend history" />;

  return (
    <div className="card">
      <div className="stat-label">Dividend history</div>
      <table style={{ width: "100%", marginTop: 12 }}>
        <thead>
          <tr>
            <th style={{ textAlign: "left" }} className="stat-label">
              Date
            </th>
            <th style={{ textAlign: "right" }} className="stat-label">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          {data.dividends.map((d, i) => (
            <tr key={`${d.date}-${i}`}>
              <td>{d.date}</td>
              <td style={{ textAlign: "right" }}>
                {formatPrice(d.amount)}
                {d.currency ? ` ${d.currency}` : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Analysts ──────────────────────────────────────────────────────────────────

export function AnalystsPanel({
  data,
  loading,
}: {
  data: AnalystData | null;
  loading: boolean;
}) {
  if (loading) return <Loading label="analyst data" />;
  if (!data) return <NotAvailable what="Analyst data" />;

  return (
    <>
      <div className="card">
        <div className="stat-label">
          Price target
          {data.estimates.period ? ` · ${data.estimates.period}` : ""}
        </div>
        <div className="grid grid-3" style={{ marginTop: 12 }}>
          <Stat label="Target" value={price(data.priceTarget.target)} />
          <Stat label="High" value={price(data.priceTarget.high)} />
          <Stat label="Low" value={price(data.priceTarget.low)} />
        </div>
      </div>

      <div className="card">
        <div className="stat-label">
          Consensus
          {data.grades.consensus ? ` · ${data.grades.consensus}` : ""}
        </div>
        <div className="grid grid-3" style={{ marginTop: 12 }}>
          <Stat label="Buy" value={num(data.grades.buy)} />
          <Stat label="Hold" value={num(data.grades.hold)} />
          <Stat label="Sell" value={num(data.grades.sell)} />
        </div>
      </div>

      <div className="card">
        <div className="stat-label">Estimates</div>
        <div className="grid grid-2" style={{ marginTop: 12 }}>
          <Stat label="EPS estimate" value={money(data.estimates.eps)} />
          <Stat label="Revenue estimate" value={money(data.estimates.revenue)} />
        </div>
      </div>
    </>
  );
}
