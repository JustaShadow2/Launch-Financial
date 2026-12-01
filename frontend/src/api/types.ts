export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  createdAt?: string;
}

export interface Quote {
  symbol: string;
  name: string;
  type: string;
  price: number;
  previousClose: number;
  change: number;
  changePercent: number;
  source: "real" | "simulated";
  updatedAt: string;
}

export interface Position {
  symbol: string;
  name: string;
  type: string;
  quantity: number;
  avgCost: number;
  currentPrice: number;
  marketValue: number;
  costBasis: number;
  unrealizedPL: number;
  unrealizedPLPercent: number;
  dayChange: number;
  dayChangePercent: number;
}

export interface AccountSummary {
  accountId: string;
  name: string;
  type: string;
  cashBalance: number;
  investmentsValue: number;
  totalValue: number;
  totalCostBasis: number;
  totalUnrealizedPL: number;
  totalUnrealizedPLPercent: number;
  positions: Position[];
}

export interface Transaction {
  id: string;
  accountId: string;
  type: "DEPOSIT" | "WITHDRAWAL" | "BUY" | "SELL";
  symbol?: string | null;
  quantity?: number | null;
  price?: number | null;
  amount: number;
  note?: string | null;
  createdAt: string;
}

export type OrderSide = "BUY" | "SELL";
export type OrderType = "MARKET" | "LIMIT" | "STOP" | "STOP_LIMIT" | "TRAILING_STOP";
export type TimeInForce = "DAY" | "GTC";
export type OrderStatus = "PENDING" | "FILLED" | "CANCELLED" | "REJECTED" | "EXPIRED";

export interface Order {
  id: string;
  accountId: string;
  symbol: string;
  side: OrderSide;
  type: string;
  quantity: number;
  status: string;
  filledPrice?: number | null;
  // OMS lifecycle fields (all nullable; mirror the backend Order model).
  limitPrice?: number | null;
  stopPrice?: number | null;
  trailAmount?: number | null;
  trailPercent?: number | null;
  trailWaterMark?: number | null;
  timeInForce?: TimeInForce | null;
  rejectReason?: string | null;
  filledAt?: string | null;
  cancelledAt?: string | null;
  expiredAt?: string | null;
  createdAt: string;
}

// Mirrors the POST /trade/orders discriminated union in backend orders.ts.
// Fields common to every order type.
interface PlaceOrderBase {
  accountId: string;
  symbol: string;
  side: OrderSide;
  quantity: number;
  timeInForce: TimeInForce;
}

export type PlaceOrderInput =
  | (PlaceOrderBase & { type: "MARKET" })
  | (PlaceOrderBase & { type: "LIMIT"; limitPrice: number })
  | (PlaceOrderBase & { type: "STOP"; stopPrice: number })
  | (PlaceOrderBase & { type: "STOP_LIMIT"; stopPrice: number; limitPrice: number })
  | (PlaceOrderBase & { type: "TRAILING_STOP"; trailAmount?: number; trailPercent?: number });

export interface Candle {
  t: number;
  price: number;
}

export interface SymbolInfo {
  symbol: string;
  name: string;
  type: string;
  // Legacy simulator fields (no longer returned by dynamic search).
  basePrice?: number;
  volatility?: number;
}

// ── Eulerpool capability contracts (mirror backend fundamentals.ts) ──────────

export interface CompanyProfile {
  symbol: string;
  name: string | null;
  exchange: string | null;
  currency: string | null;
  country: string | null;
  sector: string | null;
  industry: string | null;
  description: string | null;
  website: string | null;
  logo: string | null;
  marketCap: number | null;
  sharesOutstanding: number | null;
  employees: number | null;
  ipoDate: string | null;
}

export interface IncomeStatementSummary {
  revenue: number | null;
  grossProfit: number | null;
  operatingIncome: number | null;
  netIncome: number | null;
  eps: number | null;
}

export interface BalanceSheetSummary {
  totalAssets: number | null;
  totalLiabilities: number | null;
  totalEquity: number | null;
  cash: number | null;
  totalDebt: number | null;
}

export interface CashFlowSummary {
  operatingCashFlow: number | null;
  freeCashFlow: number | null;
  capitalExpenditure: number | null;
}

export interface KeyMetrics {
  peRatio: number | null;
  pbRatio: number | null;
  dividendYield: number | null;
  profitMargin: number | null;
  returnOnEquity: number | null;
  debtToEquity: number | null;
}

export interface Fundamentals {
  symbol: string;
  currency: string | null;
  fiscalDate: string | null;
  income: IncomeStatementSummary;
  balance: BalanceSheetSummary;
  cashFlow: CashFlowSummary;
  metrics: KeyMetrics;
}

export interface DividendPayment {
  date: string;
  amount: number;
  currency: string | null;
}

export interface DividendHistory {
  symbol: string;
  dividends: DividendPayment[];
}

export interface AnalystEstimates {
  eps: number | null;
  revenue: number | null;
  period: string | null;
}

export interface AnalystPriceTarget {
  target: number | null;
  high: number | null;
  low: number | null;
}

export interface AnalystGrades {
  buy: number | null;
  hold: number | null;
  sell: number | null;
  consensus: string | null;
}

export interface AnalystData {
  symbol: string;
  estimates: AnalystEstimates;
  priceTarget: AnalystPriceTarget;
  grades: AnalystGrades;
}

// ── Realized P&L reports (mirror backend realizedPnl.ts) ─────────────────────

export interface RealizedEvent {
  symbol: string;
  date: string;
  quantity: number;
  proceeds: number;
  costBasis: number;
  realizedPL: number;
  realizedPLPercent: number;
  accountId: string;
}

export interface RealizedPnlReport {
  method: string;
  totalRealizedPL: number;
  byYear: Record<string, { realizedPL: number; proceeds: number; costBasis: number }>;
  bySymbol: Record<
    string,
    { realizedPL: number; proceeds: number; costBasis: number; quantity: number }
  >;
  events: RealizedEvent[];
}

// ── Portfolio analytics (mirror backend analytics.ts) ────────────────────────

export interface AllocationSlice {
  symbol: string;
  weight: number;
  marketValue: number;
}

export interface AssetTypeSlice {
  assetType: string;
  weight: number;
  marketValue: number;
}

export interface Concentration {
  largestPositionPct: number;
  top5Pct: number;
  herfindahl: number;
  interpretation: string;
}

export interface DayChange {
  amount: number;
  percent: number;
}

export interface IndexPoint {
  t: number;
  index: number;
}

export interface Performance {
  portfolio: IndexPoint[];
  benchmark: IndexPoint[] | null;
  benchmarkSymbol: string;
}

export interface DividendHolding {
  symbol: string;
  annualDividendPerShare: number;
  quantity: number;
  projectedAnnual: number;
}

export interface DividendProjection {
  projectedAnnualDividends: number;
  holdings: DividendHolding[];
}

export interface PortfolioAnalytics {
  totalValue: number;
  allocation: {
    byAssetType: AssetTypeSlice[];
    bySymbol: AllocationSlice[];
  };
  concentration: Concentration;
  dayChange: DayChange;
  performance: Performance;
  dividends?: DividendProjection;
}

// ── Learning ────────────────────────────────────────────────────────────────

export type LessonStatus = "completed" | "current" | "locked";

export interface LessonView {
  id: string;
  title: string;
  subtitle: string;
  minutes: number;
  xp: number;
  status: LessonStatus;
  correct?: number;
  total?: number;
  crownLevel: number; // 0..5; Duolingo-style node level
}

export interface CourseView {
  id: string;
  title: string;
  description: string;
  level: string;
  icon: string;
  color: string;
  totalLessons: number;
  completedLessons: number;
  percent: number;
  lessons: LessonView[];
}

export interface Skill {
  key: string;
  label: string;
  icon: string;
  percent: number;
}

export interface LearnStats {
  xp: number;
  currentStreak: number;
  longestStreak: number;
  completedLessons: number;
  totalLessons: number;
  dailyGoalMet: boolean;
  lastLessonDay: string | null;
  streakFreezes: number;
  freezeUsedDay: string | null;
  overdueItems: number;
  skills: Skill[];
  level: number;
}

export interface DailyLesson {
  courseId: string;
  courseTitle: string;
  courseIcon: string;
  lessonId: string;
  title: string;
  subtitle: string;
  minutes: number;
  xp: number;
}

export interface Slide {
  title: string;
  body: string[];
  keyTakeaway?: string;
}

export interface QuizQuestion {
  id: string;
  type: "multiple_choice" | "true_false";
  prompt: string;
  options: string[];
  answer: number;
  explanation: string;
}

export interface Lesson {
  id: string;
  title: string;
  subtitle: string;
  minutes: number;
  xp: number;
  slides: Slide[];
  questions: QuizQuestion[];
}

export interface LessonContent {
  courseId: string;
  courseTitle: string;
  courseColor: string;
  lesson: Lesson;
  alreadyCompleted: boolean;
  crownLevel: number;
}

// ── Interactive spaced-repetition session ────────────────────────────────────

export type SessionItemOrigin = "new" | "reinforcement" | "review";

export type ItemType =
  | "multiple_choice"
  | "true_false"
  | "decision"
  | "allocation"
  | "market_event";

export interface AllocBucket {
  key: string;
  label: string;
  icon: string;
  target: number;
}

// A single item in a session. Correct answers for choice-style items are NOT
// sent; grading happens server-side via POST /learn/grade. Fields present
// depend on `type`.
export interface SessionItem {
  itemId: string;
  lessonId: string;
  courseId: string;
  type: ItemType;
  prompt: string;
  origin: SessionItemOrigin;
  // multiple_choice / true_false
  options?: string[];
  // decision
  scenario?: string;
  choices?: { label: string; rationale: string }[];
  // allocation
  amount?: number;
  buckets?: AllocBucket[];
  tolerance?: number;
  // market_event
  event?: string;
  eventOptions?: { label: string; outcome: string }[];
}

// The answer a client submits for grading.
export type ItemAnswer =
  | { kind: "choice"; index: number }
  | { kind: "allocation"; weights: Record<string, number> };

export interface GradeResult {
  correct: boolean;
  explanation: string;
  correctIndex?: number;
}

export interface LessonSession {
  lessonId: string;
  courseId: string;
  courseTitle: string;
  courseColor: string;
  lessonTitle: string;
  crownLevel: number;
  targetCorrect: number;
  items: SessionItem[];
}

// One entry per session item, sent on completion. `firstTry` = answered
// correctly on the first attempt, before the mistake recycler requeued it.
export interface ItemResponse {
  itemId: string;
  firstTry: boolean;
}

export interface ReviewResult {
  correct: number;
  total: number;
  xpEarned: number;
  stats: LearnStats;
  freezeEarned: boolean;
}

export interface CompleteResult {
  correct: number;
  total: number;
  passed: boolean;
  xpEarned: number;
  xpBreakdown: { base: number; accuracyBonus: number; speedBonus: number };
  crownLevel: number;
  leveledUp: boolean;
  results: Array<{
    questionId: string;
    correct: boolean;
    correctAnswer: number;
    explanation: string;
  }>;
  stats: LearnStats;
  firstCompletion: boolean;
  freezeEarned: boolean;
}

// ── Money Quests ─────────────────────────────────────────────────────────────

export interface QuestStepView {
  lessonId: string;
  title: string;
  completed: boolean;
  current: boolean;
  locked: boolean; // earlier lessons in its course aren't done yet
}

export interface QuestView {
  id: string;
  title: string;
  tagline: string;
  icon: string;
  color: string;
  badge: string;
  steps: QuestStepView[];
  completedSteps: number;
  totalSteps: number;
  percent: number;
  complete: boolean;
}

// ── Daily Money Challenge ────────────────────────────────────────────────────

export interface DailyChallenge {
  id: string;
  question: string;
  options: { label: string; result: string }[];
  best: number;
  takeaway: string;
  // Per-user completion state for today (persisted server-side).
  completed: boolean;
  picked: number | null;
  wasCorrect: boolean | null;
  xpAwarded: number;
}

// Response from POST /learn/daily-challenge/complete.
export interface DailyChallengeResult {
  alreadyDone: boolean;
  correct: boolean;
  best: number;
  xpEarned: number;
  takeaway: string;
}
