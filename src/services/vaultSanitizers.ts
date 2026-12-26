import type {
  MarketType,
  OperationMode,
  QuadCodeScriptDefinition,
  ScriptLanguage,
  StrategyType,
  TimeframeSeconds,
} from '../types.ts';

export interface UserVaultData {
  backendUrl: string;
  iqEmail: string;
  iqPassword: string;
  telegramToken: string;
  telegramChatId: string;
  globalTimeframe: TimeframeSeconds;
  globalStrategy: StrategyType;
  globalScriptId: string;
  consecutiveCandles: number;
  chartVisibleBars: number;
  autoTop20Enabled: boolean;
  operationMode: OperationMode;
  marketType: MarketType;
  amount: number;
  stopWin: number;
  stopLoss: number;
}

const VALID_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const ALLOWED_TIMEFRAMES = new Set<number>([60, 300, 900]);
const ALLOWED_STRATEGIES = new Set<string>([
  'quadcode_script',
  'sma100_macd_rsi',
  'consecutive_candles',
  'custom_backend',
  'consecutive_3',
]);

export function sanitizeFirestoreId(raw: string, fallbackPrefix = 'item'): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 128);
  if (cleaned.length > 0 && VALID_ID_REGEX.test(cleaned)) {
    return cleaned;
  }
  return `${fallbackPrefix}-${Date.now()}`;
}

export function clampChartBars(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 40;
  return Math.max(10, Math.min(100, Math.round(value)));
}

export function sanitizeVaultPayload(
  uid: string,
  input: Partial<UserVaultData>,
): Record<string, unknown> {
  const safeTf: TimeframeSeconds = ALLOWED_TIMEFRAMES.has(Number(input.globalTimeframe))
    ? (Number(input.globalTimeframe) as TimeframeSeconds)
    : 60;
  const safeStrategy: StrategyType = ALLOWED_STRATEGIES.has(String(input.globalStrategy))
    ? (input.globalStrategy as StrategyType)
    : 'quadcode_script';
  const safeConsecutive = Math.max(2, Math.min(10, Math.round(Number(input.consecutiveCandles) || 3)));
  const safeZoom = clampChartBars(input.chartVisibleBars);
  const rawAmount = Number(input.amount);
  const safeAmount = Number.isFinite(rawAmount) && rawAmount > 0 ? Math.max(1, Math.min(100_000, rawAmount)) : 2;
  const rawStopWin = Number(input.stopWin);
  const safeStopWin = Number.isFinite(rawStopWin) && rawStopWin > 0 ? Math.max(1, Math.min(1_000_000, rawStopWin)) : 20;
  const rawStopLoss = Number(input.stopLoss);
  const safeStopLoss = Number.isFinite(rawStopLoss) && rawStopLoss > 0 ? Math.max(1, Math.min(1_000_000, rawStopLoss)) : 10;

  return {
    ownerId: uid.trim().slice(0, 128),
    backendUrl: (input.backendUrl || '').trim().slice(0, 256),
    iqEmail: (input.iqEmail || '').trim().slice(0, 160),
    iqPassword: (input.iqPassword || '').slice(0, 256),
    telegramToken: (input.telegramToken || '').trim().slice(0, 256),
    telegramChatId: (input.telegramChatId || '').trim().slice(0, 64),
    globalTimeframe: safeTf,
    globalStrategy: safeStrategy,
    globalScriptId: sanitizeFirestoreId(input.globalScriptId || 'confluencia-total-v3', 'script'),
    consecutiveCandles: safeConsecutive,
    chartVisibleBars: safeZoom,
    autoTop20Enabled: Boolean(input.autoTop20Enabled),
    operationMode: input.operationMode === 'auto_trade' ? 'auto_trade' : 'signals_only',
    marketType: input.marketType === 'digital' ? 'digital' : 'binary',
    amount: Math.round(safeAmount * 100) / 100,
    stopWin: Math.round(safeStopWin * 100) / 100,
    stopLoss: Math.round(safeStopLoss * 100) / 100,
  };
}

export function sanitizeScriptPayload(
  uid: string,
  script: QuadCodeScriptDefinition,
): {
  id: string;
  ownerId: string;
  name: string;
  shortName: string;
  language: ScriptLanguage;
  code: string;
} {
  const safeId = sanitizeFirestoreId(script.id, 'script');
  const safeName = (script.name || 'Script JavaScript').trim().slice(0, 120) || 'Script JavaScript';
  const safeShort =
    (script.shortName || safeName.slice(0, 18).toUpperCase()).trim().slice(0, 40) || 'SCRIPT JS';
  const safeLanguage: ScriptLanguage = script.language === 'lua' ? 'lua' : 'javascript';
  const safeCode = (script.code || '// Script vazio').slice(0, 65536) || '// Script vazio';

  return {
    id: safeId,
    ownerId: uid.trim().slice(0, 128),
    name: safeName,
    shortName: safeShort,
    language: safeLanguage,
    code: safeCode,
  };
}
