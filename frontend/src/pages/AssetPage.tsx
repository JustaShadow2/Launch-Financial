import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api/client";
import {
  AnalystData,
  Candle,
  CompanyProfile,
  DividendHistory,
  Fundamentals,
  Quote,
} from "../api/types";
import { PriceChart } from "../components/PriceChart";
import {
  AnalystsPanel,
  DividendsPanel,
  FundamentalsPanel,
  ProfilePanel,
} from "../components/FundamentalsPanel";
import { TradeTicket } from "../components/TradeTicket";
import { formatPercent, formatPrice, gainClass } from "../lib/format";

const RANGES = ["1W", "1M", "3M", "6M", "1Y"] as const;

const TABS = ["Overview", "Profile", "Fundamentals", "Dividends", "Analysts"] as const;
type Tab = (typeof TABS)[number];

export default function AssetPage() {
  const { symbol = "" } = useParams();
  const [quote, setQuote] = useState<Quote | null>(null);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [range, setRange] = useState<(typeof RANGES)[number]>("1M");
  const [inWatchlist, setInWatchlist] = useState(false);
  const [tab, setTab] = useState<Tab>("Overview");

  // Capability tabs: data is lazy-loaded on first selection and kept once
  // fetched. `loaded` guards against refetching; a null value after loading
  // means "unavailable" (Eulerpool unconfigured / no data), not an error.
  const [profile, setProfile] = useState<CompanyProfile | null>(null);
  const [fundamentals, setFundamentals] = useState<Fundamentals | null>(null);
  const [dividends, setDividends] = useState<DividendHistory | null>(null);
  const [analysts, setAnalysts] = useState<AnalystData | null>(null);
  const [loading, setLoading] = useState<Partial<Record<Tab, boolean>>>({});
  const [loaded, setLoaded] = useState<Partial<Record<Tab, boolean>>>({});

  useEffect(() => {
    let active = true;
    function loadQuote() {
      api
        .get<{ quote: Quote }>(`/market/quote/${symbol}`)
        .then((r) => active && setQuote(r.quote))
        .catch(() => {});
    }
    loadQuote();
    const id = setInterval(loadQuote, 5000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [symbol]);

  useEffect(() => {
    api
      .get<{ candles: Candle[] }>(`/market/history/${symbol}?range=${range}`)
      .then((r) => setCandles(r.candles))
      .catch(() => {});
  }, [symbol, range]);

  useEffect(() => {
    api
      .get<{ items: Quote[] }>("/watchlist")
      .then((r) => setInWatchlist(r.items.some((i) => i.symbol === symbol)))
      .catch(() => {});
  }, [symbol]);

  // Reset capability state when the symbol changes so each tab refetches.
  useEffect(() => {
    setTab("Overview");
    setProfile(null);
    setFundamentals(null);
    setDividends(null);
    setAnalysts(null);
    setLoading({});
    setLoaded({});
  }, [symbol]);

  // Lazy-load the selected capability tab's data once. Errors are swallowed and
  // treated as "unavailable", matching the silent-catch pattern above.
  useEffect(() => {
    if (tab === "Overview" || loaded[tab]) return;
    let active = true;
    setLoading((p) => ({ ...p, [tab]: true }));
    const done = (fn: () => void) => {
      if (!active) return;
      fn();
      setLoading((p) => ({ ...p, [tab]: false }));
      setLoaded((p) => ({ ...p, [tab]: true }));
    };
    if (tab === "Profile") {
      api
        .get<{ profile: CompanyProfile | null }>(`/market/profile/${symbol}`)
        .then((r) => done(() => setProfile(r.profile)))
        .catch(() => done(() => setProfile(null)));
    } else if (tab === "Fundamentals") {
      api
        .get<{ fundamentals: Fundamentals | null }>(`/market/fundamentals/${symbol}`)
        .then((r) => done(() => setFundamentals(r.fundamentals)))
        .catch(() => done(() => setFundamentals(null)));
    } else if (tab === "Dividends") {
      api
        .get<{ dividends: DividendHistory | null }>(`/market/dividends/${symbol}`)
        .then((r) => done(() => setDividends(r.dividends)))
        .catch(() => done(() => setDividends(null)));
    } else if (tab === "Analysts") {
      api
        .get<{ analysts: AnalystData | null }>(`/market/analysts/${symbol}`)
        .then((r) => done(() => setAnalysts(r.analysts)))
        .catch(() => done(() => setAnalysts(null)));
    }
    return () => {
      active = false;
    };
  }, [tab, symbol, loaded]);

  async function toggleWatch() {
    if (inWatchlist) {
      await api.del(`/watchlist/${symbol}`);
      setInWatchlist(false);
    } else {
      await api.post("/watchlist", { symbol });
      setInWatchlist(true);
    }
  }

  if (!quote) return <div className="loading">Loading {symbol}…</div>;

  const positive = quote.change >= 0;

  return (
    <div>
      <div className="row spread">
        <div>
          <div className="row" style={{ gap: 10 }}>
            <h1 className="page-title" style={{ margin: 0 }}>
              {quote.symbol}
            </h1>
            <span className={`pill ${quote.type.toLowerCase()}`}>{quote.type}</span>
          </div>
          <p className="page-sub" style={{ margin: "4px 0 0" }}>
            {quote.name}
          </p>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={toggleWatch}>
          {inWatchlist ? "★ In watchlist" : "☆ Add to watchlist"}
        </button>
      </div>

      <div className="seg mt-16">
        {TABS.map((t) => (
          <button key={t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>

      {tab === "Overview" && (
        <div className="grid" style={{ gridTemplateColumns: "1fr", marginTop: 20 }}>
          <div className="card">
            <div className="row" style={{ gap: 10, alignItems: "baseline" }}>
              <div className="stat-value">{formatPrice(quote.price)}</div>
              <span className="pill" title={quote.source === "real" ? "Real-time market data" : "Simulated price"}>
                {quote.source === "real" ? "● Live" : "◦ Simulated"}
              </span>
            </div>
            <div className={gainClass(quote.change)} style={{ fontWeight: 600, marginTop: 4 }}>
              {formatPrice(quote.change)} ({formatPercent(quote.changePercent)}) today
            </div>
            {candles.length > 1 && (
              <div style={{ marginTop: 16 }}>
                <PriceChart candles={candles} positive={positive} height={260} />
              </div>
            )}
            <div className="seg seg-range mt-16">
              {RANGES.map((r) => (
                <button key={r} className={range === r ? "active" : ""} onClick={() => setRange(r)}>
                  {r}
                </button>
              ))}
            </div>
          </div>

          <TradeTicket symbol={quote.symbol} price={quote.price} />
        </div>
      )}

      {tab !== "Overview" && (
        <div style={{ marginTop: 20 }}>
          {tab === "Profile" && <ProfilePanel data={profile} loading={!!loading.Profile} />}
          {tab === "Fundamentals" && (
            <FundamentalsPanel data={fundamentals} loading={!!loading.Fundamentals} />
          )}
          {tab === "Dividends" && (
            <DividendsPanel data={dividends} loading={!!loading.Dividends} />
          )}
          {tab === "Analysts" && <AnalystsPanel data={analysts} loading={!!loading.Analysts} />}
        </div>
      )}
    </div>
  );
}
