import {
  ASSET_METADATA_BY_SYMBOL,
  classifyAssetCategory,
  computeAssetCompositeScore,
  isOtcSymbol,
  mergeOtcCatalogWithUniverse,
} from '../core/assetCatalog.ts';
import { extractLiveScriptSignal } from '../core/quadcodeEngine.ts';
import { evaluateStrategyScript } from '../core/jsScriptEngine.ts';
import {
  buildConsecutiveConditionsSummary,
  checkRiskLimits,
  evaluateConsecutiveStrategy,
  evaluateConsecutiveStrategyShapes,
  evaluateSignalOutcome,
  evaluateSma100MacdRsiStrategy,
  formatPrice,
  formatSignedCurrency,
  formatTimeframeShort,
  getExpirationMinutesForTimeframe,
  getSecondsToCandleClose,
  sliceShapesToWindow,
  splitClosedAndFormingCandles,
} from '../core/strategy.ts';
import {
  MAX_MONITOR_SLOTS,
  type AccountBalanceResponse,
  type AccountMode,
  type AccountModeResponse,
  type AssetCategory,
  type AvailableAssetItem,
  type Candle,
  type ClosedCandleConditionsSummary,
  type ConnectResponse,
  type MarketType,
  type MonitorSlotPayload,
  type MonitorSlotStatus,
  type ScriptPlotLine,
  type ScriptShapeEvent,
  type SignalDirection,
  type SignalItem,
  type StatusResponse,
  type StrategyType,
  type TradeExecuteRequest,
  type TradeExecuteResponse,
} from '../types.ts';

const IQ_AUTH_URL = 'https://auth.iqoption.com/api/v2/login';
const IQ_VERIFY_2FA_URL = 'https://auth.iqoption.com/api/v2/verify/2fa';
const IQ_WS_URL = 'wss://iqoption.com/echo/websocket';
const TELEGRAM_API_BASE = 'https://api.telegram.org';

const CHART_WINDOW_BARS = 60;
const MAX_SLOT_HISTORY_SCRIPT = 320;
const MAX_SLOT_HISTORY_BASIC = 150;
const WS_KEEPALIVE_MS = 20_000;
const EVAL_TICK_MS = 1000;
const MAX_RECONNECT_ATTEMPTS = 5;
const DEFAULT_PAYOUT_RATE = 0.85;

export const STANDARD_IQ_ACTIVES: Record<string, number> = {
  EURUSD: 1,
  EURGBP: 2,
  GBPJPY: 3,
  EURJPY: 4,
  GBPUSD: 5,
  USDJPY: 6,
  AUDCAD: 7,
  NZDUSD: 8,
  USDRUB: 10,
  USDCHF: 72,
  'EURUSD-OTC': 76,
  'EURGBP-OTC': 77,
  'USDCHF-OTC': 78,
  'EURJPY-OTC': 79,
  'NZDUSD-OTC': 80,
  'GBPUSD-OTC': 81,
  'GBPJPY-OTC': 84,
  'USDJPY-OTC': 85,
  'AUDCAD-OTC': 86,
  AUDUSD: 99,
  USDCAD: 100,
  AUDJPY: 101,
  GBPCAD: 102,
  GBPCHF: 103,
  GBPAUD: 104,
  EURCAD: 105,
  CHFJPY: 106,
  CADCHF: 107,
  EURAUD: 108,
  USDNOK: 168,
  EURNZD: 212,
  BTCUSD: 816,
  ETHUSD: 818,
  XAUUSD: 1945,
};

interface RawIqCandle {
  open: number;
  close: number;
  max?: number;
  min?: number;
  high?: number;
  low?: number;
  volume?: number;
  to: number;
  from?: number;
}

export interface AutoTradeOptions {
  auto_trade?: boolean;
  market_type?: MarketType;
  amount?: number;
  expiration?: number;
  stop_win?: number;
  stop_loss?: number;
}

export function normalizeIqCandle(raw: RawIqCandle): Candle {
  const high =
    typeof raw.max === 'number'
      ? raw.max
      : typeof raw.high === 'number'
        ? raw.high
        : Math.max(raw.open, raw.close);
  const low =
    typeof raw.min === 'number'
      ? raw.min
      : typeof raw.low === 'number'
        ? raw.low
        : Math.min(raw.open, raw.close);
  const rawTo = Number(raw.to);
  const toSec = rawTo > 1e12 ? Math.floor(rawTo / 1000) : Math.floor(rawTo);
  const candle: Candle = {
    open: Number(raw.open),
    close: Number(raw.close),
    high: Number(high),
    low: Number(low),
    to: toSec,
  };
  if (typeof raw.volume === 'number' && Number.isFinite(raw.volume)) {
    candle.volume = raw.volume;
  }
  return candle;
}

/**
 * Computes bounded clock offset (serverMs - localNowMs) from IQ Option `timeSync` messages.
 * Protects countdowns and candle freshness against local/container clock skew.
 */
export function computeServerClockOffsetMs(
  serverTsRaw: unknown,
  localNowMs: number = Date.now(),
): number | null {
  const num = typeof serverTsRaw === 'number' ? serverTsRaw : Number(serverTsRaw);
  if (!Number.isFinite(num) || num <= 0) return null;
  const serverMs = num < 1e12 ? num * 1000 : num;
  const offset = serverMs - localNowMs;
  // Ignore obviously corrupted timestamps (> 1 hour skew)
  if (Math.abs(offset) > 3_600_000) return null;
  return offset;
}

/**
 * Chronologically merges a live incoming candle into a slot's candle history without ever
 * breaking monotonic timestamp order or duplicating bars.
 */
export function mergeLiveCandle(
  candles: Candle[],
  incoming: Candle,
  maxHistory: number,
): Candle[] {
  if (candles.length === 0) {
    return [incoming];
  }
  const prevLast = candles[candles.length - 1];
  if (incoming.to === prevLast.to) {
    return [...candles.slice(0, -1), incoming];
  }
  if (incoming.to > prevLast.to) {
    return [...candles.slice(-(maxHistory - 1)), incoming];
  }
  // Out-of-order older tick: update in-place only if exact bar exists; never append backwards
  const matchIdx = candles.findIndex((c) => c.to === incoming.to);
  if (matchIdx >= 0) {
    const copy = [...candles];
    copy[matchIdx] = incoming;
    return copy;
  }
  return candles;
}

export interface IqCatalogEntry {
  id: number;
  symbol: string;
  name?: string;
  category: AssetCategory;
  enabled: boolean;
  isSuspended: boolean;
  markets: string[];
  schedule: Array<[number, number]>;
  payout?: number;
  volatility?: number;
  popularity?: number;
}

export interface IqTopAssetMetrics {
  activeId?: number;
  symbol?: string;
  volatility?: number;
  payout?: number;
  popularity?: number;
}

const CLOSED_MARKET_MSG =
  'Mercado fechado na IQ Option no momento — gráfico pausado e nenhum sinal ou ordem será disparado até a abertura.';

function cleanIqAssetSymbol(rawName: string): string {
  return rawName
    .replace(/^front\./i, '')
    .replace(/\s+/g, '')
    .trim()
    .toUpperCase();
}

export function isIqActiveOpenAt(entry: IqCatalogEntry, nowSec: number): boolean {
  if (!entry.enabled || entry.isSuspended) {
    return false;
  }
  if (entry.schedule.length > 0) {
    return entry.schedule.some(([openTs, closeTs]) => nowSec >= openTs && nowSec < closeTs);
  }
  return true;
}

export function isCandleFeedFresh(
  lastCandleToSec: number | undefined,
  timeframeSec: number,
  nowSec: number,
  hasRecentLiveTick: boolean,
  catalogConfirmedOpen = false,
): boolean {
  if (!lastCandleToSec || !Number.isFinite(lastCandleToSec)) return false;
  const maxLagSec = catalogConfirmedOpen
    ? Math.max(300, timeframeSec * 3)
    : Math.max(150, timeframeSec * 2);
  const lagSec = nowSec - lastCandleToSec;
  if (hasRecentLiveTick && lagSec <= maxLagSec) return true;
  return lagSec <= maxLagSec && lagSec >= -timeframeSec * 2;
}

function mergeCatalogEntry(
  catalog: Map<string, IqCatalogEntry>,
  incoming: IqCatalogEntry,
): void {
  const existing = catalog.get(incoming.symbol);
  if (!existing) {
    catalog.set(incoming.symbol, { ...incoming, markets: [...incoming.markets] });
    return;
  }

  for (const mk of incoming.markets) {
    if (!existing.markets.includes(mk)) {
      existing.markets.push(mk);
    }
  }
  if (!existing.name && incoming.name) {
    existing.name = incoming.name;
  }
  if (incoming.category !== 'other' && existing.category === 'other') {
    existing.category = incoming.category;
  }
  if (
    typeof incoming.payout === 'number' &&
    (existing.payout === undefined || incoming.payout > existing.payout)
  ) {
    existing.payout = incoming.payout;
  }
  if (
    typeof incoming.volatility === 'number' &&
    (existing.volatility === undefined || incoming.volatility > existing.volatility)
  ) {
    existing.volatility = incoming.volatility;
  }
  if (
    typeof incoming.popularity === 'number' &&
    (existing.popularity === undefined || incoming.popularity > existing.popularity)
  ) {
    existing.popularity = incoming.popularity;
  }

  // Keep asset open if ANY tradable market section reports it enabled & not suspended
  const existingTradable = existing.enabled && !existing.isSuspended;
  const nextTradable = incoming.enabled && !incoming.isSuspended;
  if (!existingTradable && nextTradable) {
    existing.enabled = true;
    existing.isSuspended = false;
    if (incoming.id > 0) existing.id = incoming.id;
    if (incoming.schedule.length > 0) existing.schedule = incoming.schedule;
  } else if (existing.schedule.length === 0 && incoming.schedule.length > 0) {
    existing.schedule = incoming.schedule;
  }
}

function parseScheduleArray(raw: unknown): Array<[number, number]> {
  const schedule: Array<[number, number]> = [];
  if (!Array.isArray(raw)) return schedule;
  for (const pair of raw) {
    if (
      Array.isArray(pair) &&
      pair.length >= 2 &&
      typeof pair[0] === 'number' &&
      typeof pair[1] === 'number' &&
      pair[1] > pair[0]
    ) {
      schedule.push([pair[0], pair[1]]);
    } else if (pair && typeof pair === 'object') {
      const obj = pair as { open?: unknown; close?: unknown };
      if (typeof obj.open === 'number' && typeof obj.close === 'number' && obj.close > obj.open) {
        schedule.push([obj.open, obj.close]);
      }
    }
  }
  return schedule;
}

/**
 * Parses ALL market sections inside IQ Option's `initialization-data` payload
 * (binary, turbo, digital, cfd/stocks, forex, crypto, commodity, index, etf, etc.)
 * without discarding any asset class.
 */
export function parseInitializationActives(msg: unknown): Map<string, IqCatalogEntry> {
  const catalog = new Map<string, IqCatalogEntry>();
  if (!msg || typeof msg !== 'object') return catalog;

  const sections = msg as Record<string, unknown>;

  for (const [marketKey, sectionVal] of Object.entries(sections)) {
    if (!sectionVal || typeof sectionVal !== 'object') continue;
    const actives = (sectionVal as { actives?: unknown }).actives;
    if (!actives || typeof actives !== 'object') continue;

    for (const [idStr, rawInfo] of Object.entries(actives as Record<string, unknown>)) {
      if (!rawInfo || typeof rawInfo !== 'object') continue;
      const info = rawInfo as {
        id?: number;
        name?: string;
        ticker?: string;
        description?: string;
        enabled?: boolean;
        is_suspended?: boolean;
        schedule?: unknown;
        option?: { profit?: { commission?: number } };
      };

      const nameCandidate =
        typeof info.name === 'string' && info.name.trim() ? cleanIqAssetSymbol(info.name) : '';
      const tickerCandidate =
        typeof info.ticker === 'string' && info.ticker.trim() ? cleanIqAssetSymbol(info.ticker) : '';
      const cleanName =
        (nameCandidate && isOtcSymbol(nameCandidate) ? nameCandidate : '') ||
        (tickerCandidate && isOtcSymbol(tickerCandidate) ? tickerCandidate : '') ||
        tickerCandidate ||
        nameCandidate;
      const numericId = Number(info.id ?? idStr);
      if (!cleanName || Number.isNaN(numericId) || numericId <= 0) continue;

      const enabled = info.enabled !== false;
      const isSuspended = Boolean(info.is_suspended);
      const schedule = parseScheduleArray(info.schedule);
      const commission = info.option?.profit?.commission;
      const payout =
        typeof commission === 'number' && Number.isFinite(commission) && commission >= 0 && commission < 100
          ? Math.round(100 - commission)
          : undefined;
      const meta = ASSET_METADATA_BY_SYMBOL.get(cleanName);
      const displayName =
        (typeof info.description === 'string' && info.description.trim()) ||
        meta?.name ||
        undefined;

      mergeCatalogEntry(catalog, {
        id: numericId,
        symbol: cleanName,
        name: displayName,
        category: classifyAssetCategory(cleanName, [marketKey]),
        enabled,
        isSuspended,
        markets: [marketKey],
        schedule,
        payout,
      });
    }
  }

  return catalog;
}

/**
 * Parses IQ Option's `digital-option-instruments.get-underlying-list` payload so ALL digital
 * options (including OTC and extra pairs not listed in binary/turbo) are captured.
 */
export function parseDigitalUnderlyings(msg: unknown): Map<string, IqCatalogEntry> {
  const catalog = new Map<string, IqCatalogEntry>();
  if (!msg || typeof msg !== 'object') return catalog;

  const list = (msg as { underlying?: unknown }).underlying;
  if (!Array.isArray(list)) return catalog;

  for (const rawItem of list) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as {
      active_id?: number;
      name?: string;
      is_suspended?: boolean;
      schedule?: unknown;
    };
    const cleanName = typeof item.name === 'string' ? cleanIqAssetSymbol(item.name) : '';
    const numericId = Number(item.active_id);
    if (!cleanName || Number.isNaN(numericId) || numericId <= 0) continue;

    const meta = ASSET_METADATA_BY_SYMBOL.get(cleanName);
    mergeCatalogEntry(catalog, {
      id: numericId,
      symbol: cleanName,
      name: meta?.name,
      category: classifyAssetCategory(cleanName, ['digital']),
      enabled: true,
      isSuspended: Boolean(item.is_suspended),
      markets: ['digital'],
      schedule: parseScheduleArray(item.schedule),
    });
  }

  return catalog;
}

/**
 * Parses IQ Option's `get-instruments` payload (cfd stocks, forex, crypto, etc.) so ALL stocks
 * and tradable instruments appear in the catalog without omission.
 */
export function parseInstrumentsPayload(
  msg: unknown,
  marketKey: string,
): Map<string, IqCatalogEntry> {
  const catalog = new Map<string, IqCatalogEntry>();
  if (!msg || typeof msg !== 'object') return catalog;

  const list = (msg as { instruments?: unknown }).instruments;
  if (!Array.isArray(list)) return catalog;

  for (const rawItem of list) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as {
      active_id?: number;
      id?: string;
      ticker?: string;
      name?: string;
      is_suspended?: boolean;
      schedule?: unknown;
    };
    const idCandidate =
      typeof item.id === 'string' && item.id.trim() ? cleanIqAssetSymbol(item.id) : '';
    const nameCandidate =
      typeof item.name === 'string' && item.name.trim() ? cleanIqAssetSymbol(item.name) : '';
    const tickerCandidate =
      typeof item.ticker === 'string' && item.ticker.trim() ? cleanIqAssetSymbol(item.ticker) : '';
    const cleanName =
      (idCandidate && isOtcSymbol(idCandidate) ? idCandidate : '') ||
      (nameCandidate && isOtcSymbol(nameCandidate) ? nameCandidate : '') ||
      (tickerCandidate && isOtcSymbol(tickerCandidate) ? tickerCandidate : '') ||
      tickerCandidate ||
      idCandidate ||
      nameCandidate;
    const numericId = Number(item.active_id);
    if (!cleanName || Number.isNaN(numericId) || numericId <= 0) continue;

    const meta = ASSET_METADATA_BY_SYMBOL.get(cleanName);
    mergeCatalogEntry(catalog, {
      id: numericId,
      symbol: cleanName,
      name: (typeof item.name === 'string' && item.name.trim()) || meta?.name,
      category: classifyAssetCategory(cleanName, [marketKey]),
      enabled: true,
      isSuspended: Boolean(item.is_suspended),
      markets: [marketKey],
      schedule: parseScheduleArray(item.schedule),
    });
  }

  return catalog;
}

/**
 * Parses IQ Option's `get-top-assets` / `top-assets-updated` response containing real
 * server-side volatility, payout (`cur_profit`), and popularity/volume ratings.
 */
export function parseTopAssetsPayload(msg: unknown): IqTopAssetMetrics[] {
  if (!msg || typeof msg !== 'object') return [];
  const data = (msg as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];

  const parsed: IqTopAssetMetrics[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as {
      active_id?: number;
      name?: string;
      volatility?: { value?: number } | number;
      cur_profit?: { value?: number } | number;
      popularity?: { value?: number } | number;
      diff_1h?: { value?: number } | number;
      diff_24h?: { value?: number } | number;
      volume?: { value?: number } | number;
    };

    const extractNum = (field: { value?: number } | number | undefined): number | undefined => {
      if (typeof field === 'number' && Number.isFinite(field)) return field;
      if (field && typeof field === 'object' && typeof field.value === 'number' && Number.isFinite(field.value)) {
        return field.value;
      }
      return undefined;
    };

    const rawVol = extractNum(row.volatility);
    const rawDiff1h = extractNum(row.diff_1h);
    const rawDiff24h = extractNum(row.diff_24h);
    const rawProfit = extractNum(row.cur_profit);
    const rawPop = extractNum(row.popularity);
    const rawVolume = extractNum(row.volume);

    let volatility: number | undefined;
    if (rawVol !== undefined && rawVol > 0) {
      // IQ Option volatility is often a percentage (e.g. 0.05..2.5) or 0..100 index
      volatility = rawVol <= 5 ? Math.min(99, Math.round(rawVol * 45 + 35)) : Math.min(99, Math.round(rawVol));
    } else if (rawDiff1h !== undefined || rawDiff24h !== undefined) {
      const swing = Math.max(Math.abs(rawDiff1h ?? 0) * 3, Math.abs(rawDiff24h ?? 0));
      volatility = Math.min(99, Math.max(20, Math.round(40 + swing * 12)));
    }

    const payout =
      rawProfit !== undefined && rawProfit > 0
        ? Math.min(99, Math.round(rawProfit <= 1 ? rawProfit * 100 : rawProfit))
        : undefined;

    let popularity: number | undefined;
    if (rawPop !== undefined && rawPop > 0) {
      popularity = Math.min(99, Math.round(rawPop <= 1 ? rawPop * 100 : rawPop));
    } else if (rawVolume !== undefined && rawVolume > 0) {
      popularity = Math.min(99, Math.max(30, Math.round(Math.log10(rawVolume + 10) * 18)));
    }

    parsed.push({
      activeId: typeof row.active_id === 'number' ? row.active_id : undefined,
      symbol: typeof row.name === 'string' ? cleanIqAssetSymbol(row.name) : undefined,
      volatility,
      payout,
      popularity,
    });
  }

  return parsed;
}

export function resolveIqActiveId(
  asset: string,
  dynamicMap: Record<string, number> = {},
): number | null {
  const normalized = asset.trim().toUpperCase();
  if (!normalized) return null;
  if (dynamicMap[normalized] !== undefined) return dynamicMap[normalized];
  if (STANDARD_IQ_ACTIVES[normalized] !== undefined) return STANDARD_IQ_ACTIVES[normalized];
  const numeric = Number.parseInt(normalized, 10);
  if (!Number.isNaN(numeric) && String(numeric) === normalized && numeric > 0) {
    return numeric;
  }
  return null;
}

export function isValidTelegramToken(token: string): boolean {
  return /^\d{5,15}:[A-Za-z0-9_-]{20,100}$/.test(token.trim());
}

export function formatTelegramSignalMessage(signal: SignalItem): string {
  const emoji = signal.direction === 'CALL' ? '🟢' : '🔴';
  const tf = formatTimeframeShort(signal.timeframe);
  const priceStr = formatPrice(signal.price, signal.asset);
  const timeStr = new Date(signal.timestamp).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const lines = [
    `${emoji} SINAL ${signal.direction} — ${signal.asset}`,
    `• Timeframe: ${tf} (${signal.timeframe}s)`,
    `• Preço (vela fechada): ${priceStr}`,
    `• Horário: ${timeStr} (fechamento da vela)`,
  ];
  if (signal.source) {
    lines.push(`• Estratégia/Script: ${signal.source}`);
  }
  const accountLabel = signal.account_mode === 'REAL' ? 'CONTA REAL' : 'CONTA PRACTICE';
  if (signal.order_executed && signal.order_id) {
    lines.push(
      `• Auto-Trade: ORDEM ${signal.order_id} (${
        signal.market_type === 'digital' ? 'Digital' : 'Binária'
      }, ${signal.expiration ?? 1}m) · ${accountLabel}`,
    );
  } else {
    lines.push(`• Modo: Somente Sinal (${accountLabel})`);
  }
  return lines.join('\n');
}

export function formatTelegramResultMessage(
  signal: SignalItem,
  scoreboard: { wins: number; losses: number; ties: number; sessionPnl: number },
): string {
  const icon =
    signal.result === 'WIN' ? '✅ WIN' : signal.result === 'LOSS' ? '❌ LOSS' : '⚪ EMPATE';
  const lines = [
    `${icon} — ${signal.asset} (${signal.direction})`,
    `• Entrada: ${formatPrice(signal.price, signal.asset)} → Saída: ${formatPrice(
      signal.exit_price ?? signal.price,
      signal.asset,
    )}`,
  ];
  if (signal.order_executed && signal.order_id) {
    lines.push(
      `• Ordem: ${signal.order_id} | Resultado: ${formatSignedCurrency(signal.pnl ?? 0)}`,
    );
  }
  lines.push(
    `• Placar Sessão: ${scoreboard.wins}W / ${scoreboard.losses}L${
      scoreboard.ties > 0 ? ` / ${scoreboard.ties}E` : ''
    } | P&L: ${formatSignedCurrency(scoreboard.sessionPnl)}`,
  );
  return lines.join('\n');
}

function slicePlots(plots: ScriptPlotLine[], limit: number): ScriptPlotLine[] {
  return plots.map((plot) => ({
    ...plot,
    values: plot.values.slice(-limit),
  }));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface DetectedTelegramChat {
  chat_id: string;
  title: string;
  type: string;
}

export async function detectTelegramChats(token: string): Promise<{
  botUsername: string;
  botName: string;
  chats: DetectedTelegramChat[];
}> {
  const cleanToken = token.trim();
  if (!isValidTelegramToken(cleanToken)) {
    throw new Error('Formato de Bot Token inválido. Use o token gerado pelo @BotFather.');
  }

  const meRes = await fetch(`${TELEGRAM_API_BASE}/bot${cleanToken}/getMe`, {
    signal: AbortSignal.timeout(8000),
  });
  const meJson = (await meRes.json()) as {
    ok: boolean;
    description?: string;
    result?: { username?: string; first_name?: string };
  };

  if (!meJson.ok || !meJson.result) {
    throw new Error(meJson.description || 'Token do bot Telegram inválido ou revogado.');
  }

  const updatesRes = await fetch(`${TELEGRAM_API_BASE}/bot${cleanToken}/getUpdates`, {
    signal: AbortSignal.timeout(8000),
  });
  const updatesJson = (await updatesRes.json()) as {
    ok: boolean;
    description?: string;
    result?: Array<{
      message?: {
        chat?: { id: number; first_name?: string; title?: string; username?: string; type?: string };
      };
      edited_message?: {
        chat?: { id: number; first_name?: string; title?: string; username?: string; type?: string };
      };
      channel_post?: {
        chat?: { id: number; first_name?: string; title?: string; username?: string; type?: string };
      };
      edited_channel_post?: {
        chat?: { id: number; first_name?: string; title?: string; username?: string; type?: string };
      };
      my_chat_member?: {
        chat?: { id: number; first_name?: string; title?: string; username?: string; type?: string };
      };
      chat_member?: {
        chat?: { id: number; first_name?: string; title?: string; username?: string; type?: string };
      };
      callback_query?: {
        message?: {
          chat?: { id: number; first_name?: string; title?: string; username?: string; type?: string };
        };
      };
    }>;
  };

  if (!updatesJson.ok) {
    const desc = updatesJson.description || 'Erro ao consultar getUpdates no Telegram.';
    if (desc.toLowerCase().includes('webhook')) {
      throw new Error(
        `O bot @${meJson.result.username ?? ''} está com um Webhook ativo em outro sistema. Desative o webhook ou informe seu Chat ID numérico manualmente (via @userinfobot).`,
      );
    }
    throw new Error(desc);
  }

  const seen = new Map<string, DetectedTelegramChat>();
  for (const item of updatesJson.result ?? []) {
    const chat =
      item.message?.chat ??
      item.edited_message?.chat ??
      item.channel_post?.chat ??
      item.edited_channel_post?.chat ??
      item.my_chat_member?.chat ??
      item.chat_member?.chat ??
      item.callback_query?.message?.chat;
    if (chat && chat.id !== undefined) {
      const idStr = String(chat.id);
      if (!seen.has(idStr)) {
        seen.set(idStr, {
          chat_id: idStr,
          title: chat.title || chat.first_name || chat.username || idStr,
          type: chat.type || 'private',
        });
      }
    }
  }

  return {
    botUsername: meJson.result.username ?? '',
    botName: meJson.result.first_name ?? 'Bot',
    chats: Array.from(seen.values()),
  };
}

export async function sendTelegramMessage(
  token: string,
  chatId: string,
  text: string,
): Promise<
  | { ok: true; messageId?: number; resolvedChatId: string }
  | { ok: false; error: string; suggestedChatId?: string }
> {
  const cleanToken = token.trim();
  const cleanChatId = chatId.trim();

  if (!isValidTelegramToken(cleanToken)) {
    return { ok: false, error: 'Bot Token do Telegram inválido.' };
  }
  if (!cleanChatId) {
    return { ok: false, error: 'Informe o Chat ID numérico do Telegram.' };
  }

  try {
    const res = await fetch(`${TELEGRAM_API_BASE}/bot${cleanToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: cleanChatId,
        text,
      }),
      signal: AbortSignal.timeout(8000),
    });

    const json = (await res.json()) as {
      ok: boolean;
      description?: string;
      result?: { message_id?: number; chat?: { id?: number | string } };
    };

    if (json.ok) {
      return {
        ok: true,
        messageId: json.result?.message_id,
        resolvedChatId: String(json.result?.chat?.id ?? cleanChatId),
      };
    }

    try {
      const detected = await detectTelegramChats(cleanToken);
      const stripped = cleanChatId.replace(/^@/, '').toLowerCase();
      const firstChat = detected.chats[0];

      if (detected.botUsername && stripped === detected.botUsername.toLowerCase()) {
        if (firstChat) {
          return {
            ok: false,
            suggestedChatId: firstChat.chat_id,
            error: `"${cleanChatId}" é o @username do próprio bot (@${detected.botUsername}) — o Telegram não permite um bot enviar mensagens para si mesmo. Detectamos seu Chat ID real: ${firstChat.chat_id} (${firstChat.title}).`,
          };
        }
        return {
          ok: false,
          error: `"${cleanChatId}" é o @username do próprio bot (@${detected.botUsername}) — o Telegram exige o SEU Chat ID numérico (ex.: 123456789). Abra @${detected.botUsername} no Telegram, clique em "Iniciar" (/start) e depois clique em "Detectar Chat ID" aqui.`,
        };
      }

      if (firstChat && (json.description ?? '').toLowerCase().includes('chat not found')) {
        return {
          ok: false,
          suggestedChatId: firstChat.chat_id,
          error: `Chat "${cleanChatId}" não encontrado no Telegram. Chat ID detectado via /start: ${firstChat.chat_id} (${firstChat.title}).`,
        };
      }

      if ((json.description ?? '').toLowerCase().includes('chat not found')) {
        return {
          ok: false,
          error: `Chat "${cleanChatId}" não encontrado no Telegram. Envie /start para @${detected.botUsername || 'seu_bot'} no Telegram e clique em "Detectar Chat ID" para preencher seu ID numérico correto.`,
        };
      }
    } catch {
      // Ignore secondary diagnostic lookup failure
    }

    return {
      ok: false,
      error: json.description || 'Falha ao enviar mensagem pelo Telegram.',
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Erro de rede ao acessar api.telegram.org.',
    };
  }
}

interface Pending2faState {
  token: string;
  method: string;
}

interface PendingLiveSignal {
  signalId: string;
  slotId: string;
  resolveAtSec: number;
  amount: number;
  orderExecuted: boolean;
}

interface ActiveSlotState {
  id: string;
  asset: string;
  activeId: number;
  timeframe: number;
  strategy: StrategyType;
  consecutiveThreshold: number;
  scriptName: string;
  scriptCode: string;
  candles: Candle[];
  plots: ScriptPlotLine[];
  shapes: ScriptShapeEvent[];
  conditionsSummary?: ClosedCandleConditionsSummary | null;
  closedCandleCount?: number;
  lastEvaluatedSignature: string;
  lastSignalCandleTo: number;
  lastSignal: SignalDirection | null;
  lastPattern: string | null;
  marketOpen: boolean;
  lastLiveTickAtMs: number | null;
  error: string | null;
}

export class IqReadOnlySession {
  public connected = false;
  public monitoring = false;
  public asset = '';
  public timeframe = 60;
  public accountMode: AccountMode = 'PRACTICE';
  public practiceBalanceId: number | null = null;
  public practiceBalanceAmount: number | null = null;
  public realBalanceId: number | null = null;
  public realBalanceAmount: number | null = null;
  public sessionPnl = 0;
  public wins = 0;
  public losses = 0;
  public ties = 0;
  public stopReason: string | null = null;
  public lastActivityAt = Date.now();

  private autoTrade = false;
  private marketType: MarketType = 'binary';
  private tradeAmount = 2.0;
  private tradeExpiration: 1 | 5 | 15 = 1;
  private stopWin = 20.0;
  private stopLoss = 10.0;

  private telegramToken = '';
  private telegramChatId = '';
  private ws: WebSocket | null = null;
  private ssid: string | null = null;
  private manualDisconnect = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private evalTimer: ReturnType<typeof setInterval> | null = null;
  private evalInFlight = false;
  private serverClockOffsetMs = 0;
  private pending2fa: Pending2faState | null = null;
  private activeIdMap: Record<string, number> = { ...STANDARD_IQ_ACTIVES };
  private activeCatalog = new Map<string, IqCatalogEntry>();
  private slots = new Map<string, ActiveSlotState>();
  private subscribedKeys = new Set<string>();
  private signals: SignalItem[] = [];
  private pendingSignals: PendingLiveSignal[] = [];
  private signalCounter = 0;
  private pendingRequests = new Map<
    string,
    { resolve: (msg: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private reqCounter = 0;

  private getSyncedNowMs(): number {
    return Date.now() + this.serverClockOffsetMs;
  }

  public updateTelegramConfig(token: string, chatId: string): void {
    this.lastActivityAt = Date.now();
    this.telegramToken = token.trim();
    this.telegramChatId = chatId.trim();
  }

  public async connect(params: {
    email: string;
    password: string;
    telegram_token: string;
    telegram_chat_id: string;
    two_fa_code?: string;
  }): Promise<ConnectResponse> {
    this.lastActivityAt = Date.now();
    this.manualDisconnect = false;
    this.telegramToken = params.telegram_token.trim();
    this.telegramChatId = params.telegram_chat_id.trim();

    let ssidToUse: string | null = null;

    if (this.pending2fa && params.two_fa_code?.trim()) {
      const verifyRes = await fetch(IQ_VERIFY_2FA_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0',
        },
        body: JSON.stringify({
          code: params.two_fa_code.trim(),
          token: this.pending2fa.token,
        }),
        signal: AbortSignal.timeout(10000),
      });

      const verifyJson = (await verifyRes.json().catch(() => ({}))) as {
        code?: string;
        token?: string;
        message?: string;
      };

      if (verifyJson.code !== 'success' || !verifyJson.token) {
        return {
          connected: false,
          requires_2fa: true,
          message: verifyJson.message || 'Código 2FA inválido ou expirado. Tente novamente.',
        };
      }

      const secondLogin = await fetch(IQ_AUTH_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0',
        },
        body: JSON.stringify({
          identifier: params.email.trim(),
          password: params.password,
          token: verifyJson.token,
        }),
        signal: AbortSignal.timeout(10000),
      });

      const secondJson = (await secondLogin.json().catch(() => ({}))) as {
        code?: string;
        ssid?: string;
        message?: string;
      };

      if (!secondLogin.ok || secondJson.code !== 'success' || !secondJson.ssid) {
        this.connected = false;
        this.ssid = null;
        return {
          connected: false,
          requires_2fa: false,
          message: secondJson.message || 'Falha ao concluir login após verificação 2FA.',
        };
      }

      this.pending2fa = null;
      ssidToUse = secondJson.ssid;
    } else {
      const loginRes = await fetch(IQ_AUTH_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0',
        },
        body: JSON.stringify({
          identifier: params.email.trim(),
          password: params.password,
        }),
        signal: AbortSignal.timeout(10000),
      });

      const loginJson = (await loginRes.json().catch(() => ({}))) as {
        code?: string;
        ssid?: string;
        token?: string;
        method?: string;
        message?: string;
      };

      if (loginJson.code === 'verify' && loginJson.token) {
        this.connected = false;
        this.pending2fa = {
          token: loginJson.token,
          method: loginJson.method || 'sms',
        };
        return {
          connected: false,
          requires_2fa: true,
          message: `A IQ Option solicitou código 2FA (${this.pending2fa.method}). Digite o código recebido e clique em Conectar novamente.`,
        };
      }

      if (!loginRes.ok || loginJson.code !== 'success' || !loginJson.ssid) {
        this.connected = false;
        this.ssid = null;
        return {
          connected: false,
          requires_2fa: false,
          message:
            loginJson.message ||
            'Credenciais recusadas pela IQ Option. Verifique e-mail e senha.',
        };
      }

      ssidToUse = loginJson.ssid;
    }

    await this.openWebSocket(ssidToUse);
    this.ssid = ssidToUse;
    this.connected = true;
    this.accountMode = 'PRACTICE';
    this.stopReason = null;
    this.reconnectAttempts = 0;

    // Fetch live IQ Option asset catalog & open/closed schedules (bounded wait so login stays responsive)
    await this.fetchInitializationData().catch(() => {});

    // Always start explicitly on PRACTICE account
    const activeBalance = this.getActiveBalanceValue();

    return {
      connected: true,
      requires_2fa: false,
      mode: 'PRACTICE',
      balance: activeBalance,
      message: `Conectado à IQ Option via protocolo iqoptionapi. Conta PRACTICE iniciada por segurança.`,
    };
  }

  public async refreshCatalog(): Promise<AvailableAssetItem[]> {
    this.lastActivityAt = Date.now();
    if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) {
      await this.fetchInitializationData();
    }
    return this.getAvailableAssets();
  }

  public getAvailableAssets(nowSec: number = Math.floor(Date.now() / 1000)): AvailableAssetItem[] {
    this.lastActivityAt = Date.now();
    const list: AvailableAssetItem[] = [];
    for (const entry of this.activeCatalog.values()) {
      const isOpen = isIqActiveOpenAt(entry, nowSec);
      const meta = ASSET_METADATA_BY_SYMBOL.get(entry.symbol);
      const payout = entry.payout ?? meta?.basePayout ?? 82;
      const popularity = entry.popularity ?? meta?.basePopularity ?? 72;
      const volatility = isOpen ? (entry.volatility ?? meta?.baseVolatility ?? 65) : 0;
      const { rating, score } = computeAssetCompositeScore({ volatility, payout, popularity });

      list.push({
        symbol: entry.symbol,
        name: entry.name ?? meta?.name,
        category: entry.category,
        is_open: isOpen,
        markets: [...entry.markets],
        active_id: entry.id,
        volatility,
        payout,
        popularity,
        rating,
        score,
      });
    }
    return mergeOtcCatalogWithUniverse(list);
  }

  private isAssetOpenInCatalog(symbol: string, nowSec: number): boolean | null {
    const entry = this.activeCatalog.get(symbol.trim().toUpperCase());
    if (!entry) return null;
    return isIqActiveOpenAt(entry, nowSec);
  }

  public getActiveBalanceValue(): number {
    if (this.accountMode === 'REAL') {
      return round2(this.realBalanceAmount ?? 0);
    }
    return round2(this.practiceBalanceAmount ?? 0);
  }

  public getActiveBalanceId(): number | null {
    return this.accountMode === 'REAL' ? this.realBalanceId : this.practiceBalanceId;
  }

  public setAccountMode(mode: AccountMode): AccountModeResponse {
    this.lastActivityAt = Date.now();
    if (!this.connected) {
      throw new Error('Conecte-se à IQ Option antes de trocar o modo da conta.');
    }
    if (mode !== 'PRACTICE' && mode !== 'REAL') {
      throw new Error('Modo inválido. Use PRACTICE ou REAL.');
    }

    this.accountMode = mode;
    this.stopReason = null;
    const balance = this.getActiveBalanceValue();

    return {
      ok: true,
      mode: this.accountMode,
      balance,
      message:
        mode === 'REAL'
          ? 'Conta alterada para REAL. Operações em Auto-Trade utilizarão dinheiro real.'
          : 'Conta alterada para PRACTICE (Treinamento).',
    };
  }

  public getAccountBalance(): AccountBalanceResponse {
    this.lastActivityAt = Date.now();
    return {
      mode: this.accountMode,
      balance: this.getActiveBalanceValue(),
      session_pnl: round2(this.sessionPnl),
      wins: this.wins,
      losses: this.losses,
      ties: this.ties,
      stop_reason: this.stopReason,
    };
  }

  private async openWebSocket(ssid: string): Promise<void> {
    this.closeWebSocket();

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(IQ_WS_URL);
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          ws.close();
          reject(new Error('Tempo limite ao autenticar no WebSocket da IQ Option.'));
        }
      }, 12000);

      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ name: 'ssid', msg: ssid }));
      });

      ws.addEventListener('message', (event) => {
        try {
          const payload = JSON.parse(String(event.data)) as {
            name?: string;
            request_id?: string;
            msg?: unknown;
          };

          if (payload.name === 'profile' && payload.msg === false && !settled) {
            settled = true;
            clearTimeout(timer);
            ws.close();
            reject(new Error('Sessão rejeitada pelo WebSocket da IQ Option.'));
            return;
          }

          if (payload.name === 'profile' && !settled) {
            const profile =
              payload.msg && typeof payload.msg === 'object'
                ? (payload.msg as {
                    balances?: Array<{ id?: number; type?: number; amount?: number }>;
                  })
                : null;
            if (!profile || !Array.isArray(profile.balances)) {
              settled = true;
              clearTimeout(timer);
              ws.close();
              reject(new Error('Perfil inválido ou sessão rejeitada pela IQ Option.'));
              return;
            }
            settled = true;
            clearTimeout(timer);
            const practice = profile.balances.find((b) => b.type === 4);
            const real = profile.balances.find((b) => b.type === 1);
            this.practiceBalanceId = typeof practice?.id === 'number' ? practice.id : null;
            this.practiceBalanceAmount =
              typeof practice?.amount === 'number' ? practice.amount : null;
            this.realBalanceId = typeof real?.id === 'number' ? real.id : null;
            this.realBalanceAmount = typeof real?.amount === 'number' ? real.amount : null;

            this.ws = ws;
            this.startKeepalive();
            resolve();
            return;
          }

          this.handleWsMessage(payload);
        } catch {
          // Ignore malformed frames
        }
      });

      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('Falha de rede no WebSocket da IQ Option.'));
        }
      });

      ws.addEventListener('close', () => {
        if (this.ws === ws) {
          this.ws = null;
          this.stopKeepalive();
          // Reject any in-flight WS requests immediately so callers don't hang for 12s
          for (const pending of this.pendingRequests.values()) {
            clearTimeout(pending.timer);
            pending.reject(new Error('WebSocket da IQ Option reconectando...'));
          }
          this.pendingRequests.clear();

          if (!this.manualDisconnect && this.ssid) {
            this.scheduleReconnect();
          } else {
            this.connected = false;
            this.monitoring = false;
            this.stopEvalLoop();
          }
        }
      });
    });
  }

  private startKeepalive(): void {
    this.stopKeepalive();
    this.keepaliveTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ name: 'timeSync', msg: '' }));
        } catch {
          // Ignore send failure
        }
      }
    }, WS_KEEPALIVE_MS);
    this.keepaliveTimer.unref?.();
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private startEvalLoop(): void {
    this.stopEvalLoop();
    this.evalTimer = setInterval(() => {
      if (!this.monitoring || !this.connected) return;
      void this.runOneSecondEvaluationTick();
    }, EVAL_TICK_MS);
    this.evalTimer.unref?.();
  }

  private stopEvalLoop(): void {
    if (this.evalTimer) {
      clearInterval(this.evalTimer);
      this.evalTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.manualDisconnect || !this.ssid) return;
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this.connected = false;
      this.monitoring = false;
      this.stopEvalLoop();
      return;
    }

    this.reconnectAttempts += 1;
    const delayMs = Math.min(20_000, 2000 * 2 ** (this.reconnectAttempts - 1));

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manualDisconnect || !this.ssid) return;

      void this.openWebSocket(this.ssid)
        .then(() => {
          this.connected = true;
          this.reconnectAttempts = 0;
          if (this.monitoring && this.slots.size > 0) {
            this.resubscribeAllSlots();
            void this.backfillAllSlotsAfterReconnect();
            this.startEvalLoop();
          }
        })
        .catch(() => {
          this.scheduleReconnect();
        });
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private resubscribeAllSlots(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.subscribedKeys.clear();
    for (const slot of this.slots.values()) {
      this.subscribeActiveStream(slot.activeId, slot.timeframe);
    }
  }

  private async backfillAllSlotsAfterReconnect(): Promise<void> {
    const nowSec = Math.floor(this.getSyncedNowMs() / 1000);
    await Promise.allSettled(
      Array.from(this.slots.values()).map(async (slot) => {
        try {
          const res = (await this.sendWsRequest('get-candles', {
            active_id: slot.activeId,
            size: slot.timeframe,
            to: nowSec,
            count: 15,
          })) as { candles?: RawIqCandle[] };
          const raw = Array.isArray(res?.candles) ? res.candles : [];
          if (raw.length === 0) return;
          const sorted = raw.map(normalizeIqCandle).sort((a, b) => a.to - b.to);
          const maxHistory =
            slot.strategy === 'quadcode_script' ? MAX_SLOT_HISTORY_SCRIPT : MAX_SLOT_HISTORY_BASIC;
          for (const c of sorted) {
            slot.candles = mergeLiveCandle(slot.candles, c, maxHistory);
          }
          slot.lastEvaluatedSignature = '';
        } catch {
          // Non-fatal: live stream will continue feeding candles
        }
      }),
    );
  }

  private async fetchInitializationData(): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const safeReq = async (
      name: string,
      body: Record<string, unknown>,
      version: string,
      timeoutMs = 3800,
    ): Promise<unknown | null> => {
      try {
        return await Promise.race([
          this.sendWsRequest(name, body, version),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
        ]);
      } catch {
        return null;
      }
    };

    try {
      // Query ALL IQ Option asset universes in parallel:
      // 1. initialization-data (binary, turbo, cfd, forex, crypto, etc.)
      // 2. digital-option-instruments.get-underlying-list (all digital & OTC options)
      // 3. get-instruments for cfd (stocks), forex, crypto
      // 4. get-top-assets for live volatility, payout, and popularity rankings
      const [
        initMsg,
        digitalMsg,
        cfdMsg,
        forexInstMsg,
        cryptoInstMsg,
        topTurboMsg,
        topBinaryMsg,
        topDigitalMsg,
        topCfdMsg,
        topForexMsg,
        topCryptoMsg,
      ] = await Promise.all([
        safeReq('get-initialization-data', {}, '3.0', 4200),
        safeReq('digital-option-instruments.get-underlying-list', { filter_suspended: false }, '1.0', 3800),
        safeReq('get-instruments', { type: 'cfd' }, '1.0', 3800),
        safeReq('get-instruments', { type: 'forex' }, '1.0', 3500),
        safeReq('get-instruments', { type: 'crypto' }, '1.0', 3500),
        safeReq('get-top-assets', { instrument_type: 'turbo-option' }, '1.2', 3200),
        safeReq('get-top-assets', { instrument_type: 'binary-option' }, '1.2', 3200),
        safeReq('get-top-assets', { instrument_type: 'digital-option' }, '1.2', 3200),
        safeReq('get-top-assets', { instrument_type: 'cfd' }, '1.2', 3200),
        safeReq('get-top-assets', { instrument_type: 'forex' }, '1.2', 3200),
        safeReq('get-top-assets', { instrument_type: 'crypto' }, '1.2', 3200),
      ]);

      if (initMsg) this.applyInitializationData(initMsg);
      if (digitalMsg) this.mergeCatalogMap(parseDigitalUnderlyings(digitalMsg));
      if (cfdMsg) this.mergeCatalogMap(parseInstrumentsPayload(cfdMsg, 'cfd'));
      if (forexInstMsg) this.mergeCatalogMap(parseInstrumentsPayload(forexInstMsg, 'forex'));
      if (cryptoInstMsg) this.mergeCatalogMap(parseInstrumentsPayload(cryptoInstMsg, 'crypto'));

      for (const topMsg of [
        topTurboMsg,
        topBinaryMsg,
        topDigitalMsg,
        topCfdMsg,
        topForexMsg,
        topCryptoMsg,
      ]) {
        if (topMsg) this.applyTopAssetsMetrics(parseTopAssetsPayload(topMsg));
      }
    } catch {
      // Non-fatal: candle freshness guard still protects against closed markets
    }
  }

  private mergeCatalogMap(parsed: Map<string, IqCatalogEntry>): void {
    for (const entry of parsed.values()) {
      mergeCatalogEntry(this.activeCatalog, entry);
      this.activeIdMap[entry.symbol] = entry.id;
    }
  }

  private applyTopAssetsMetrics(metricsList: IqTopAssetMetrics[]): void {
    if (metricsList.length === 0) return;
    const byId = new Map<number, IqCatalogEntry>();
    for (const entry of this.activeCatalog.values()) {
      byId.set(entry.id, entry);
    }

    for (const m of metricsList) {
      const target =
        (m.symbol ? this.activeCatalog.get(m.symbol) : undefined) ??
        (m.activeId !== undefined ? byId.get(m.activeId) : undefined);
      if (!target) continue;

      if (
        typeof m.volatility === 'number' &&
        (target.volatility === undefined || m.volatility > target.volatility)
      ) {
        target.volatility = m.volatility;
      }
      if (
        typeof m.payout === 'number' &&
        (target.payout === undefined || m.payout > target.payout)
      ) {
        target.payout = m.payout;
      }
      if (
        typeof m.popularity === 'number' &&
        (target.popularity === undefined || m.popularity > target.popularity)
      ) {
        target.popularity = m.popularity;
      }
    }
  }

  private applyInitializationData(msg: unknown): void {
    const parsed = parseInitializationActives(msg);
    if (parsed.size === 0) return;
    this.mergeCatalogMap(parsed);
  }

  private handleWsMessage(payload: { name?: string; request_id?: string; msg?: unknown }): void {
    if (payload.name === 'timeSync' && payload.msg !== undefined) {
      const offset = computeServerClockOffsetMs(payload.msg, Date.now());
      if (offset !== null) {
        this.serverClockOffsetMs = offset;
      }
      return;
    }

    if (payload.request_id && this.pendingRequests.has(payload.request_id)) {
      const pending = this.pendingRequests.get(payload.request_id)!;
      clearTimeout(pending.timer);
      this.pendingRequests.delete(payload.request_id);
      pending.resolve(payload.msg);
      return;
    }

    if (payload.name === 'balance-changed' && payload.msg && typeof payload.msg === 'object') {
      const current = (payload.msg as { current_balance?: { id?: number; amount?: number } })
        .current_balance;
      if (current && typeof current.id === 'number' && typeof current.amount === 'number') {
        if (current.id === this.practiceBalanceId) {
          this.practiceBalanceAmount = current.amount;
        } else if (current.id === this.realBalanceId) {
          this.realBalanceAmount = current.amount;
        }
      }
      return;
    }

    if (payload.name === 'initialization-data' && payload.msg && typeof payload.msg === 'object') {
      this.applyInitializationData(payload.msg);
      return;
    }

    if (payload.name === 'top-assets-updated' && payload.msg && typeof payload.msg === 'object') {
      this.applyTopAssetsMetrics(parseTopAssetsPayload(payload.msg));
      return;
    }

    if (payload.name === 'candle-generated' && payload.msg && this.monitoring) {
      const raw = payload.msg as RawIqCandle & { active_id?: number; size?: number };
      if (typeof raw.active_id !== 'number' || typeof raw.size !== 'number') return;

      const candle = normalizeIqCandle(raw);
      for (const slot of this.slots.values()) {
        if (slot.activeId === raw.active_id && slot.timeframe === raw.size) {
          this.ingestLiveCandle(slot, candle);
        }
      }
    }
  }

  private ingestLiveCandle(slot: ActiveSlotState, incoming: Candle): void {
    const syncedNowMs = this.getSyncedNowMs();
    const nowSec = Math.floor(syncedNowMs / 1000);
    const catalogOpen = this.isAssetOpenInCatalog(slot.asset, nowSec);
    if (catalogOpen === false) {
      slot.marketOpen = false;
      slot.error = CLOSED_MARKET_MSG;
      return;
    }

    // Ignore stale/replay candle ticks from closed markets
    if (!isCandleFeedFresh(incoming.to, slot.timeframe, nowSec, true, catalogOpen === true)) {
      return;
    }

    slot.lastLiveTickAtMs = syncedNowMs;
    slot.marketOpen = true;
    if (slot.error === CLOSED_MARKET_MSG) {
      slot.error = null;
    }

    const maxHistory =
      slot.strategy === 'quadcode_script' ? MAX_SLOT_HISTORY_SCRIPT : MAX_SLOT_HISTORY_BASIC;
    slot.candles = mergeLiveCandle(slot.candles, incoming, maxHistory);
  }

  private async runOneSecondEvaluationTick(): Promise<void> {
    if (this.evalInFlight) return;
    this.evalInFlight = true;

    try {
      const nowMs = this.getSyncedNowMs();
      const nowSec = Math.floor(nowMs / 1000);

      // 1. Resolve matured pending signals (WIN / LOSS / EMPATE) and notify Telegram
      const remainingPending: PendingLiveSignal[] = [];
      const toResolve: PendingLiveSignal[] = [];
      for (const pending of this.pendingSignals) {
        if (nowSec < pending.resolveAtSec) {
          remainingPending.push(pending);
        } else {
          toResolve.push(pending);
        }
      }
      // Update pendingSignals BEFORE awaiting network I/O so no duplicate resolution can ever occur
      this.pendingSignals = remainingPending;

      for (const pending of toResolve) {
        const slot = this.slots.get(pending.slotId);
        const sigIdx = this.signals.findIndex((s) => s.id === pending.signalId);
        if (sigIdx === -1) continue;

        const existing = this.signals[sigIdx];
        const targetCandle = slot?.candles.find((c) => Math.abs(c.to - (pending.resolveAtSec - 2)) <= 5);
        const latestCandle = targetCandle ?? slot?.candles[slot.candles.length - 1];
        const exitPrice = latestCandle?.close ?? existing.price;
        const outcome = evaluateSignalOutcome(existing.direction, existing.price, exitPrice);

        let pnl: number | null = null;
        if (pending.orderExecuted) {
          pnl =
            outcome === 'WIN'
              ? round2(pending.amount * DEFAULT_PAYOUT_RATE)
              : outcome === 'LOSS'
                ? -round2(pending.amount)
                : 0;
          this.sessionPnl = round2(this.sessionPnl + pnl);
        }

        if (outcome === 'WIN') this.wins += 1;
        else if (outcome === 'LOSS') this.losses += 1;
        else this.ties += 1;

        const updated: SignalItem = {
          ...existing,
          result: outcome,
          pnl,
          exit_price: exitPrice,
          result_telegram_sent: false,
        };

        this.signals[sigIdx] = updated;

        if (this.telegramToken && this.telegramChatId) {
          const resMsg = formatTelegramResultMessage(updated, {
            wins: this.wins,
            losses: this.losses,
            ties: this.ties,
            sessionPnl: this.sessionPnl,
          });
          const tg = await sendTelegramMessage(this.telegramToken, this.telegramChatId, resMsg);
          updated.result_telegram_sent = tg.ok;
          this.signals[sigIdx] = { ...updated };
        }
      }

      // 2. Enforce Stop Win / Stop Loss if Auto-Trade is active
      if (this.autoTrade && this.monitoring) {
        const limitHit = checkRiskLimits(this.sessionPnl, this.stopWin, this.stopLoss);
        if (limitHit) {
          this.stopReason =
            limitHit === 'STOP_WIN'
              ? `Stop Win diário atingido (+$${this.sessionPnl.toFixed(2)} >= $${this.stopWin.toFixed(2)}). Monitoramento pausado automaticamente.`
              : `Stop Loss diário atingido (-$${Math.abs(this.sessionPnl).toFixed(2)} <= -$${this.stopLoss.toFixed(2)}). Monitoramento pausado automaticamente.`;
          this.stopMonitor();
          if (this.telegramToken && this.telegramChatId) {
            await sendTelegramMessage(
              this.telegramToken,
              this.telegramChatId,
              `🛑 ALERTA DE RISCO — ${this.stopReason}`,
            );
          }
          return;
        }
      }

      // 3. Evaluate each OPEN slot:
      //    - QuadCode scripts check confirmed closed-bar signals immediately on candle rollover AND pre-close signals in last 10s
      //    - Other strategies evaluate strictly 10s before candle close
      for (const slot of this.slots.values()) {
        if (!this.monitoring) break;
        const lastCandle = slot.candles[slot.candles.length - 1];
        const catalogOpen = this.isAssetOpenInCatalog(slot.asset, nowSec);
        const hasRecentTick =
          slot.lastLiveTickAtMs !== null && nowMs - slot.lastLiveTickAtMs <= Math.max(120_000, slot.timeframe * 2000);
        const feedFresh = isCandleFeedFresh(
          lastCandle?.to,
          slot.timeframe,
          nowSec,
          hasRecentTick,
          catalogOpen === true,
        );
        const isOpenNow = catalogOpen === false ? false : feedFresh;
        slot.marketOpen = isOpenNow;

        if (!isOpenNow) {
          if (!slot.error || slot.error === CLOSED_MARKET_MSG) {
            slot.error = CLOSED_MARKET_MSG;
          }
          continue;
        }

        if (slot.error === CLOSED_MARKET_MSG) {
          slot.error = null;
        }

        if (!lastCandle) continue;

        await this.evaluateSlotOnClose(slot, [...slot.candles], nowSec);
      }
    } finally {
      this.evalInFlight = false;
    }
  }

  private async placeIqOrderWithMarket(
    activeId: number,
    timeframe: number,
    direction: SignalDirection,
    triggerCandleToSec: number,
    preferredMarket: MarketType,
    amount: number,
    expirationMin?: number,
  ): Promise<{ orderId: string | null; marketType: MarketType }> {
    // Hard server-side safety guard: NEVER place order if risk limit reached
    if (checkRiskLimits(this.sessionPnl, this.stopWin, this.stopLoss)) {
      return { orderId: null, marketType: preferredMarket };
    }

    const balanceId = this.getActiveBalanceId();
    if (!balanceId || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return { orderId: null, marketType: preferredMarket };
    }

    const slotExpirationMin = Math.max(1, Math.floor(expirationMin ?? getExpirationMinutesForTimeframe(timeframe)));
    const expSec = Math.max(60, slotExpirationMin * 60);
    const nowSec = Math.floor(this.getSyncedNowMs() / 1000);
    let expired = triggerCandleToSec + expSec;
    if (expired < nowSec + 30) {
      expired = (Math.floor(nowSec / 60) + slotExpirationMin) * 60;
      if (expired < nowSec + 30) {
        expired += 60;
      }
    }
    const action = direction.toLowerCase();

    const tryDigital = async (): Promise<string | null> => {
      try {
        const expDate = new Date(expired * 1000);
        const yyyy = expDate.getUTCFullYear();
        const mm = String(expDate.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(expDate.getUTCDate()).padStart(2, '0');
        const hh = String(expDate.getUTCHours()).padStart(2, '0');
        const mi = String(expDate.getUTCMinutes()).padStart(2, '0');
        const sideChar = action === 'call' ? 'C' : 'P';
        const instrumentId = `do${activeId}A${yyyy}${mm}${dd}D${hh}${mi}00T${slotExpirationMin}M${sideChar}SPT`;
        const res = (await this.sendWsRequest(
          'digital-options.place-digital-option',
          {
            user_balance_id: balanceId,
            instrument_id: instrumentId,
            amount: String(amount),
            asset_id: activeId,
            instrument_index: 0,
            direction: action,
          },
          '2.0',
        )) as { id?: number | string };
        return res?.id ? String(res.id) : null;
      } catch {
        return null;
      }
    };

    const tryBinary = async (): Promise<string | null> => {
      try {
        const res = (await this.sendWsRequest(
          'binary-options.open-option',
          {
            user_balance_id: balanceId,
            active_id: activeId,
            option_type_id: slotExpirationMin <= 5 ? 3 : 1,
            direction: action,
            expired,
            price: amount,
            refund_value: 0,
            value: 0,
          },
          '1.0',
        )) as { id?: number | string };
        return res?.id ? String(res.id) : null;
      } catch {
        return null;
      }
    };

    if (preferredMarket === 'digital') {
      const digId = await tryDigital();
      if (digId) return { orderId: digId, marketType: 'digital' };
      const binId = await tryBinary();
      if (binId) return { orderId: binId, marketType: 'binary' };
      return { orderId: null, marketType: 'digital' };
    }

    const binId = await tryBinary();
    if (binId) return { orderId: binId, marketType: 'binary' };
    const digId = await tryDigital();
    if (digId) return { orderId: digId, marketType: 'digital' };
    return { orderId: null, marketType: 'binary' };
  }

  private async evaluateSlotOnClose(
    slot: ActiveSlotState,
    candles: Candle[],
    nowSec: number,
  ): Promise<void> {
    if (!this.monitoring || candles.length === 0) return;
    const { closedCandles, closedCount } = splitClosedAndFormingCandles(candles, nowSec);
    slot.closedCandleCount = closedCount;
    if (closedCount === 0) return;

    const lastClosed = closedCandles[closedCount - 1];
    const closedSig = `${candles.length}:${closedCount}:${lastClosed.to}:${lastClosed.close}`;
    if (slot.lastEvaluatedSignature === closedSig) return;

    let direction: SignalDirection | null = null;
    let sourceLabel = 'Velas Consecutivas';
    let dedupeCandleTo = lastClosed.to;
    const formingPad = Math.max(0, candles.length - closedCount);

    if (slot.strategy === 'quadcode_script') {
      if (!slot.scriptCode) {
        slot.error = 'Script QuadCode vazio.';
        return;
      }

      const evalRes = evaluateStrategyScript(slot.scriptCode, candles, {
        closedBarCount: closedCount,
      });
      slot.lastEvaluatedSignature = closedSig;
      if (!evalRes.ok) {
        slot.error = evalRes.error || 'Erro ao executar script JavaScript.';
        return;
      }

      slot.error = null;
      slot.plots = slicePlots(evalRes.plots, CHART_WINDOW_BARS);
      slot.shapes = sliceShapesToWindow(
        evalRes.shapes,
        candles.length,
        CHART_WINDOW_BARS,
        candles,
      );
      slot.conditionsSummary = evalRes.conditionsSummary ?? null;
      slot.lastPattern = evalRes.summary.latestPattern;
      sourceLabel = evalRes.shortName || evalRes.instrumentName || slot.scriptName;

      const match = extractLiveScriptSignal(evalRes, candles, closedCount);
      if (match) {
        direction = match.direction;
        dedupeCandleTo = match.signalBarTo;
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
        candles.length,
        CHART_WINDOW_BARS,
        candles,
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
        candles.length,
        CHART_WINDOW_BARS,
        candles,
      );
      slot.conditionsSummary = buildConsecutiveConditionsSummary(
        closedCandles,
        slot.consecutiveThreshold,
      );
      direction = evaluateConsecutiveStrategy(closedCandles, slot.consecutiveThreshold);
    }

    if (!direction || dedupeCandleTo <= slot.lastSignalCandleTo) return;

    slot.lastSignalCandleTo = dedupeCandleTo;
    slot.lastSignal = direction;
    this.signalCounter += 1;

    const slotExpirationMin = getExpirationMinutesForTimeframe(slot.timeframe);

    let orderId: string | null = null;
    let orderExecuted = false;
    let usedMarket: MarketType = this.marketType;
    if (this.autoTrade && !checkRiskLimits(this.sessionPnl, this.stopWin, this.stopLoss)) {
      const orderRes = await this.placeIqOrderWithMarket(
        slot.activeId,
        slot.timeframe,
        direction,
        lastClosed.to,
        this.marketType,
        this.tradeAmount,
        slotExpirationMin,
      );
      orderId = orderRes.orderId;
      usedMarket = orderRes.marketType;
      orderExecuted = Boolean(orderId);
    }

    const signal: SignalItem = {
      id: `iq-${Date.now()}-${this.signalCounter}`,
      timestamp: new Date().toISOString(),
      asset: slot.asset,
      timeframe: slot.timeframe,
      direction,
      price: lastClosed.close,
      telegram_sent: false,
      source: sourceLabel,
      order_id: orderId,
      order_executed: orderExecuted,
      result: 'PENDING',
      pnl: null,
      result_telegram_sent: false,
      trigger_seconds_left: 0,
      account_mode: this.accountMode,
      market_type: orderExecuted ? usedMarket : undefined,
      expiration: slotExpirationMin,
      entry_candle_to: lastClosed.to,
    };

    if (this.telegramToken && this.telegramChatId) {
      const tgResult = await sendTelegramMessage(
        this.telegramToken,
        this.telegramChatId,
        formatTelegramSignalMessage(signal),
      );
      signal.telegram_sent = tgResult.ok;
      signal.telegram_error = tgResult.ok ? null : tgResult.error;
    } else {
      signal.telegram_error = 'Bot Token ou Chat ID do Telegram não configurado.';
    }

    this.signals = [signal, ...this.signals].slice(0, 150);

    // Resolve strictly after the action candle completes (`lastClosed.to + slot.timeframe + 2`)
    const resolveAtSec = lastClosed.to + slot.timeframe + 2;
    this.pendingSignals.push({
      signalId: signal.id,
      slotId: slot.id,
      resolveAtSec,
      amount: this.tradeAmount,
      orderExecuted,
    });
  }

  public async executeExternalSignalOrder(
    req: TradeExecuteRequest,
  ): Promise<TradeExecuteResponse> {
    this.lastActivityAt = Date.now();
    const asset = req.asset.trim().toUpperCase();
    const direction = req.direction;
    const timeframe = Math.max(60, Math.floor(req.timeframe || this.timeframe || 60));
    const expirationMin = req.expiration ?? getExpirationMinutesForTimeframe(timeframe);
    const amount = Math.max(1, Number(req.amount ?? this.tradeAmount) || 2);
    const shouldAutoTrade = typeof req.auto_trade === 'boolean' ? req.auto_trade : this.autoTrade;
    const preferredMarket: MarketType =
      req.market_type === 'digital'
        ? 'digital'
        : req.market_type === 'binary'
          ? 'binary'
          : this.marketType;

    const tgToken = req.telegram_token?.trim() || this.telegramToken;
    const tgChatId = req.telegram_chat_id?.trim() || this.telegramChatId;
    if (tgToken && tgChatId) {
      this.updateTelegramConfig(tgToken, tgChatId);
    }

    const existing = this.signals.find(
      (s) =>
        s.asset === asset &&
        s.direction === direction &&
        s.entry_candle_to === req.entry_candle_to,
    );
    if (existing) {
      return {
        ok: true,
        duplicate: true,
        order_executed: Boolean(existing.order_executed),
        order_id: existing.order_id ?? null,
        order_error: existing.order_error ?? null,
        market_type: existing.market_type ?? preferredMarket,
        account_mode: this.accountMode,
        telegram_sent: existing.telegram_sent,
        telegram_error: existing.telegram_error ?? null,
        signal: existing,
        message: 'Sinal já registrado para esta vela fechada.',
      };
    }

    const riskHit = shouldAutoTrade
      ? checkRiskLimits(this.sessionPnl, this.stopWin, this.stopLoss)
      : null;
    if (riskHit) {
      this.stopReason = riskHit;
      this.stopMonitor();
      return {
        ok: false,
        order_executed: false,
        order_error: riskHit,
        stop_reason: riskHit,
        account_mode: this.accountMode,
        telegram_sent: false,
        message: riskHit,
      };
    }

    const matchedSlot = Array.from(this.slots.values()).find((s) => s.asset === asset);
    const activeId =
      matchedSlot?.activeId ??
      this.activeIdMap[asset] ??
      this.activeCatalog.get(asset)?.id ??
      STANDARD_IQ_ACTIVES[asset] ??
      0;

    let orderId: string | null = null;
    let usedMarket: MarketType = preferredMarket;
    let orderExecuted = false;
    let orderError: string | null = null;
    if (shouldAutoTrade) {
      if (activeId > 0) {
        const orderRes = await this.placeIqOrderWithMarket(
          activeId,
          timeframe,
          direction,
          req.entry_candle_to,
          preferredMarket,
          amount,
          expirationMin,
        );
        orderId = orderRes.orderId;
        usedMarket = orderRes.marketType;
        orderExecuted = Boolean(orderId);
        if (!orderExecuted) {
          orderError = `Corretora recusou a abertura da ordem em ${asset} (${preferredMarket.toUpperCase()} e fallback).`;
        }
      } else {
        orderError = `Ativo ${asset} sem ID ativo mapeado na IQ Option.`;
      }
    }

    this.signalCounter += 1;
    const signal: SignalItem = {
      id: `iq-${Date.now()}-${this.signalCounter}`,
      timestamp: new Date().toISOString(),
      asset,
      timeframe,
      direction,
      price: req.price ?? matchedSlot?.candles[matchedSlot.candles.length - 1]?.close ?? 0,
      telegram_sent: false,
      source: req.script_name || req.source || 'QuadCode Lua',
      order_id: orderId,
      order_executed: orderExecuted,
      order_error: orderError,
      amount: orderExecuted ? amount : undefined,
      result: 'PENDING',
      pnl: null,
      result_telegram_sent: false,
      trigger_seconds_left: 0,
      account_mode: this.accountMode,
      market_type: orderExecuted ? usedMarket : undefined,
      expiration: expirationMin,
      entry_candle_to: req.entry_candle_to,
    };

    if (req.send_telegram !== false) {
      if (tgToken && tgChatId) {
        const tgResult = await sendTelegramMessage(
          tgToken,
          tgChatId,
          formatTelegramSignalMessage(signal),
        );
        signal.telegram_sent = tgResult.ok;
        signal.telegram_error = tgResult.ok ? null : tgResult.error;
      } else {
        signal.telegram_error = 'Bot Token ou Chat ID do Telegram não configurado.';
      }
    }

    this.signals = [signal, ...this.signals].slice(0, 150);
    if (matchedSlot) {
      this.pendingSignals.push({
        signalId: signal.id,
        slotId: matchedSlot.id,
        resolveAtSec: req.entry_candle_to + timeframe + 2,
        amount,
        orderExecuted,
      });
    }

    return {
      ok: true,
      duplicate: false,
      order_executed: orderExecuted,
      order_id: orderId,
      order_error: orderError,
      market_type: usedMarket,
      account_mode: this.accountMode,
      telegram_sent: signal.telegram_sent,
      telegram_error: signal.telegram_error ?? null,
      signal,
      message: orderExecuted
        ? `Ordem #${orderId} executada em ${asset} (${usedMarket.toUpperCase()}).`
        : orderError ?? `Sinal ${direction} registrado em ${asset}.`,
    };
  }

  private sendWsRequest(
    name: string,
    body: Record<string, unknown>,
    version = '2.0',
  ): Promise<unknown> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('WebSocket da IQ Option não está conectado.'));
    }

    const reqId = `req-${++this.reqCounter}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(reqId);
        reject(new Error(`Tempo limite aguardando resposta de ${name} da IQ Option.`));
      }, 12000);

      this.pendingRequests.set(reqId, { resolve, reject, timer });
      this.ws!.send(
        JSON.stringify({
          name: 'sendMessage',
          request_id: reqId,
          msg: { name, version, body },
        }),
      );
    });
  }

  private subscribeActiveStream(activeId: number, timeframe: number): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const key = `${activeId}:${timeframe}`;
    if (this.subscribedKeys.has(key)) return;
    this.subscribedKeys.add(key);

    this.ws.send(
      JSON.stringify({
        name: 'subscribeMessage',
        msg: {
          name: 'candle-generated',
          params: {
            routingFilters: {
              active_id: activeId,
              size: timeframe,
            },
          },
        },
      }),
    );
  }

  private stopAllSubscriptions(): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      for (const key of this.subscribedKeys) {
        const [activeIdStr, sizeStr] = key.split(':');
        this.ws.send(
          JSON.stringify({
            name: 'unsubscribeMessage',
            msg: {
              name: 'candle-generated',
              params: {
                routingFilters: {
                  active_id: Number(activeIdStr),
                  size: Number(sizeStr),
                },
              },
            },
          }),
        );
      }
    }
    this.subscribedKeys.clear();
  }

  public async startMonitors(
    monitorPayloads: MonitorSlotPayload[],
    options: AutoTradeOptions = {},
  ): Promise<{ message: string; activeCount: number; candleCount: number }> {
    this.lastActivityAt = Date.now();
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Conecte-se à IQ Option antes de iniciar o monitoramento.');
    }

    const capped = monitorPayloads.slice(0, MAX_MONITOR_SLOTS);
    if (capped.length === 0) {
      throw new Error('Configure pelo menos 1 ativo para iniciar o monitoramento.');
    }

    this.autoTrade = Boolean(options.auto_trade);
    this.marketType = options.market_type === 'digital' ? 'digital' : 'binary';
    this.tradeAmount =
      typeof options.amount === 'number' && Number.isFinite(options.amount) && options.amount > 0
        ? round2(options.amount)
        : 2.0;
    this.tradeExpiration = options.expiration === 15 ? 15 : options.expiration === 5 ? 5 : 1;
    this.stopWin =
      typeof options.stop_win === 'number' && Number.isFinite(options.stop_win) && options.stop_win > 0
        ? round2(options.stop_win)
        : 20.0;
    this.stopLoss =
      typeof options.stop_loss === 'number' && Number.isFinite(options.stop_loss) && options.stop_loss > 0
        ? round2(options.stop_loss)
        : 10.0;
    this.stopReason = null;

    this.stopAllSubscriptions();
    this.stopEvalLoop();
    this.slots.clear();

    const nowSec = Math.floor(this.getSyncedNowMs() / 1000);
    let totalCandlesLoaded = 0;

    // If any requested asset is missing from activeIdMap, refresh the catalog once before failing
    const hasUnknownAsset = capped.some(
      (p) => resolveIqActiveId(p.asset.trim().toUpperCase(), this.activeIdMap) === null,
    );
    if (hasUnknownAsset) {
      await this.fetchInitializationData().catch(() => {});
    }

    // Fetch candles for ALL configured slots in parallel with per-slot error isolation
    // so 1 slow or unavailable asset NEVER blocks or crashes the other 9!
    const initResults = await Promise.all(
      capped.map(async (payload, i): Promise<ActiveSlotState> => {
        const slotId = payload.id || `slot-${i + 1}`;
        const cleanAsset = payload.asset.trim().toUpperCase();
        const activeId = resolveIqActiveId(cleanAsset, this.activeIdMap);

        if (activeId === null) {
          return {
            id: slotId,
            asset: cleanAsset,
            activeId: 0,
            timeframe: payload.timeframe,
            strategy: payload.strategy,
            consecutiveThreshold: Math.max(
              2,
              Math.min(10, Math.floor(payload.params?.consecutive_candles ?? 3)),
            ),
            scriptName: (payload.script_name || 'Script QuadCode').trim(),
            scriptCode: (payload.script_code || '').trim(),
            candles: [],
            plots: [],
            shapes: [],
            lastEvaluatedSignature: '',
            lastSignalCandleTo: 0,
            lastSignal: null,
            lastPattern: null,
            marketOpen: false,
            lastLiveTickAtMs: null,
            error: `Ativo "${cleanAsset}" não encontrado na IQ Option. Troque para um ativo do catálogo.`,
          };
        }

        const candleCountToFetch =
          payload.strategy === 'quadcode_script'
            ? 300
            : payload.strategy === 'sma100_macd_rsi'
              ? 140
              : 45;

        let candles: Candle[] = [];
        let fetchError: string | null = null;
        try {
          const candlesMsg = (await this.sendWsRequest('get-candles', {
            active_id: activeId,
            size: payload.timeframe,
            to: nowSec,
            count: candleCountToFetch,
          })) as { candles?: RawIqCandle[] };
          const rawCandles = Array.isArray(candlesMsg?.candles) ? candlesMsg.candles : [];
          candles = rawCandles.map(normalizeIqCandle).sort((a, b) => a.to - b.to);
        } catch (err) {
          fetchError =
            err instanceof Error
              ? err.message
              : `Falha ao sincronizar velas iniciais de ${cleanAsset}.`;
        }

        const lastCandle = candles[candles.length - 1];
        const lastCandleTo = lastCandle?.to ?? 0;
        const catalogOpen = this.isAssetOpenInCatalog(cleanAsset, nowSec);
        const feedFresh = isCandleFeedFresh(
          lastCandleTo,
          payload.timeframe,
          nowSec,
          false,
          catalogOpen === true,
        );
        const marketOpen = fetchError
          ? false
          : catalogOpen === false
            ? false
            : feedFresh;

        const initSig = lastCandle
          ? `${candles.length}:${lastCandle.to}:${lastCandle.close}:${lastCandle.high}:${lastCandle.low}`
          : '';

        const slot: ActiveSlotState = {
          id: slotId,
          asset: cleanAsset,
          activeId,
          timeframe: payload.timeframe,
          strategy: payload.strategy,
          consecutiveThreshold: Math.max(
            2,
            Math.min(10, Math.floor(payload.params?.consecutive_candles ?? 3)),
          ),
          scriptName: (payload.script_name || 'Script QuadCode').trim(),
          scriptCode: (payload.script_code || '').trim(),
          candles,
          plots: [],
          shapes: [],
          lastEvaluatedSignature: '',
          lastSignalCandleTo: lastCandleTo > 0 ? lastCandleTo - payload.timeframe * 2 : 0,
          lastSignal: null,
          lastPattern: null,
          marketOpen,
          lastLiveTickAtMs: null,
          error: fetchError ?? (marketOpen ? null : CLOSED_MARKET_MSG),
        };

        if (slot.strategy === 'quadcode_script' && slot.scriptCode && slot.candles.length > 0) {
          const evalRes = evaluateStrategyScript(slot.scriptCode, slot.candles);
          if (evalRes.ok) {
            slot.plots = slicePlots(evalRes.plots, CHART_WINDOW_BARS);
            slot.shapes = sliceShapesToWindow(
              evalRes.shapes,
              slot.candles.length,
              CHART_WINDOW_BARS,
              slot.candles,
            );
            slot.lastPattern = evalRes.summary.latestPattern;
            slot.scriptName = evalRes.shortName || evalRes.instrumentName || slot.scriptName;
          } else {
            slot.error = evalRes.error || 'Erro ao interpretar script JavaScript.';
          }
        } else if (slot.strategy === 'sma100_macd_rsi' && slot.candles.length > 0) {
          const smaEval = evaluateSma100MacdRsiStrategy(slot.candles);
          slot.plots = slicePlots(smaEval.plots, CHART_WINDOW_BARS);
          slot.shapes = sliceShapesToWindow(
            smaEval.shapes,
            slot.candles.length,
            CHART_WINDOW_BARS,
            slot.candles,
          );
        } else if (slot.strategy === 'consecutive_candles' && slot.candles.length > 0) {
          const consShapes = evaluateConsecutiveStrategyShapes(
            slot.candles,
            slot.consecutiveThreshold,
          );
          slot.shapes = sliceShapesToWindow(
            consShapes,
            slot.candles.length,
            CHART_WINDOW_BARS,
            slot.candles,
          );
        }

        return slot;
      }),
    );

    let validActiveSlots = 0;
    for (const slot of initResults) {
      totalCandlesLoaded += slot.candles.length;
      this.slots.set(slot.id, slot);
      if (slot.activeId > 0) {
        validActiveSlots += 1;
        this.subscribeActiveStream(slot.activeId, slot.timeframe);
      }
    }

    if (validActiveSlots === 0) {
      const firstErr = initResults.find((s) => s.error)?.error;
      throw new Error(
        firstErr || 'Nenhum ativo válido pôde ser sincronizado na IQ Option.',
      );
    }

    const firstSlot = Array.from(this.slots.values())[0];
    if (firstSlot) {
      this.asset = firstSlot.asset;
      this.timeframe = firstSlot.timeframe;
    }

    this.monitoring = true;
    this.startEvalLoop();

    const closedCount = Array.from(this.slots.values()).filter((s) => !s.marketOpen).length;
    const closedSuffix =
      closedCount > 0
        ? ` (${closedCount} ativo${closedCount === 1 ? ' fechado ou sem feed' : 's fechados/sem feed'} no momento — pausado${closedCount === 1 ? '' : 's'} até abertura).`
        : '.';

    const modeDesc = this.autoTrade
      ? `Sinais + Auto-Trade (${this.accountMode}, ${this.marketType}, $${this.tradeAmount.toFixed(2)})`
      : `Apenas Sinais (${this.accountMode})`;

    const message =
      this.slots.size === 1 && firstSlot
        ? `Monitoramento 1s iniciado em ${firstSlot.asset} (${formatTimeframeShort(
            firstSlot.timeframe,
          )}) — ${modeDesc}${closedSuffix}`
        : `Monitoramento 1s iniciado em ${this.slots.size} ativos (${totalCandlesLoaded} velas) — ${modeDesc}${closedSuffix}`;

    return {
      message,
      activeCount: this.slots.size,
      candleCount: totalCandlesLoaded,
    };
  }

  public stopMonitor(): void {
    this.lastActivityAt = Date.now();
    this.monitoring = false;
    this.stopEvalLoop();
    this.stopAllSubscriptions();
  }

  public getPrimaryCandles(): Candle[] {
    const first = Array.from(this.slots.values())[0];
    return first ? [...first.candles] : [];
  }

  public getCandlesForAsset(
    asset?: string,
    timeframe?: number,
    limit = 310,
  ): { asset: string; timeframe: number; candles: Candle[] } {
    const safeLimit = Math.max(1, Math.min(350, Math.floor(limit || 310)));
    const slotList = Array.from(this.slots.values());
    const cleanAsset = (asset ?? '').trim().toUpperCase();
    let matched: ActiveSlotState | undefined;
    if (cleanAsset) {
      matched =
        slotList.find(
          (s) =>
            s.asset.trim().toUpperCase() === cleanAsset &&
            (!timeframe || s.timeframe === timeframe),
        ) ?? slotList.find((s) => s.asset.trim().toUpperCase() === cleanAsset);
    } else {
      matched = slotList[0];
    }
    if (!matched) {
      return {
        asset: cleanAsset || this.asset,
        timeframe: timeframe || this.timeframe,
        candles: [],
      };
    }
    return {
      asset: matched.asset,
      timeframe: matched.timeframe,
      candles: matched.candles.slice(-safeLimit),
    };
  }

  public getStatus(): StatusResponse {
    this.lastActivityAt = Date.now();
    const nowMs = this.getSyncedNowMs();
    const slotList = Array.from(this.slots.values());
    const primary = slotList[0];

    const monitors: MonitorSlotStatus[] = slotList.map((slot) => {
      const lastCandle = slot.candles[slot.candles.length - 1];
      return {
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
        last_candle: lastCandle,
        candles: slot.candles.slice(-CHART_WINDOW_BARS),
        plots: slot.plots,
        shapes: slot.shapes,
        conditions_summary: slot.conditionsSummary ?? null,
        last_signal: slot.lastSignal,
        last_pattern: slot.lastPattern,
        seconds_to_close:
          slot.marketOpen && lastCandle
            ? getSecondsToCandleClose(lastCandle.to, nowMs, slot.timeframe)
            : undefined,
        error: slot.error,
      };
    });

    return {
      connected: this.connected,
      monitoring: this.monitoring,
      asset: primary?.asset ?? this.asset,
      timeframe: primary?.timeframe ?? this.timeframe,
      last_candle: primary?.candles[primary.candles.length - 1],
      candles: primary?.candles.slice(-CHART_WINDOW_BARS) ?? [],
      monitors,
      account_mode: this.accountMode,
      balance: this.getActiveBalanceValue(),
      session_pnl: round2(this.sessionPnl),
      wins: this.wins,
      losses: this.losses,
      ties: this.ties,
      auto_trade: this.autoTrade,
      stop_reason: this.stopReason,
      seconds_to_close: monitors[0]?.seconds_to_close,
    };
  }

  public getSignals(): SignalItem[] {
    this.lastActivityAt = Date.now();
    return [...this.signals];
  }

  private closeWebSocket(): void {
    this.stopKeepalive();
    this.stopEvalLoop();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Conexão encerrada.'));
    }
    this.pendingRequests.clear();

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
  }

  public disconnect(): void {
    this.manualDisconnect = true;
    this.monitoring = false;
    this.connected = false;
    this.stopEvalLoop();
    this.stopAllSubscriptions();
    this.closeWebSocket();
    this.slots.clear();
    this.activeCatalog.clear();
    this.pendingSignals = [];
    this.ssid = null;
    this.pending2fa = null;
    this.telegramToken = '';
    this.telegramChatId = '';
  }
}
