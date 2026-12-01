import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { useAccounts } from "../hooks/useAccounts";
import { NetWorthChart, NetWorthPoint } from "../components/NetWorthChart";
import { LoadError } from "../components/LoadError";
import { formatMoney, formatPercent, gainClass } from "../lib/format";
import { useAuth } from "../context/AuthContext";
import { DailyLesson, LearnStats } from "../api/types";

interface NetWorth {
  cash: number;
  investments: number;
  total: number;
}

const RANGES = ["1W", "1M", "3M", "1Y", "ALL"] as const;
type Range = (typeof RANGES)[number];

export default function DashboardPage() {
  const { user } = useAuth();
  const { accounts, loading } = useAccounts();
  const [net, setNet] = useState<NetWorth | null>(null);
  const [learnStats, setLearnStats] = useState<LearnStats | null>(null);
  const [daily, setDaily] = useState<DailyLesson | null>(null);
  const [netError, setNetError] = useState(false);
  const navigate = useNavigate();

  function loadNet() {
    api
      .get<NetWorth>("/accounts/net-worth")
      .then((r) => {
        setNet(r);
        setNetError(false);
      })
      .catch(() => setNetError(true));
  }
  useEffect(loadNet, [accounts]);

  useEffect(() => {
    api.get<LearnStats>("/learn/stats").then(setLearnStats).catch(() => {});
    api.get<{ lesson: DailyLesson | null }>("/learn/daily").then((r) => setDaily(r.lesson)).catch(() => {});
  }, []);

  // Real net-worth history over the selected range.
  const [range, setRange] = useState<Range>("1M");
  const [history, setHistory] = useState<NetWorthPoint[]>([]);
  const [historyError, setHistoryError] = useState(false);
  function loadHistory() {
    api
      .get<{ points: NetWorthPoint[] }>(`/accounts/net-worth/history?range=${range}`)
      .then((r) => {
        setHistory(r.points);
        setHistoryError(false);
      })
      .catch(() => {
        setHistory([]);
        setHistoryError(true);
      });
  }
  useEffect(loadHistory, [range, accounts]);

  // Period change: first vs last point of the shown range.
  const periodStart = history.length > 0 ? history[0].value : 0;
  const periodEnd = history.length > 0 ? history[history.length - 1].value : net?.total ?? 0;
  const periodChange = periodEnd - periodStart;
  const periodChangePct = periodStart > 0 ? (periodChange / periodStart) * 100 : 0;
  const rangeLabel: Record<Range, string> = {
    "1W": "past week",
    "1M": "past month",
    "3M": "past 3 months",
    "1Y": "past year",
    ALL: "all time",
  };

  if (loading) return <div className="loading">Loading your portfolio…</div>;

  return (
    <div>
      <p className="page-sub" style={{ marginBottom: 4 }}>
        Good to see you, {user?.firstName}
      </p>
      <h1 className="page-title">Home</h1>

      <div className="card">
        <div className="stat-label">Net worth</div>
        {netError && net === null ? (
          <LoadError message="Couldn't load your net worth." onRetry={loadNet} />
        ) : (
          <>
            <div className="stat-value big">{formatMoney(net?.total ?? 0)}</div>
            <div className={gainClass(periodChange)} style={{ marginTop: 6, fontWeight: 600 }}>
              {formatMoney(periodChange, { sign: true })} ({formatPercent(periodChangePct)}){" "}
              <span className="muted" style={{ fontWeight: 400 }}>{rangeLabel[range]}</span>
            </div>
          </>
        )}

        {historyError ? (
          <div style={{ marginTop: 16 }}>
            <LoadError message="Couldn't load net-worth history." onRetry={loadHistory} />
          </div>
        ) : history.length > 1 ? (
          <div style={{ marginTop: 16 }}>
            <NetWorthChart points={history} positive={periodChange >= 0} height={200} range={range} />
          </div>
        ) : (
          <div className="muted" style={{ marginTop: 16, fontSize: 14 }}>
            Your net-worth history will appear here as you fund accounts and trade.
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

      <div className="grid grid-3 mt-16">
        <div className="card">
          <div className="stat-label">Total invested</div>
          <div className="stat-value">{formatMoney(net?.investments ?? 0)}</div>
        </div>
        <div className="card">
          <div className="stat-label">Available cash</div>
          <div className="stat-value">{formatMoney(net?.cash ?? 0)}</div>
        </div>
        <div className="card">
          <div className="stat-label">Accounts</div>
          <div className="stat-value">{accounts.length}</div>
        </div>
      </div>

      {daily && (
        <div className="card daily-card mt-16">
          <div>
            <div className="row" style={{ gap: 8, marginBottom: 4 }}>
              <span className="pill">🔥 {learnStats?.currentStreak ?? 0} day streak</span>
              <span className="pill">⚡ {learnStats?.xp ?? 0} XP</span>
            </div>
            <div style={{ fontSize: 18, fontWeight: 700 }}>
              {learnStats?.dailyGoalMet ? "Keep learning: " : "Today's lesson: "}
              {daily.courseIcon} {daily.title}
            </div>
            <div className="muted">
              {daily.courseTitle} · {daily.minutes} min · +{daily.xp} XP
            </div>
          </div>
          <button className="btn" onClick={() => navigate(`/learn/lesson/${daily.lessonId}`)}>
            {learnStats?.dailyGoalMet ? "Continue" : "Start"}
          </button>
        </div>
      )}

      <div className="row spread mt-24" style={{ marginBottom: 12 }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>Your accounts</h2>
        {accounts.length > 0 && (
          <Link to="/funding" className="btn btn-sm">
            Add money
          </Link>
        )}
      </div>

      {accounts.length === 0 ? (
        <div className="card empty-state">
          <div style={{ fontSize: 40 }}>🚀</div>
          <h3 style={{ margin: "8px 0 4px" }}>Get started</h3>
          <p className="muted" style={{ maxWidth: 440, margin: "0 auto 28px" }}>
            You don't have any accounts yet. Open your first account, add some mock money, and start
            investing.
          </p>
          <Link to="/funding" className="btn">
            Open an account
          </Link>
        </div>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Cash</th>
                <th>Investments</th>
                <th>Total</th>
                <th>All-time P/L</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.accountId}>
                  <td>
                    <Link to="/portfolio" style={{ fontWeight: 600 }}>
                      {a.name}
                    </Link>{" "}
                    <span className="pill">{a.type}</span>
                  </td>
                  <td>{formatMoney(a.cashBalance)}</td>
                  <td>{formatMoney(a.investmentsValue)}</td>
                  <td style={{ fontWeight: 600 }}>{formatMoney(a.totalValue)}</td>
                  <td className={gainClass(a.totalUnrealizedPL)}>
                    {formatMoney(a.totalUnrealizedPL, { sign: true })} (
                    {formatPercent(a.totalUnrealizedPLPercent)})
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
