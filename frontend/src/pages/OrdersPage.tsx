import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../api/client";
import { useAccounts } from "../hooks/useAccounts";
import { Order } from "../api/types";
import { formatPrice, formatQty } from "../lib/format";

// A plain-language summary of a resting order's trigger parameters.
function params(o: Order): string {
  const parts: string[] = [];
  if (o.stopPrice != null) parts.push(`stop ${formatPrice(o.stopPrice)}`);
  if (o.limitPrice != null) parts.push(`limit ${formatPrice(o.limitPrice)}`);
  if (o.trailAmount != null) parts.push(`trail $${o.trailAmount}`);
  if (o.trailPercent != null) parts.push(`trail ${o.trailPercent}%`);
  return parts.join(" · ") || "—";
}

export default function OrdersPage() {
  const { accounts, loading: accLoading } = useAccounts();
  const [accountId, setAccountId] = useState<string>("");
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [cancelling, setCancelling] = useState<string | null>(null);

  // Empty string => all of the user's accounts.
  const query = accountId ? `?accountId=${encodeURIComponent(accountId)}` : "";

  const load = useCallback(() => {
    setLoading(true);
    setError("");
    api
      .get<{ orders: Order[] }>(`/trade/orders/open${query}`)
      .then((r) => setOrders(r.orders))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Failed to load orders"))
      .finally(() => setLoading(false));
  }, [query]);

  useEffect(() => {
    load();
  }, [load]);

  async function cancel(id: string) {
    setCancelling(id);
    setError("");
    try {
      await api.post(`/trade/orders/${id}/cancel`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to cancel order");
    } finally {
      setCancelling(null);
    }
  }

  if (accLoading) return <div className="loading">Loading…</div>;

  return (
    <div>
      <h1 className="page-title">Orders</h1>
      <p className="page-sub">Open orders resting until triggered or cancelled.</p>

      {accounts.length > 1 && (
        <div className="seg" style={{ marginBottom: 20 }}>
          <button className={accountId === "" ? "active" : ""} onClick={() => setAccountId("")}>
            All
          </button>
          {accounts.map((a) => (
            <button
              key={a.accountId}
              className={a.accountId === accountId ? "active" : ""}
              onClick={() => setAccountId(a.accountId)}
            >
              {a.name}
            </button>
          ))}
        </div>
      )}

      {error && <div className="error-banner" style={{ marginBottom: 16 }}>{error}</div>}

      {loading ? (
        <div className="loading">Loading orders…</div>
      ) : orders.length === 0 ? (
        <div className="card empty-state">
          <div style={{ fontSize: 40 }}>🧾</div>
          <h3 style={{ margin: "8px 0 4px" }}>No open orders</h3>
          <p className="muted" style={{ maxWidth: 420, margin: "0 auto 28px" }}>
            Limit, stop, stop-limit, and trailing orders you place will rest here until they
            trigger or you cancel them.
          </p>
          <Link to="/market" className="btn">
            Find something to trade
          </Link>
        </div>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th>Symbol</th>
                <th>Order</th>
                <th>Qty</th>
                <th>Parameters</th>
                <th>TIF</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id}>
                  <td style={{ fontWeight: 600 }}>{o.symbol}</td>
                  <td>
                    <span className={o.side === "BUY" ? "tag-buy" : "tag-sell"}>
                      {o.side} {o.type.replace("_", " ")}
                    </span>
                  </td>
                  <td>{formatQty(o.quantity)}</td>
                  <td className="muted" style={{ fontSize: 14 }}>
                    {params(o)}
                  </td>
                  <td className="muted" style={{ fontSize: 14 }}>
                    {o.timeInForce ?? "DAY"}
                  </td>
                  <td>
                    <span className="pill">{o.status}</span>
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <button
                      className="btn btn-danger"
                      style={{ padding: "6px 12px", fontSize: 13 }}
                      onClick={() => cancel(o.id)}
                      disabled={cancelling === o.id}
                    >
                      {cancelling === o.id ? "Cancelling…" : "Cancel"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
