export type AppMode = 'simulation' | 'backend';

export type AccountMode = 'PRACTICE' | 'REAL';

export type OperationMode = 'signals_only' | 'auto_trade';

export type MarketType = 'binary' | 'digital';

export type SignalResult = 'PENDING' | 'WIN' | 'LOSS' | 'TIE' | 'FAILED' | 'UNKNOWN';

export type ConnectionState = 'disconnected' | 'connected' | 'monitoring' | 'error';

export type TimeframeSeconds = 60 | 300 | 900;

export type StrategyType =
  | 'quadcode_script'
  | 'sma100_macd_rsi'
  | 'consecutive_candles'
  | 'custom_backend'
  | 'consecutive_3';

export type SignalDirection = 'CALL' | 'PUT';

export type CandleDirection = 'BULL' | 'BEAR' | 'DOJI';

export const MAX_MONITOR_SLOTS = 40;
export const MIN_CHART_BARS = 10;
export const MAX_CHART_BARS = 100;
export const DEFAULT_CHART_BARS = 40;

export type ScriptLanguage = 'javascript' | 'lua';

export interface Candle {
  open: number;
  close: number;
  high: number;
  low: number;
  volume?: number;
  /** Unix timestamp in seconds or milliseconds marking candle close */
  to: number;
  /** Optional Unix timestamp in seconds marking candle open (Flask server.py format) */
  from?: number;
  /** Optional Unix timestamp in seconds (Flask server.py format) */
  time?: number;
}

export interface AutoTradeConfig {
  operationMode: OperationMode;
  marketType: MarketType;
  amount: number;
  expiration: 1 | 5 | 15;
  stopWin: number;
  stopLoss: number;
}

export interface AccountModeRequest {
  mode: AccountMode;
}

export interface AccountModeResponse {
  ok?: boolean;
  mode: AccountMode;
  balance: number;
  session_pnl?: number;
  wins?: number;
  losses?: number;
  ties?: number;
  message?: string;
}

export interface AccountBalanceResponse {
  mode: AccountMode;
  balance: number;
  session_pnl: number;
  wins: number;
  losses: number;
  ties?: number;
  stop_reason?: string | null;
}

export interface QuadCodeScriptDefinition {
  id: string;
  name: string;
  shortName: string;
  language?: ScriptLanguage;
  code: string;
  updatedAt: string;
}

export interface ScriptPlotLine {
  name: string;
  color: string;
  width: number;
  values: Array<number | null>;
}

export interface ScriptShapeEvent {
  barIndex: number;
  /** Exact bar index where plot_shape condition evaluated truthy (differs from barIndex when offset != 0) */
  triggerBarIndex?: number;
  candleTo?: number;
  name: string;
  text: string;
  direction?: SignalDirection;
  kind: 'signal' | 'pattern' | 'result';
  color: string;
  location?: 'abovebar' | 'belowbar';
}

export interface StrategyConditionItem {
  id: string;
  label: string;
  met: boolean;
  detail?: string;
  side?: 'CALL' | 'PUT' | 'BOTH';
}

export interface ClosedCandleConditionsSummary {
  candleTo: number;
  candleDirection: CandleDirection;
  signalDirection: SignalDirection | null;
  strategyLabel: string;
  callMetCount: number;
  callTotalCount: number;
  putMetCount: number;
  putTotalCount: number;
  sharedConditions: StrategyConditionItem[];
  callConditions: StrategyConditionItem[];
  putConditions: StrategyConditionItem[];
}

export interface ScriptEvaluationResult {
  ok: boolean;
  error?: string;
  instrumentName: string;
  shortName: string;
  inputCount: number;
  latestSignal: SignalDirection | null;
  latestSignalName: string | null;
  latestSignalBarIndex: number | null;
  /** Exact bar index where the latest signal's plot_shape fired (handles offset = -1 confirmed-close scripts) */
  latestSignalTriggerBarIndex?: number | null;
  plots: ScriptPlotLine[];
  shapes: ScriptShapeEvent[];
  conditionsSummary?: ClosedCandleConditionsSummary | null;
  summary: {
    barsEvaluated: number;
    totalCalls: number;
    totalPuts: number;
    wins: number;
    losses: number;
    ties: number;
    latestPattern: string | null;
  };
}

export interface MonitorSlotConfig {
  id: string;
  asset: string;
  timeframe: TimeframeSeconds;
  strategy: StrategyType;
  consecutiveCandles: number;
  scriptId: string;
  enabled: boolean;
}

export interface MonitorSlotPayload {
  id: string;
  asset: string;
  timeframe: number;
  strategy: StrategyType;
  params: {
    consecutive_candles?: number;
  };
  script_id?: string;
  script_name?: string;
  script_code?: string;
}

export type MarketOpenStatus = 'OPEN' | 'CLOSED' | 'UNKNOWN';

export type AssetCategory =
  | 'stocks'
  | 'otc'
  | 'forex'
  | 'crypto'
  | 'commodities'
  | 'indices'
  | 'other';

export interface AvailableAssetItem {
  symbol: string;
  name?: string;
  category: AssetCategory;
  is_open: boolean;
  markets: string[];
  active_id?: number;
  /** Real or normalized volatility index (0..100) */
  volatility: number;
  /** Profit / payout percentage (0..100, e.g. 87 = 87%) */
  payout: number;
  /** Popularity / liquidity rating (0..100) */
  popularity: number;
  /** Composite quality rating (0..100) combining volatility + payout + popularity */
  rating: number;
  /** Final ranking score used to pick the automatic Top 10 */
  score: number;
}

export interface AvailableAssetsResponse {
  ok: boolean;
  assets: AvailableAssetItem[];
  top10?: AvailableAssetItem[];
  total_count?: number;
  open_count?: number;
  message?: string;
}

export interface MonitorSlotStatus {
  id: string;
  asset: string;
  timeframe: number;
  strategy: StrategyType;
  script_name?: string;
  monitoring: boolean;
  market_open?: boolean;
  market_status?: MarketOpenStatus;
  candle_count: number;
  closed_candle_count?: number;
  last_candle?: Candle;
  candles?: Candle[];
  plots?: ScriptPlotLine[];
  shapes?: ScriptShapeEvent[];
  conditions_summary?: ClosedCandleConditionsSummary | null;
  last_signal?: SignalDirection | null;
  last_pattern?: string | null;
  seconds_to_close?: number;
  error?: string | null;
}

export interface ConnectRequest {
  email: string;
  password: string;
  telegram_token: string;
  telegram_chat_id: string;
  bot_token?: string;
  chat_id?: string;
  two_fa_code?: string;
}

export interface ConnectResponse {
  connected: boolean;
  requires_2fa?: boolean;
  message: string;
  session_token?: string;
  mode?: AccountMode;
  balance?: number;
}

export interface StatusResponse {
  connected: boolean;
  monitoring: boolean;
  asset: string;
  assets?: string[];
  timeframe: number;
  last_candle?: Candle | null;
  candles?: Candle[];
  candles_by_asset?: Record<string, Candle[]>;
  last_candle_by_asset?: Record<string, Candle | null>;
  asset_errors?: Record<string, string>;
  monitors?: MonitorSlotStatus[];
  account_mode?: AccountMode;
  /** Alias returned by external Flask server.py ("PRACTICE" | "REAL") */
  mode?: AccountMode;
  balance?: number;
  session_pnl?: number;
  wins?: number;
  losses?: number;
  ties?: number;
  auto_trade?: boolean;
  stop_reason?: string | null;
  last_error?: string | null;
  seconds_to_close?: number;
  server_time?: number;
  max_assets?: number;
}

export interface MonitorStartRequest {
  asset?: string;
  focused_asset?: string;
  assets?: Array<string | { asset: string; timeframe?: number; enabled?: boolean }>;
  timeframe?: number;
  strategy?: StrategyType | 'score_pro_v5' | 'consecutive_3';
  params?: {
    consecutive_candles?: number;
  };
  script_name?: string;
  script_code?: string;
  monitors?: MonitorSlotPayload[];
  auto_trade?: boolean;
  market_type?: MarketType;
  amount?: number;
  expiration?: number;
  stop_win?: number;
  stop_loss?: number;
  telegram_token?: string;
  telegram_chat_id?: string;
  bot_token?: string;
  chat_id?: string;
}

export interface MonitorActionResponse {
  ok?: boolean;
  monitoring?: boolean;
  asset?: string;
  assets?: string[];
  message?: string;
  active_count?: number;
  auto_trade?: boolean;
}

export interface MonitorFocusResponse {
  ok: boolean;
  asset: string;
  message?: string;
}

export interface TelegramTestRequest {
  telegram_token: string;
  telegram_chat_id: string;
  bot_token?: string;
  chat_id?: string;
}

export interface TelegramSendRequest {
  telegram_token: string;
  telegram_chat_id: string;
  text: string;
}

export interface TelegramTestResponse {
  ok?: boolean;
  sent?: boolean;
  message?: string;
  suggested_chat_id?: string;
  resolved_chat_id?: string;
}

export interface TelegramDetectResponse {
  ok: boolean;
  chat_id?: string;
  bot_username?: string;
  bot_name?: string;
  chats?: Array<{ chat_id: string; title: string; type: string }>;
  message?: string;
}

export interface TradeExecuteRequest {
  asset: string;
  direction: SignalDirection;
  timeframe: number;
  expiration?: number;
  price?: number;
  entry_candle_to: number;
  source?: string;
  script_name?: string;
  auto_trade?: boolean;
  market_type?: MarketType;
  amount?: number;
  stop_win?: number;
  stop_loss?: number;
  conditions_summary?: string[];
  send_telegram?: boolean;
  telegram_token?: string;
  telegram_chat_id?: string;
}

export interface TradeExecuteResponse {
  ok: boolean;
  duplicate?: boolean;
  order_executed: boolean;
  order_id?: string | null;
  order_error?: string | null;
  market_type?: MarketType;
  account_mode?: AccountMode;
  telegram_sent?: boolean;
  telegram_error?: string | null;
  stop_reason?: string | null;
  signal?: SignalItem | null;
  message?: string;
}

export interface SignalItem {
  id: string;
  timestamp: string | number;
  asset: string;
  timeframe: number;
  direction: SignalDirection;
  price: number;
  telegram_sent: boolean;
  source?: string;
  order_id?: string | null;
  order_executed?: boolean;
  order_error?: string | null;
  result?: SignalResult;
  pnl?: number | null;
  pnl_estimated?: boolean;
  result_telegram_sent?: boolean;
  trigger_seconds_left?: number;
  account_mode?: AccountMode;
  market_type?: MarketType;
  amount?: number;
  expiration?: number;
  exit_price?: number | null;
  entry_candle_to?: number;
  resolved_at?: string;
  telegram_error?: string | null;
}

export type LogLevel = 'info' | 'success' | 'warning' | 'error';

export interface LogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  source: 'SISTEMA' | 'API' | 'SIMULADOR' | 'TELEGRAM' | 'MONITOR' | 'SCRIPT' | 'CONTA' | 'ORDEM';
  message: string;
}

export const TIMEFRAME_OPTIONS: Array<{ value: TimeframeSeconds; label: string; short: string }> = [
  { value: 60, label: 'M1 (60s)', short: 'M1' },
  { value: 300, label: 'M5 (300s)', short: 'M5' },
  { value: 900, label: 'M15 (900s)', short: 'M15' },
];
