import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../api/client";
import { useAccounts } from "../hooks/useAccounts";
import { formatMoney, formatPrice, formatQty } from "../lib/format";
import { OrderType, PlaceOrderInput, TimeInForce } from "../api/types";

interface Props {
  symbol: string;
  price: number;
}

const ORDER_TYPES: { value: OrderType; label: string }[] = [
  { value: "MARKET", label: "Market" },
  { value: "LIMIT", label: "Limit" },
  { value: "STOP", label: "Stop" },
  { value: "STOP_LIMIT", label: "Stop-Limit" },
  { value: "TRAILING_STOP", label: "Trailing" },
];

export function TradeTicket({ symbol, price }: Props) {
  const { accounts, loading, reload } = useAccounts();
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [orderType, setOrderType] = useState<OrderType>("MARKET");
  const [tif, setTif] = useState<TimeInForce>("DAY");
  const [accountId, setAccountId] = useState<string>("");
  const [qty, setQty] = useState("1");
  const [limitPrice, setLimitPrice] = useState("");
  const [stopPrice, setStopPrice] = useState("");
  const [trailMode, setTrailMode] = useState<"amount" | "percent">("amount");
  const [trailValue, setTrailValue] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const activeAccountId = accountId || accounts[0]?.accountId || "";
  const account = accounts.find((a) => a.accountId === activeAccountId);
  const held = account?.positions.find((p) => p.symbol === symbol)?.quantity ?? 0;

  const quantity = parseFloat(qty) || 0;
  const estimate = useMemo(() => Math.round(quantity * price * 100) / 100, [quantity, price]);

  const needsLimit = orderType === "LIMIT" || orderType === "STOP_LIMIT";
  const needsStop = orderType === "STOP" || orderType === "STOP_LIMIT";
  const needsTrail = orderType === "TRAILING_STOP";

  // Plain-language preview of the order about to be placed.
  const preview = useMemo(() => {
    const q = quantity > 0 ? formatQty(quantity) : "—";
    const head = `${orderType.replace("_", " ")} ${side} ${q} ${symbol}`;
    const parts: string[] = [];
    if (needsStop && stopPrice) parts.push(`stop ${formatPrice(parseFloat(stopPrice) || 0)}`);
    if (needsLimit && limitPrice) parts.push(`@ ${formatPrice(parseFloat(limitPrice) || 0)}`);
    if (needsTrail && trailValue)
      parts.push(trailMode === "percent" ? `trail ${trailValue}%` : `trail $${trailValue}`);
    return `${head}${parts.length ? " " + parts.join(" ") : ""}, ${tif}`;
  }, [
    quantity,
    orderType,
    side,
    symbol,
    needsStop,
    needsLimit,
    needsTrail,
    stopPrice,
    limitPrice,
    trailValue,
    trailMode,
    tif,
  ]);

  // Client-side validation mirroring the server's per-type requirements.
  function validate(): string | null {
    if (!(quantity > 0)) return "Enter a quantity greater than 0";
    if (needsLimit && !(parseFloat(limitPrice) > 0)) return "Enter a limit price greater than 0";
    if (needsStop && !(parseFloat(stopPrice) > 0)) return "Enter a stop price greater than 0";
    if (needsTrail && !(parseFloat(trailValue) > 0)) return "Enter a trail value greater than 0";
    return null;
  }

  async function submit() {
    setError("");
    setSuccess("");
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setSubmitting(true);
    try {
      if (orderType === "MARKET") {
        // Keep the existing one-click MARKET path.
        await api.post(`/trade/${side.toLowerCase()}`, {
          accountId: activeAccountId,
          symbol,
          quantity,
        });
        setSuccess(
          `${side === "BUY" ? "Bought" : "Sold"} ${formatQty(quantity)} ${symbol} @ ${formatPrice(price)}`
        );
      } else {
        // Advanced (resting) order via the OMS endpoint.
        const body = buildOrderBody();
        await api.post("/trade/orders", body);
        setSuccess(`Order placed: ${preview}`);
      }
      setQty("1");
      setLimitPrice("");
      setStopPrice("");
      setTrailValue("");
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Trade failed");
    } finally {
      setSubmitting(false);
    }
  }

  function buildOrderBody(): PlaceOrderInput {
    const base = { accountId: activeAccountId, symbol, side, quantity, timeInForce: tif };
    switch (orderType) {
      case "LIMIT":
        return { ...base, type: "LIMIT", limitPrice: parseFloat(limitPrice) };
      case "STOP":
        return { ...base, type: "STOP", stopPrice: parseFloat(stopPrice) };
      case "STOP_LIMIT":
        return {
          ...base,
          type: "STOP_LIMIT",
          stopPrice: parseFloat(stopPrice),
          limitPrice: parseFloat(limitPrice),
        };
      case "TRAILING_STOP":
        return trailMode === "percent"
          ? { ...base, type: "TRAILING_STOP", trailPercent: parseFloat(trailValue) }
          : { ...base, type: "TRAILING_STOP", trailAmount: parseFloat(trailValue) };
      default:
        return { ...base, type: "MARKET" };
    }
  }

  if (loading) return <div className="card">Loading accounts…</div>;

  // No accounts yet — guide the user to open one instead of a broken form.
  if (accounts.length === 0) {
    return (
      <div className="card" style={{ height: "fit-content", textAlign: "center" }}>
        <div style={{ fontSize: 32 }}>💼</div>
        <h3 style={{ margin: "8px 0 4px" }}>Open an account to trade</h3>
        <p className="muted" style={{ fontSize: 14 }}>
          You need an investment account before you can buy {symbol}.
        </p>
        <Link to="/funding" className="btn btn-block mt-8">
          Open an account
        </Link>
      </div>
    );
  }

  return (
    <div className="card" style={{ height: "fit-content" }}>
      <div className="seg" style={{ marginBottom: 16, width: "100%" }}>
        <button
          className={side === "BUY" ? "active" : ""}
          style={{ flex: 1 }}
          onClick={() => setSide("BUY")}
        >
          Buy
        </button>
        <button
          className={side === "SELL" ? "active" : ""}
          style={{ flex: 1 }}
          onClick={() => setSide("SELL")}
        >
          Sell
        </button>
      </div>

      {error && <div className="error-banner">{error}</div>}
      {success && <div className="success-banner">{success}</div>}

      <div className="field">
        <label>Account</label>
        <select value={activeAccountId} onChange={(e) => setAccountId(e.target.value)}>
          {accounts.map((a) => (
            <option key={a.accountId} value={a.accountId}>
              {a.name} — {formatMoney(a.cashBalance)} cash
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label>Order type</label>
        <div className="seg" style={{ width: "100%", flexWrap: "wrap" }}>
          {ORDER_TYPES.map((t) => (
            <button
              key={t.value}
              className={orderType === t.value ? "active" : ""}
              style={{ flex: 1 }}
              onClick={() => setOrderType(t.value)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <label>Quantity {symbol.length <= 4 ? "(fractional allowed)" : ""}</label>
        <input
          type="number"
          min="0"
          step="any"
          value={qty}
          onChange={(e) => setQty(e.target.value)}
        />
      </div>

      {needsStop && (
        <div className="field">
          <label>Stop price</label>
          <input
            type="number"
            min="0"
            step="any"
            value={stopPrice}
            onChange={(e) => setStopPrice(e.target.value)}
          />
        </div>
      )}

      {needsLimit && (
        <div className="field">
          <label>Limit price</label>
          <input
            type="number"
            min="0"
            step="any"
            value={limitPrice}
            onChange={(e) => setLimitPrice(e.target.value)}
          />
        </div>
      )}

      {needsTrail && (
        <div className="field">
          <label>Trail</label>
          <div className="seg" style={{ width: "100%", marginBottom: 8 }}>
            <button
              className={trailMode === "amount" ? "active" : ""}
              style={{ flex: 1 }}
              onClick={() => setTrailMode("amount")}
            >
              Amount ($)
            </button>
            <button
              className={trailMode === "percent" ? "active" : ""}
              style={{ flex: 1 }}
              onClick={() => setTrailMode("percent")}
            >
              Percent (%)
            </button>
          </div>
          <input
            type="number"
            min="0"
            step="any"
            value={trailValue}
            onChange={(e) => setTrailValue(e.target.value)}
          />
        </div>
      )}

      <div className="field">
        <label>Time in force</label>
        <div className="seg" style={{ width: "100%" }}>
          <button
            className={tif === "DAY" ? "active" : ""}
            style={{ flex: 1 }}
            onClick={() => setTif("DAY")}
          >
            Day
          </button>
          <button
            className={tif === "GTC" ? "active" : ""}
            style={{ flex: 1 }}
            onClick={() => setTif("GTC")}
          >
            GTC
          </button>
        </div>
      </div>

      <div className="row spread muted" style={{ fontSize: 14 }}>
        <span>Market price</span>
        <span>{formatPrice(price)}</span>
      </div>
      {orderType === "MARKET" && (
        <div className="row spread" style={{ fontSize: 15, marginTop: 6, fontWeight: 600 }}>
          <span>Estimated {side === "BUY" ? "cost" : "proceeds"}</span>
          <span>{formatMoney(estimate)}</span>
        </div>
      )}

      {side === "SELL" && (
        <div className="row spread muted mt-8" style={{ fontSize: 13 }}>
          <span>You own</span>
          <span>
            {formatQty(held)} {symbol}
          </span>
        </div>
      )}
      {side === "BUY" && account && (
        <div className="row spread muted mt-8" style={{ fontSize: 13 }}>
          <span>Available cash</span>
          <span>{formatMoney(account.cashBalance)}</span>
        </div>
      )}

      <div className="pill mt-8" style={{ display: "block", textAlign: "center", fontSize: 13 }}>
        {preview}
      </div>

      <button
        className={`btn btn-block mt-16 ${side === "SELL" ? "btn-danger" : ""}`}
        onClick={submit}
        disabled={submitting}
      >
        {submitting ? "Placing order…" : `${side === "BUY" ? "Buy" : "Sell"} ${symbol}`}
      </button>
      <div className="muted mt-8" style={{ fontSize: 12, textAlign: "center" }}>
        {orderType === "MARKET"
          ? "Simulated market order. No real money."
          : "Simulated order. Rests until triggered or cancelled. No real money."}
      </div>
    </div>
  );
}
