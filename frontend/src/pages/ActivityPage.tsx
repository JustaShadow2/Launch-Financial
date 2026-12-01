import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { useAccounts } from "../hooks/useAccounts";
import { Order, Transaction } from "../api/types";
import { LoadError } from "../components/LoadError";
import { formatMoney, formatPrice, formatQty, gainClass } from "../lib/format";

// Color the order status so terminal states read at a glance.
function statusClass(status: string): string {
  if (status === "FILLED") return "gain";
  if (status === "REJECTED") return "loss";
  return "muted";
}

export default function ActivityPage() {
  const { accounts, loading: accLoading } = useAccounts();
  const [accountId, setAccountId] = useState<string>("");
  const [txns, setTxns] = useState<Transaction[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  const activeId = accountId || accounts[0]?.accountId || "";

  function load() {
    if (!activeId) return;
    setLoading(true);
    Promise.all([
      api
        .get<{ transactions: Transaction[] }>(`/accounts/${activeId}/transactions`)
        .then((r) => setTxns(r.transactions)),
      api
        .get<{ orders: Order[] }>(`/trade/orders?accountId=${encodeURIComponent(activeId)}`)
        .then((r) => setOrders(r.orders)),
    ])
      .then(() => setError(false))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }

  useEffect(load, [activeId]);

  function label(t: Transaction) {
    switch (t.type) {
      case "DEPOSIT":
        return "Deposit";
      case "WITHDRAWAL":
        return "Withdrawal";
      case "BUY":
        return `Buy ${t.symbol}`;
      case "SELL":
        return `Sell ${t.symbol}`;
    }
  }

  if (accLoading) return <div className="loading">Loading…</div>;

  if (accounts.length === 0) {
    return (
      <div>
        <h1 className="page-title">Activity</h1>
        <p className="page-sub">Deposits, withdrawals, and trades.</p>
        <div className="card empty-state">
          <div style={{ fontSize: 40 }}>📄</div>
          <h3 style={{ margin: "8px 0 4px" }}>No activity yet</h3>
          <p className="muted" style={{ maxWidth: 420, margin: "0 auto 28px" }}>
            Open an account and add money to start seeing your deposits and trades here.
          </p>
          <Link to="/funding" className="btn">
            Open an account
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div>
      <h1 className="page-title">Activity</h1>
      <p className="page-sub">Deposits, withdrawals, and trades.</p>

      <div className="seg" style={{ marginBottom: 20 }}>
        {accounts.map((a) => (
          <button
            key={a.accountId}
            className={a.accountId === activeId ? "active" : ""}
            onClick={() => setAccountId(a.accountId)}
          >
            {a.name}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="loading">Loading transactions…</div>
      ) : error ? (
        <LoadError message="Couldn't load your activity." onRetry={load} />
      ) : txns.length === 0 ? (
        <div className="card empty">No activity yet.</div>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th>Details</th>
                <th>Date</th>
                <th style={{ textAlign: "right" }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {txns.map((t) => (
                <tr key={t.id}>
                  <td>
                    <span className={t.type === "BUY" ? "tag-buy" : t.type === "SELL" ? "tag-sell" : ""}>
                      {label(t)}
                    </span>
                  </td>
                  <td className="muted" style={{ fontSize: 14 }}>
                    {t.symbol && t.quantity != null && t.price != null
                      ? `${formatQty(t.quantity)} @ ${formatPrice(t.price)}`
                      : t.note}
                  </td>
                  <td className="muted" style={{ fontSize: 14 }}>
                    {new Date(t.createdAt).toLocaleString()}
                  </td>
                  <td className={gainClass(t.amount)} style={{ textAlign: "right", fontWeight: 600 }}>
                    {formatMoney(t.amount, { sign: true })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="page-title" style={{ fontSize: 20, marginTop: 32 }}>
        Order history
      </h2>
      <p className="page-sub">Every order you placed and how it resolved.</p>

      {loading ? (
        <div className="loading">Loading orders…</div>
      ) : error ? (
        <LoadError message="Couldn't load your orders." onRetry={load} />
      ) : orders.length === 0 ? (
        <div className="card empty">No orders yet.</div>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th>Order</th>
                <th>Symbol</th>
                <th>Qty</th>
                <th>Date</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id}>
                  <td>
                    <span className={o.side === "BUY" ? "tag-buy" : "tag-sell"}>
                      {o.side} {o.type.replace("_", " ")}
                    </span>
                  </td>
                  <td style={{ fontWeight: 600 }}>{o.symbol}</td>
                  <td>{formatQty(o.quantity)}</td>
                  <td className="muted" style={{ fontSize: 14 }}>
                    {new Date(o.createdAt).toLocaleString()}
                  </td>
                  <td>
                    <span className={statusClass(o.status)} style={{ fontWeight: 600 }}>
                      {o.status}
                    </span>
                    {o.status === "REJECTED" && o.rejectReason && (
                      <span className="muted" style={{ fontSize: 12, display: "block" }}>
                        {o.rejectReason}
                      </span>
                    )}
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
