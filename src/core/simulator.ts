import {
  MAX_MONITOR_SLOTS,
  type AccountBalanceResponse,
  type AccountMode,
  type AccountModeResponse,
  type AvailableAssetsResponse,
  type Candle,
  type ClosedCandleConditionsSummary,
  type ConnectRequest,
  type ConnectResponse,
  type MarketType,
  type MonitorActionResponse,
  type MonitorSlotPayload,
  type MonitorSlotStatus,
  type MonitorStartRequest,
  type ScriptPlotLine,
  type ScriptShapeEvent,
  type SignalDirection,
  type SignalItem,
  type StatusResponse,
  type StrategyType,
  type TelegramTestRequest,
  type TelegramTestResponse,
} from '../types.ts';
import {
  buildSimulatedAssetCatalog,
  selectTop10VolatileBestRated,
} from './assetCatalog.ts';
import { extractLiveScriptSignal } from './quadcodeEngine.ts';
import { evaluateStrategyScript } from './jsScriptEngine.ts';
import {
  buildConsecutiveConditionsSummary,
  checkRiskLimits,
  evaluateConsecutiveStrategy,
  evaluateConsecutiveStrategyShapes,
  evaluateSignalOutcome,
  evaluateSma100MacdRsiStrategy,
  getAssetDecimals,
  getExpirationMinutesForTimeframe,
  getStandardCandleBounds,
  sliceShapesToWindow,
  splitClosedAndFormingCandles,
} from './strategy.ts';

const ASSET_BASE_PRICES: Record<string, number> = {
  EURUSD: 1.0842,
  'EURUSD-OTC': 1.0856,
  GBPUSD: 1.2674,
  'GBPUSD-OTC': 1.2662,
  USDJPY: 154.32,
  'USDJPY-OTC': 154.18,
  EURGBP: 0.8554,
  'EURGBP-OTC': 0.8549,
  AUDUSD: 0.6548,
  BTCUSD: 94250.0,
  ETHUSD: 3420.0,
  SOLUSD: 192.5,
  XAUUSD: 2640.0,
  'XAUUSD-OTC': 2642.5,
  NVDA: 138.4,
  'NVIDIA-OTC': 138.9,
  TSLA: 424.2,
  'TESLA-OTC': 425.1,
  AAPL: 252.8,
  'APPLE-OTC': 253.1,
  MSFT: 438.5,
  'MSFT-OTC': 439.0,
  AMZN: 224.6,
  'AMAZON-OTC': 225.2,
  META: 604.2,
  'META-OTC': 605.0,
  GOOGL: 193.4,
  'GOOGLE-OTC': 194.0,
  PETR4: 38.45,
  VALE3: 56.2,
  US100: 21450.0,
  US500: 5980.0,
};

const CHART_WINDOW_BARS = 120;
const MAX_SIM_HISTORY_SCRIPT = 260;
const MAX_SIM_HISTORY_BASIC = 160;
const SIM_PAYOUT_RATE = 0.85;

function getInitialAssetPrice(asset: string): number {
  const key = asset.trim().toUpperCase();
  if (ASSET_BASE_PRICES[key] !== undefined) {
    return ASSET_BASE_PRICES[key];
  }
  if (key.includes('JPY')) return 150.25;
  if (key.includes('BTC')) return 92500.0;
  if (key.includes('ETH')) return 3420.0;
  if (key.includes('XAU')) return 2640.0;
  if (key.startsWith('US100') || key.startsWith('US30') || key.startsWith('US500')) return 6000.0;
  if (key.endsWith('-OTC') && !key.startsWith('EUR') && !key.startsWith('GBP') && !key.startsWith('USD') && !key.startsWith('AUD') && !key.startsWith('NZD')) {
    return 185.4;
  }
  return 1.1245;
}

function getStepSize(asset: string): number {
  const decimals = getAssetDecimals(asset);
  if (decimals === 2) return 45.0;
  if (decimals === 3) return 0.045;
  return 0.00038;
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function slicePlots(plots: ScriptPlotLine[], limit: number): ScriptPlotLine[] {
  return plots.map((plot) => ({
    ...plot,
    values: plot.values.slice(-limit),
  }));
}

interface PendingSimulatedSignal {
  signalId: string;
  slotId: string;
  /** Exact Unix timestamp (seconds) when the target candle closes (triggerCandle.to + timeframe) */
  resolveAtSec: number;
  amount: number;
  orderExecuted: boolean;
}

const SIM_CLOSED_MARKET_MSG =
  'Mercado fechado no horário atual — gráfico congelado e nenhum sinal será gerado até a abertura.';

const FOREX_CURRENCIES = new Set([
  'EUR',
  'USD',
  'GBP',
  'JPY',
  'AUD',
  'CAD',
  'CHF',
  'NZD',
  'RUB',
  'NOK',
  'SEK',
  'TRY',
  'ZAR',
  'MXN',
  'XAU',
  'XAG',
]);

const CRYPTO_PREFIXES = [
  'BTC',
  'ETH',
  'SOL',
  'XRP',
  'LTC',
  'DOGE',
  'ADA',
  'BNB',
  'DOT',
  'AVAX',
  'LINK',
  'TRX',
  'TON',
  'SHIB',
];

/**
 * Determines realistic market open/closed status for offline simulation:
 * - OTC pairs (`-OTC`) and Crypto trade 24/7.
 * - Spot Forex (e.g. EURUSD, GBPUSD, XAUUSD) is closed on weekends (Fri 22:00 UTC -> Sun 22:00 UTC).
 * - Equities / Stocks (e.g. AAPL, NVDA, PETR4, TSLA) trade Mon–Fri 13:30–20:00 UTC only.
 */
export function isSimulatedMarketOpen(asset: string, nowMs: number = Date.now()): boolean {
  const clean = asset.trim().toUpperCase();
  if (!clean) return false;
  if (clean.endsWith('-OTC')) return true;
  if (CRYPTO_PREFIXES.some((prefix) => clean.startsWith(prefix))) return true;

  const d = new Date(nowMs);
  const day = d.getUTCDay(); // 0 = Sun, 6 = Sat
  const minutesUtc = d.getUTCHours() * 60 + d.getUTCMinutes();

  const isForexPair =
    clean.length === 6 &&
    FOREX_CURRENCIES.has(clean.slice(0, 3)) &&
    FOREX_CURRENCIES.has(clean.slice(3, 6));

  if (isForexPair) {
    if (day === 6) return false;
    if (day === 5 && minutesUtc >= 22 * 60) return false;
    if (day === 0 && minutesUtc < 22 * 60) return false;
    return true;
  }

  // Stocks / ETFs / Indices: Mon-Fri 13:30..20:00 UTC
  if (day === 0 || day === 6) return false;
  return minutesUtc >= 13 * 60 + 30 && minutesUtc < 20 * 60;
}

interface SimSlotState {
  id: string;
  asset: string;
  timeframe: number;
  strategy: StrategyType;
  consecutiveThreshold: number;
  scriptName: string;
  scriptCode: string;
  currentPrice: number;
  candles: Candle[];
  plots: ScriptPlotLine[];
  shapes: ScriptShapeEvent[];
  conditionsSummary: ClosedCandleConditionsSummary | null;
  closedCandleCount: number;
  lastEvaluatedSignature: string;
  lastSignal: SignalDirection | null;
  lastPattern: string | null;
  lastSignalBarTo: number;
  secondsToClose?: number;
  marketOpen: boolean;
  error: string | null;
  trendBias: 1 | -1;
  trendCandlesLeft: number;
}

/**
 * Generates standardized OHLC history aligned strictly to UTC timeframe multiples
 * (e.g. M1 = 60s, M5 = 300s, M15 = 900s), ending with the current live forming candle.
 */
export function generateSyntheticCandles(
  asset: string,
  timeframe: number,
  count: number,
  nowTimestampSec: number,
  rng: () => number = Math.random,
): Candle[] {
  const safeTf = Math.max(60, Math.floor(timeframe));
  const bounds = getStandardCandleBounds(nowTimestampSec, safeTf);
  const decimals = getAssetDecimals(asset);
  const step = getStepSize(asset);
  let price = getInitialAssetPrice(asset);
  const candles: Candle[] = [];

  let regimeBias: 1 | -1 = rng() >= 0.5 ? 1 : -1;
  let regimeRemaining = 45 + Math.floor(rng() * 35);

  for (let i = count - 1; i >= 0; i--) {
    if (regimeRemaining <= 0) {
      regimeBias = regimeBias === 1 ? -1 : 1;
      regimeRemaining = 35 + Math.floor(rng() * 45);
    }
    regimeRemaining -= 1;

    const inPullback = i % 11 >= 8;
    const followsTrend = inPullback ? rng() < 0.25 : rng() < 0.68;
    const dirSign = followsTrend ? regimeBias : -regimeBias;
    const bodyMag = (0.28 + rng() * 0.92) * step;

    const open = roundTo(price, decimals);
    let close = roundTo(open + dirSign * bodyMag, decimals);
    if (close === open) {
      close = roundTo(open + dirSign * (step * 0.35), decimals);
    }

    const upperWick = (0.12 + rng() * 0.55) * step;
    const lowerWick = (0.12 + rng() * 0.55) * step;
    const high = roundTo(Math.max(open, close) + upperWick, decimals);
    const low = roundTo(Math.max(0.00001, Math.min(open, close) - lowerWick), decimals);
    const volume = Math.round(90 + rng() * 140 + (followsTrend ? 35 : 0));

    price = close;
    candles.push({
      open,
      close,
      high,
      low,
      volume,
      // Last bar (i === 0) has exact closing timestamp bounds.to
      to: bounds.to - i * safeTf,
    });
  }

  return candles;
}

export class SimulationEngine {
  private connected = false;
  private monitoring = false;
  private accountMode: AccountMode = 'PRACTICE';
  private balances: Record<AccountMode, number> = {
    PRACTICE: 10000.0,
    REAL: 1500.0,
  };
  private sessionPnl = 0;
  private wins = 0;
  private losses = 0;
  private ties = 0;
  private stopReason: string | null = null;

  private autoTrade = false;
  private marketType: MarketType = 'binary';
  private amount = 2.0;
  private stopWin = 20.0;
  private stopLoss = 10.0;

  private slots: SimSlotState[] = [];
  private signals: SignalItem[] = [];
  private pendingSignals: PendingSimulatedSignal[] = [];
  private signalCounter = 0;
  private orderCounter = 1000;
  private telegramConfigured = false;
  private pending2fa = false;
  private rng: () => number;

  constructor(rng: () => number = Math.random) {
    this.rng = rng;
  }

  public connect(req: ConnectRequest): ConnectResponse {
    if (req.email.toLowerCase().includes('2fa') && !req.two_fa_code?.trim()) {
      this.pending2fa = true;
      this.connected = false;
      return {
        connected: false,
        requires_2fa: true,
        message: 'Código 2FA solicitado (simulação). Informe qualquer código de 6 dígitos para concluir.',
      };
    }

    if (this.pending2fa && req.two_fa_code && req.two_fa_code.trim().length < 4) {
      return {
        connected: false,
        requires_2fa: true,
        message: 'Código 2FA inválido. Informe pelo menos 4 dígitos.',
      };
    }

    this.pending2fa = false;
    this.connected = true;
    this.accountMode = 'PRACTICE';
    this.stopReason = null;
    this.telegramConfigured = Boolean(req.telegram_token.trim() && req.telegram_chat_id.trim());

    return {
      connected: true,
      requires_2fa: false,
      mode: this.accountMode,
      balance: this.balances[this.accountMode],
      message:
        'Conectado em Modo Simulação (Conta PRACTICE iniciada por padrão com saldo fictício de $ 10.000,00).',
    };
  }

  public disconnect(): void {
    this.connected = false;
    this.monitoring = false;
    this.pending2fa = false;
    this.pendingSignals = [];
  }

  public setAccountMode(mode: AccountMode): AccountModeResponse {
    if (mode !== 'PRACTICE' && mode !== 'REAL') {
      throw new Error('Modo de conta inválido. Use PRACTICE ou REAL.');
    }
    this.accountMode = mode;
    this.stopReason = null;
    return {
      ok: true,
      mode: this.accountMode,
      balance: roundTo(this.balances[this.accountMode], 2),
      message:
        mode === 'REAL'
          ? 'Conta alterada para REAL (ambiente simulado — nenhuma ordem real é enviada à corretora).'
          : 'Conta alterada para PRACTICE (Treinamento).',
    };
  }

  public getAccountBalance(): AccountBalanceResponse {
    return {
      mode: this.accountMode,
      balance: roundTo(this.balances[this.accountMode], 2),
      session_pnl: roundTo(this.sessionPnl, 2),
      wins: this.wins,
      losses: this.losses,
      ties: this.ties,
      stop_reason: this.stopReason,
    };
  }

  public startMonitor(req: MonitorStartRequest, nowMs: number = Date.now()): MonitorActionResponse {
    if (!this.connected) {
      throw new Error('Conecte-se antes de iniciar o monitoramento.');
    }

    this.autoTrade = Boolean(req.auto_trade);
    this.marketType = req.market_type === 'digital' ? 'digital' : 'binary';
    this.amount =
      typeof req.amount === 'number' && Number.isFinite(req.amount) && req.amount > 0
        ? roundTo(req.amount, 2)
        : 2.0;
    this.stopWin =
      typeof req.stop_win === 'number' && Number.isFinite(req.stop_win) && req.stop_win > 0
        ? roundTo(req.stop_win, 2)
        : 20.0;
    this.stopLoss =
      typeof req.stop_loss === 'number' && Number.isFinite(req.stop_loss) && req.stop_loss > 0
        ? roundTo(req.stop_loss, 2)
        : 10.0;
    this.stopReason = null;

    if (this.autoTrade) {
      const preCheck = checkRiskLimits(this.sessionPnl, this.stopWin, this.stopLoss);
      if (preCheck) {
        this.sessionPnl = 0;
      }
    }

    const normalizedFallbackStrategy: StrategyType =
      req.strategy === 'consecutive_3'
        ? 'consecutive_candles'
        : req.strategy === 'score_pro_v5' || !req.strategy
          ? 'sma100_macd_rsi'
          : req.strategy;

    const incomingPayloads: MonitorSlotPayload[] =
      Array.isArray(req.monitors) && req.monitors.length > 0
        ? req.monitors.slice(0, MAX_MONITOR_SLOTS)
        : req.asset && req.asset.trim()
          ? [
              {
                id: 'slot-1',
                asset: req.asset.trim().toUpperCase(),
                timeframe: req.timeframe || 60,
                strategy: normalizedFallbackStrategy,
                params: { consecutive_candles: req.params?.consecutive_candles ?? 3 },
                script_name: req.script_name,
                script_code: req.script_code,
              },
            ]
          : [];

    if (incomingPayloads.length === 0) {
      throw new Error('Adicione pelo menos 1 ativo antes de iniciar o monitoramento.');
    }

    const prevMap = new Map(this.slots.map((s) => [s.id, s]));
    const nowSec = Math.floor(nowMs / 1000);
    const nextSlots: SimSlotState[] = [];

    for (let idx = 0; idx < incomingPayloads.length; idx++) {
      const payload = incomingPayloads[idx];
      const cleanAsset = (payload.asset || '').trim().toUpperCase();
      if (!cleanAsset) {
        throw new Error(`Ativo vazio no slot ${idx + 1}. Informe o código do ativo.`);
      }
      const timeframe = payload.timeframe || 60;
      const strategy: StrategyType = payload.strategy || 'sma100_macd_rsi';
      const consecutiveThreshold = Math.max(
        2,
        Math.min(10, payload.params?.consecutive_candles ?? 3),
      );
      const scriptName = (payload.script_name || 'Script QuadCode').trim();
      const scriptCode = (payload.script_code || '').trim();
      const prev = prevMap.get(payload.id);
      const marketOpen = isSimulatedMarketOpen(cleanAsset, nowMs);
      const bounds = getStandardCandleBounds(nowSec, timeframe);

      const minSeedBars =
        strategy === 'quadcode_script' ? 235 : strategy === 'sma100_macd_rsi' ? 125 : 105;
      const prevLastTo = prev?.candles[prev.candles.length - 1]?.to ?? 0;
      const shouldReseed =
        !prev ||
        prev.asset !== cleanAsset ||
        prev.timeframe !== timeframe ||
        prev.candles.length < minSeedBars ||
        (marketOpen && prevLastTo !== bounds.to);

      let candles: Candle[];
      let currentPrice: number;
      if (shouldReseed) {
        // For closed markets, freeze historical candles ending 3 hours prior so chart never pretends to be live
        const seedEndSec = marketOpen ? nowSec : nowSec - Math.max(3600, timeframe * 4);
        candles = generateSyntheticCandles(cleanAsset, timeframe, minSeedBars, seedEndSec, this.rng);
        currentPrice = candles[candles.length - 1]?.close ?? getInitialAssetPrice(cleanAsset);
      } else {
        candles = [...prev.candles];
        currentPrice = prev.currentPrice;
      }

      const slot: SimSlotState = {
        id: payload.id || `slot-${idx + 1}`,
        asset: cleanAsset,
        timeframe,
        strategy,
        consecutiveThreshold,
        scriptName,
        scriptCode,
        currentPrice,
        candles,
        plots: [],
        shapes: [],
        conditionsSummary: null,
        closedCandleCount: Math.max(0, candles.length - (marketOpen ? 1 : 0)),
        lastEvaluatedSignature: '',
        lastSignal: null,
        lastPattern: null,
        // Prevent historical already-closed bars from re-firing on Start; first newly closed bar will fire
        lastSignalBarTo: bounds.from,
        secondsToClose: marketOpen ? bounds.secondsToClose : undefined,
        marketOpen,
        error: marketOpen ? null : SIM_CLOSED_MARKET_MSG,
        trendBias: prev?.trendBias ?? (this.rng() >= 0.5 ? 1 : -1),
        trendCandlesLeft: prev?.trendCandlesLeft ?? 4,
      };

      this.refreshSlotPlots(slot, nowSec);

      nextSlots.push(slot);
    }

    this.slots = nextSlots;
    this.monitoring = true;

    const primaryExp = getExpirationMinutesForTimeframe(this.slots[0]?.timeframe ?? 60);
    const closedCount = this.slots.filter((s) => !s.marketOpen).length;
    const closedSuffix =
      closedCount > 0
        ? ` (${closedCount} ativo${closedCount === 1 ? ' fechado' : 's fechados'} no horário atual — congelado${closedCount === 1 ? '' : 's'})`
        : '';
    const opLabel = this.autoTrade
      ? `Sinais + Auto-Trade (${this.marketType === 'digital' ? 'Digital' : 'Binária'}, $${this.amount.toFixed(2)}, exp. sincronizada ${primaryExp}m)`
      : 'Apenas Sinais (Telegram)';

    const summaryText =
      this.slots.length === 1
        ? `Monitoramento 1s iniciado em ${this.slots[0].asset} (vela padronizada ${this.slots[0].timeframe}s) — ${opLabel}${closedSuffix}.`
        : `Monitoramento 1s iniciado em ${this.slots.length} ativos (velas padronizadas M1/M5/M15) — ${opLabel}${closedSuffix}.`;

    return {
      ok: true,
      monitoring: true,
      active_count: this.slots.length,
      auto_trade: this.autoTrade,
      message: summaryText,
    };
  }

  public stopMonitor(): MonitorActionResponse {
    this.monitoring = false;
    return {
      ok: true,
      monitoring: false,
      active_count: 0,
      auto_trade: this.autoTrade,
      message: 'Monitoramento simulado pausado.',
    };
  }

  public testTelegram(req: TelegramTestRequest): TelegramTestResponse {
    if (!req.telegram_token.trim() || !req.telegram_chat_id.trim()) {
      throw new Error('Preencha o Bot Token e o Chat ID do Telegram para testar o envio.');
    }

    this.telegramConfigured = true;
    return {
      ok: true,
      sent: true,
      message: `[Simulação] Mensagem de teste enviada com sucesso para o Chat ID ${req.telegram_chat_id.trim()}.`,
    };
  }

  public pollStatus(nowMs: number = Date.now()): {
    status: StatusResponse;
    newSignal: SignalItem | null;
    newSignals: SignalItem[];
    resolvedSignals: SignalItem[];
    stopAlert: string | null;
  } {
    const newSignals: SignalItem[] = [];
    const resolvedSignals: SignalItem[] = [];
    let stopAlert: string | null = null;

    if (this.connected && this.monitoring) {
      const nowSec = Math.floor(nowMs / 1000);

      for (const slot of this.slots) {
        const isOpen = isSimulatedMarketOpen(slot.asset, nowMs);
        slot.marketOpen = isOpen;

        if (!isOpen) {
          // Closed market: freeze candles completely, clear countdown, never tick!
          slot.secondsToClose = undefined;
          if (!slot.error || slot.error === SIM_CLOSED_MARKET_MSG) {
            slot.error = SIM_CLOSED_MARKET_MSG;
          }
          continue;
        }

        if (slot.error === SIM_CLOSED_MARKET_MSG) {
          slot.error = null;
        }

        const bounds = getStandardCandleBounds(nowSec, slot.timeframe);
        slot.secondsToClose = bounds.secondsToClose;
        const lastBar = slot.candles[slot.candles.length - 1];

        if (!lastBar || bounds.to > lastBar.to) {
          // Standardized timeframe boundary crossed: open exact next candle(s)
          const maxHistory =
            slot.strategy === 'quadcode_script' ? MAX_SIM_HISTORY_SCRIPT : MAX_SIM_HISTORY_BASIC;
          const nextCandle = this.openNextStandardCandle(slot, bounds.to);
          slot.candles = [...slot.candles.slice(-(maxHistory - 1)), nextCandle];
        } else {
          // Same standardized candle still forming: apply gentle 1-second price tick
          const forming = this.mutateFormingCandle(slot);
          slot.candles = [...slot.candles.slice(0, -1), forming];
        }
      }

      // 1. Resolve matured pending signals ONLY after their full standardized expiration (triggerCandle.to + timeframe)
      const stillPending: PendingSimulatedSignal[] = [];
      for (const pending of this.pendingSignals) {
        if (nowSec < pending.resolveAtSec) {
          stillPending.push(pending);
          continue;
        }

        const slot = this.slots.find((s) => s.id === pending.slotId);
        const sigIndex = this.signals.findIndex((s) => s.id === pending.signalId);
        if (sigIndex === -1) continue;

        const existing = this.signals[sigIndex];
        // Prefer the candle whose close timestamp equals resolveAtSec if present, otherwise current price
        const matchedBar = slot?.candles.find((c) => c.to === pending.resolveAtSec);
        const exitPrice = matchedBar?.close ?? slot?.currentPrice ?? existing.price;
        const outcome = evaluateSignalOutcome(existing.direction, existing.price, exitPrice);

        let pnl: number | null = null;
        if (pending.orderExecuted) {
          pnl =
            outcome === 'WIN'
              ? roundTo(pending.amount * SIM_PAYOUT_RATE, 2)
              : outcome === 'LOSS'
                ? -roundTo(pending.amount, 2)
                : 0;
          this.sessionPnl = roundTo(this.sessionPnl + pnl, 2);
          this.balances[this.accountMode] = roundTo(
            Math.max(0, this.balances[this.accountMode] + pnl),
            2,
          );
        }

        if (outcome === 'WIN') this.wins += 1;
        else if (outcome === 'LOSS') this.losses += 1;
        else this.ties += 1;

        const updated: SignalItem = {
          ...existing,
          result: outcome,
          pnl,
          exit_price: exitPrice,
          result_telegram_sent: true,
        };
        this.signals[sigIndex] = updated;
        resolvedSignals.push(updated);
      }
      this.pendingSignals = stillPending;

      // 2. Enforce Stop Win / Stop Loss strictly when Auto-Trade is active
      if (this.autoTrade) {
        const limitHit = checkRiskLimits(this.sessionPnl, this.stopWin, this.stopLoss);
        if (limitHit) {
          this.monitoring = false;
          this.stopReason =
            limitHit === 'STOP_WIN'
              ? `Stop Win diário atingido (+$${this.sessionPnl.toFixed(2)} >= $${this.stopWin.toFixed(2)}). Robô pausado automaticamente.`
              : `Stop Loss diário atingido (-$${Math.abs(this.sessionPnl).toFixed(2)} <= -$${this.stopLoss.toFixed(2)}). Robô pausado automaticamente.`;
          stopAlert = this.stopReason;
        }
      }

      // 3. Evaluate OPEN slots strictly on COMPLETE CANDLE CLOSE (no pre-close trigger window!)
      if (this.monitoring) {
        for (const slot of this.slots) {
          if (!slot.marketOpen) continue;
          const lastCandle = slot.candles[slot.candles.length - 1];
          if (!lastCandle) continue;

          const fired = this.evaluateSlotSignal(slot, nowMs, nowSec);
          if (fired) {
            newSignals.push(fired);
          }
        }
      }
    }

    const primary = this.slots[0];
    const monitors: MonitorSlotStatus[] = this.slots.map((slot) => ({
      id: slot.id,
      asset: slot.asset,
      timeframe: slot.timeframe,
      strategy: slot.strategy,
      script_name: slot.strategy === 'quadcode_script' ? slot.scriptName : undefined,
      monitoring: this.monitoring && slot.marketOpen,
      market_open: slot.marketOpen,
      market_status: slot.marketOpen ? 'OPEN' : 'CLOSED',
      candle_count: slot.candles.length,
      closed_candle_count: slot.closedCandleCount,
      last_candle: slot.candles[slot.candles.length - 1],
      candles: slot.candles.slice(-CHART_WINDOW_BARS),
      plots: slot.plots,
      shapes: slot.shapes,
      conditions_summary: slot.conditionsSummary,
      last_signal: slot.lastSignal,
      last_pattern: slot.lastPattern,
      seconds_to_close: slot.marketOpen ? slot.secondsToClose : undefined,
      error: slot.error,
    }));

    return {
      status: {
        connected: this.connected,
        monitoring: this.monitoring,
        asset: primary?.asset ?? '',
        timeframe: primary?.timeframe ?? 60,
        last_candle: primary?.candles[primary.candles.length - 1],
        candles: primary?.candles.slice(-CHART_WINDOW_BARS) ?? [],
        monitors,
        account_mode: this.accountMode,
        balance: roundTo(this.balances[this.accountMode], 2),
        session_pnl: roundTo(this.sessionPnl, 2),
        wins: this.wins,
        losses: this.losses,
        ties: this.ties,
        auto_trade: this.autoTrade,
        stop_reason: this.stopReason,
        seconds_to_close: primary?.marketOpen ? primary.secondsToClose : undefined,
      },
      newSignal: newSignals[0] ?? null,
      newSignals,
      resolvedSignals,
      stopAlert,
    };
  }

  public getSignals(): SignalItem[] {
    return [...this.signals];
  }

  public updateSignalTelegramStatus(
    signalId: string,
    sent: boolean,
    error: string | null = null,
    isResult = false,
  ): void {
    this.signals = this.signals.map((sig) => {
      if (sig.id !== signalId) return sig;
      if (isResult) {
        return { ...sig, result_telegram_sent: sent };
      }
      return { ...sig, telegram_sent: sent, telegram_error: error };
    });
  }

  public getCandles(slotId?: string): Candle[] {
    const slot = slotId ? this.slots.find((s) => s.id === slotId) : this.slots[0];
    return slot ? slot.candles.slice(-CHART_WINDOW_BARS) : [];
  }

  public clearSignals(): void {
    this.signals = [];
    this.pendingSignals = [];
    this.wins = 0;
    this.losses = 0;
    this.ties = 0;
    this.sessionPnl = 0;
    this.stopReason = null;
  }

  private refreshSlotPlots(slot: SimSlotState, nowSec: number): void {
    const { closedCandles, closedCount } = splitClosedAndFormingCandles(slot.candles, nowSec);
    slot.closedCandleCount = closedCount;
    const formingPad = Math.max(0, slot.candles.length - closedCandles.length);

    if (slot.strategy === 'sma100_macd_rsi') {
      const res = evaluateSma100MacdRsiStrategy(closedCandles);
      const alignedPlots = res.plots.map((pl) => ({
        ...pl,
        values:
          formingPad > 0
            ? [...pl.values, ...new Array<number | null>(formingPad).fill(null)]
            : pl.values,
      }));
      slot.plots = slicePlots(alignedPlots, CHART_WINDOW_BARS);
      slot.shapes = sliceShapesToWindow(
        res.shapes,
        slot.candles.length,
        CHART_WINDOW_BARS,
        slot.candles,
      );
      slot.conditionsSummary = res.conditionsSummary;
    } else if (slot.strategy === 'consecutive_candles') {
      const consShapes = evaluateConsecutiveStrategyShapes(
        closedCandles,
        slot.consecutiveThreshold,
      );
      slot.shapes = sliceShapesToWindow(
        consShapes,
        slot.candles.length,
        CHART_WINDOW_BARS,
        slot.candles,
      );
      slot.conditionsSummary = buildConsecutiveConditionsSummary(
        closedCandles,
        slot.consecutiveThreshold,
      );
    } else if (slot.strategy === 'quadcode_script' && slot.scriptCode) {
      const evalRes = evaluateStrategyScript(slot.scriptCode, slot.candles, {
        closedBarCount: closedCount,
      });
      if (evalRes.ok) {
        slot.plots = slicePlots(evalRes.plots, CHART_WINDOW_BARS);
        slot.shapes = sliceShapesToWindow(
          evalRes.shapes,
          slot.candles.length,
          CHART_WINDOW_BARS,
          slot.candles,
        );
        slot.conditionsSummary = evalRes.conditionsSummary ?? null;
        slot.lastPattern = evalRes.summary.latestPattern;
        slot.scriptName = evalRes.shortName || evalRes.instrumentName || slot.scriptName;
        if (slot.marketOpen) slot.error = null;
      } else {
        slot.error = evalRes.error || 'Erro ao interpretar script JavaScript.';
      }
    }
  }

  private mutateFormingCandle(slot: SimSlotState): Candle {
    const decimals = getAssetDecimals(slot.asset);
    // Scale per-second micro-tick inversely with sqrt(timeframe) so M5/M15 candles have realistic volatility over 5m/15m
    const tfScale = Math.sqrt(60 / Math.max(60, slot.timeframe));
    const tickStep = getStepSize(slot.asset) * 0.14 * tfScale;
    const last = slot.candles[slot.candles.length - 1];

    const followsBias = this.rng() < 0.56;
    const dirSign = followsBias ? slot.trendBias : -slot.trendBias;
    const delta = dirSign * (0.15 + this.rng() * 0.85) * tickStep;
    const close = roundTo(Math.max(0.00001, last.close + delta), decimals);
    const high = roundTo(Math.max(last.high, close), decimals);
    const low = roundTo(Math.min(last.low, close), decimals);
    slot.currentPrice = close;

    return {
      ...last,
      close,
      high,
      low,
      volume: (last.volume ?? 100) + Math.round(1 + this.rng() * 4),
    };
  }

  private openNextStandardCandle(slot: SimSlotState, alignedCloseSec: number): Candle {
    const decimals = getAssetDecimals(slot.asset);
    const step = getStepSize(slot.asset) * 0.12;

    if (slot.trendCandlesLeft <= 0) {
      slot.trendBias = this.rng() >= 0.5 ? 1 : -1;
      slot.trendCandlesLeft =
        slot.strategy === 'quadcode_script' || slot.strategy === 'sma100_macd_rsi'
          ? 5 + Math.floor(this.rng() * 6)
          : Math.max(2, slot.consecutiveThreshold) + Math.floor(this.rng() * 2);
    }
    slot.trendCandlesLeft -= 1;

    const open = roundTo(slot.currentPrice, decimals);
    const initialMove = (this.rng() >= 0.5 ? 1 : -1) * step * (0.2 + this.rng() * 0.5);
    const close = roundTo(Math.max(0.00001, open + initialMove), decimals);
    const high = roundTo(Math.max(open, close), decimals);
    const low = roundTo(Math.min(open, close), decimals);
    slot.currentPrice = close;

    return {
      open,
      close,
      high,
      low,
      volume: Math.round(5 + this.rng() * 15),
      to: alignedCloseSec,
    };
  }

  private evaluateSlotSignal(
    slot: SimSlotState,
    nowMs: number,
    nowSec: number,
  ): SignalItem | null {
    const { closedCandles, closedCount } = splitClosedAndFormingCandles(slot.candles, nowSec);
    slot.closedCandleCount = closedCount;
    if (closedCount === 0) return null;

    const lastClosed = closedCandles[closedCount - 1];
    const closedSig = `${slot.candles.length}:${closedCount}:${lastClosed.to}:${lastClosed.close}`;
    if (slot.lastEvaluatedSignature === closedSig) {
      return null;
    }

    let direction: SignalDirection | null = null;
    let sourceLabel = 'Velas Consecutivas';
    let dedupeBarTo = lastClosed.to;
    const formingPad = Math.max(0, slot.candles.length - closedCount);

    if (slot.strategy === 'quadcode_script') {
      if (!slot.scriptCode) {
        slot.error = 'Nenhum script QuadCode selecionado neste ativo.';
        return null;
      }

      const evalRes = evaluateStrategyScript(slot.scriptCode, slot.candles, {
        closedBarCount: closedCount,
      });
      slot.lastEvaluatedSignature = closedSig;
      if (!evalRes.ok) {
        slot.error = evalRes.error || 'Erro ao executar script JavaScript.';
        return null;
      }

      slot.error = null;
      slot.plots = slicePlots(evalRes.plots, CHART_WINDOW_BARS);
      slot.shapes = sliceShapesToWindow(
        evalRes.shapes,
        slot.candles.length,
        CHART_WINDOW_BARS,
        slot.candles,
      );
      slot.conditionsSummary = evalRes.conditionsSummary ?? null;
      slot.lastPattern = evalRes.summary.latestPattern;
      sourceLabel = evalRes.shortName || evalRes.instrumentName || slot.scriptName;

      const match = extractLiveScriptSignal(evalRes, slot.candles, closedCount);
      if (match) {
        direction = match.direction;
        dedupeBarTo = match.signalBarTo;
      }
    } else if (slot.strategy === 'sma100_macd_rsi') {
      sourceLabel = 'SMA 100 + MACD + RSI';
      const smaEval = evaluateSma100MacdRsiStrategy(closedCandles);
      slot.lastEvaluatedSignature = closedSig;
      const alignedPlots = smaEval.plots.map((pl) => ({
        ...pl,
        values:
          formingPad > 0
            ? [...pl.values, ...new Array<number | null>(formingPad).fill(null)]
            : pl.values,
      }));
      slot.plots = slicePlots(alignedPlots, CHART_WINDOW_BARS);
      slot.shapes = sliceShapesToWindow(
        smaEval.shapes,
        slot.candles.length,
        CHART_WINDOW_BARS,
        slot.candles,
      );
      slot.conditionsSummary = smaEval.conditionsSummary;
      direction = smaEval.direction;
    } else if (slot.strategy === 'consecutive_candles') {
      sourceLabel = `Velas (${slot.consecutiveThreshold}x)`;
      const consShapes = evaluateConsecutiveStrategyShapes(
        closedCandles,
        slot.consecutiveThreshold,
      );
      slot.lastEvaluatedSignature = closedSig;
      slot.shapes = sliceShapesToWindow(
        consShapes,
        slot.candles.length,
        CHART_WINDOW_BARS,
        slot.candles,
      );
      slot.conditionsSummary = buildConsecutiveConditionsSummary(
        closedCandles,
        slot.consecutiveThreshold,
      );
      direction = evaluateConsecutiveStrategy(closedCandles, slot.consecutiveThreshold);
      if (direction) {
        slot.trendBias = direction === 'CALL' ? 1 : -1;
        slot.trendCandlesLeft = 2;
      }
    } else {
      slot.lastEvaluatedSignature = closedSig;
      sourceLabel = 'Personalizada';
      const body = Math.abs(lastClosed.close - lastClosed.open);
      const range = Math.max(1e-9, lastClosed.high - lastClosed.low);
      if (body / range >= 0.55) {
        direction = lastClosed.close > lastClosed.open ? 'CALL' : 'PUT';
      }
    }

    if (!direction || dedupeBarTo <= slot.lastSignalBarTo) {
      return null;
    }

    slot.lastSignalBarTo = dedupeBarTo;
    slot.lastSignal = direction;
    this.signalCounter += 1;
    const telegramSent = this.telegramConfigured ? true : this.signalCounter % 6 !== 0;

    // Action expiration is ALWAYS synced 1:1 to the candle timeframe (M1=1m, M5=5m, M15=15m)
    const slotExpirationMin = getExpirationMinutesForTimeframe(slot.timeframe);

    // Strict Auto-Trade gate: NEVER execute order if autoTrade is false or risk limits are hit
    const riskHit = this.autoTrade
      ? checkRiskLimits(this.sessionPnl, this.stopWin, this.stopLoss)
      : null;
    const shouldExecuteOrder = this.autoTrade && !riskHit;
    const orderId = shouldExecuteOrder
      ? `SIM-${this.marketType === 'digital' ? 'DIG' : 'BIN'}-${++this.orderCounter}`
      : null;

    const signal: SignalItem = {
      id: `sim-${nowMs}-${this.signalCounter}`,
      timestamp: new Date(nowMs).toISOString(),
      asset: slot.asset,
      timeframe: slot.timeframe,
      direction,
      price: lastClosed.close,
      telegram_sent: telegramSent,
      source: sourceLabel,
      order_id: orderId,
      order_executed: shouldExecuteOrder,
      result: 'PENDING',
      pnl: null,
      result_telegram_sent: false,
      trigger_seconds_left: 0,
      account_mode: this.accountMode,
      market_type: shouldExecuteOrder ? this.marketType : undefined,
      expiration: slotExpirationMin,
      entry_candle_to: lastClosed.to,
    };

    this.signals = [signal, ...this.signals].slice(0, 150);
    // Resolves strictly when the next action candle completes (`lastClosed.to + slot.timeframe`)
    this.pendingSignals.push({
      signalId: signal.id,
      slotId: slot.id,
      resolveAtSec: lastClosed.to + slot.timeframe,
      amount: this.amount,
      orderExecuted: shouldExecuteOrder,
    });

    return signal;
  }

  public getAvailableAssets(nowMs: number = Date.now()): AvailableAssetsResponse {
    const assets = buildSimulatedAssetCatalog(isSimulatedMarketOpen, nowMs);
    const top10 = selectTop10VolatileBestRated(assets, MAX_MONITOR_SLOTS);
    const openCount = assets.filter((a) => a.is_open).length;
    return {
      ok: true,
      assets,
      top10,
      total_count: assets.length,
      open_count: openCount,
    };
  }
}
