import {
  DEFAULT_CHART_BARS,
  MAX_CHART_BARS,
  MAX_MONITOR_SLOTS,
  MIN_CHART_BARS,
  type MonitorSlotConfig,
  type MonitorSlotStatus,
  type QuadCodeScriptDefinition,
  type SignalDirection,
  type SignalItem,
  type StrategyType,
} from '../types.ts';
import {
  evaluateConsecutiveStrategyShapes,
  evaluateSignalOutcome,
  parseSignalDate,
  splitClosedAndFormingCandles,
} from './strategy.ts';

export interface ChartPanWindow {
  startIndex: number;
  endIndex: number;
  visibleCount: number;
  clampedPanOffset: number;
  maxPanOffset: number;
  isLive: boolean;
}

/**
 * Computes the exact [startIndex, endIndex) slice window when panning horizontally
 * across the loaded candle history while respecting the configured zoom window (10..100 bars).
 * `panOffset = 0` means pinned to the rightmost (live) bar; higher values walk left into history.
 */
export function computeChartPanWindow(
  totalBars: number,
  visibleBars: number,
  panOffset: number,
): ChartPanWindow {
  const safeTotal = Math.max(0, Math.floor(totalBars));
  const safeVisible = Number.isFinite(visibleBars)
    ? Math.max(MIN_CHART_BARS, Math.min(MAX_CHART_BARS, Math.round(visibleBars)))
    : DEFAULT_CHART_BARS;

  if (safeTotal === 0) {
    return {
      startIndex: 0,
      endIndex: 0,
      visibleCount: 0,
      clampedPanOffset: 0,
      maxPanOffset: 0,
      isLive: true,
    };
  }

  const windowSize = Math.min(safeTotal, safeVisible);
  const maxPanOffset = Math.max(0, safeTotal - windowSize);
  const clampedPanOffset = Number.isFinite(panOffset)
    ? Math.max(0, Math.min(maxPanOffset, Math.round(panOffset)))
    : 0;

  const endIndex = safeTotal - clampedPanOffset;
  const startIndex = Math.max(0, endIndex - windowSize);

  return {
    startIndex,
    endIndex,
    visibleCount: endIndex - startIndex,
    clampedPanOffset,
    maxPanOffset,
    isLive: clampedPanOffset === 0,
  };
}

export interface RunningAssetOrderSummary {
  asset: string;
  direction: SignalDirection;
  count: number;
  hasCall: boolean;
  hasPut: boolean;
  latestSignal: SignalItem;
}

/**
 * Extracts currently running (PENDING) CALL / PUT orders or signals grouped by normalized asset symbol.
 * Excludes resolved (WIN, LOSS, TIE) and terminal non-running states (FAILED, UNKNOWN).
 */
export function getActiveRunningOrdersByAsset(
  signals: ReadonlyArray<SignalItem>,
): Map<string, RunningAssetOrderSummary> {
  const map = new Map<string, RunningAssetOrderSummary>();

  for (const sig of signals) {
    const status = sig.result ?? 'PENDING';
    if (status !== 'PENDING') continue;
    const asset = (sig.asset || '').trim().toUpperCase();
    if (!asset) continue;

    const existing = map.get(asset);
    if (!existing) {
      map.set(asset, {
        asset,
        direction: sig.direction,
        count: 1,
        hasCall: sig.direction === 'CALL',
        hasPut: sig.direction === 'PUT',
        latestSignal: sig,
      });
    } else {
      existing.count += 1;
      if (sig.direction === 'CALL') existing.hasCall = true;
      if (sig.direction === 'PUT') existing.hasPut = true;
    }
  }

  return map;
}

export interface Last100WinLossStats {
  totalWins: number;
  totalLosses: number;
  totalTies: number;
  totalEvaluated: number;
  winRate: number | null;
  assetsEvaluated: number;
}

/**
 * Aggregates real-time WIN / LOSS / TIE outcomes across the last `windowSize` (default 100)
 * closed candles of every active monitored asset using each asset's live strategy shapes
 * (1:1 next-candle expiration evaluation).
 */
export function computeLast100CandlesWinLoss(params: {
  slots: ReadonlyArray<MonitorSlotConfig>;
  slotStatuses: Record<string, MonitorSlotStatus | undefined>;
  signals?: ReadonlyArray<SignalItem>;
  windowSize?: number;
  nowSec?: number;
}): Last100WinLossStats {
  const { slots, slotStatuses, signals = [], windowSize = 100, nowSec } = params;
  const safeWindow = Math.max(2, Math.floor(windowSize));

  let totalWins = 0;
  let totalLosses = 0;
  let totalTies = 0;
  let assetsEvaluated = 0;

  for (const slot of slots) {
    if (!slot.enabled) continue;
    const cleanAsset = slot.asset.trim().toUpperCase();
    if (!cleanAsset) continue;

    const live = slotStatuses[slot.id];
    if (!live || live.asset.trim().toUpperCase() !== cleanAsset) continue;
    if (live.market_open === false || live.market_status === 'CLOSED') continue;

    const allCandles = Array.isArray(live.candles) ? live.candles : [];
    if (allCandles.length < 2) continue;

    // Exclude trailing forming candle(s) accurately whether candles were sliced or full-length
    let closedCandles = allCandles;
    if (
      typeof live.candle_count === 'number' &&
      typeof live.closed_candle_count === 'number' &&
      live.candle_count >= live.closed_candle_count
    ) {
      const formingCount = live.candle_count - live.closed_candle_count;
      closedCandles = formingCount > 0 ? allCandles.slice(0, -formingCount) : allCandles;
    } else {
      closedCandles = splitClosedAndFormingCandles(allCandles, nowSec).closedCandles;
    }

    if (closedCandles.length < 2) continue;

    const windowCandles = closedCandles.slice(-safeWindow);
    const windowOffsetInAll = closedCandles.length - windowCandles.length;
    assetsEvaluated += 1;

    const indexByTo = new Map<number, number>();
    for (let i = 0; i < windowCandles.length; i++) {
      indexByTo.set(windowCandles[i].to, i);
    }

    const rawShapes =
      Array.isArray(live.shapes) && live.shapes.length > 0
        ? live.shapes
        : slot.strategy === 'consecutive_3'
          ? evaluateConsecutiveStrategyShapes(windowCandles, 3)
          : [];

    const signalShapes = rawShapes.filter(
      (sh) => sh.kind === 'signal' && (sh.direction === 'CALL' || sh.direction === 'PUT'),
    );

    if (signalShapes.length > 0) {
      const seen = new Set<string>();
      for (const sh of signalShapes) {
        const dir = sh.direction;
        if (dir !== 'CALL' && dir !== 'PUT') continue;

        let localIdx: number | undefined;
        if (typeof sh.candleTo === 'number') {
          localIdx = indexByTo.get(sh.candleTo);
        } else if (typeof sh.barIndex === 'number') {
          const mapped = sh.barIndex - windowOffsetInAll;
          if (mapped >= 0 && mapped < windowCandles.length) {
            localIdx = mapped;
          }
        }

        if (localIdx === undefined || localIdx + 1 >= windowCandles.length) continue;

        const entryCandle = windowCandles[localIdx];
        const exitCandle = windowCandles[localIdx + 1];
        const dedupeKey = `${entryCandle.to}:${dir}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        const outcome = evaluateSignalOutcome(dir, entryCandle.close, exitCandle.close);
        if (outcome === 'WIN') totalWins += 1;
        else if (outcome === 'LOSS') totalLosses += 1;
        else if (outcome === 'TIE') totalTies += 1;
      }
    } else if (slot.strategy === 'custom_backend' && signals.length > 0) {
      // Backend-only strategy fallback: count resolved server signals whose entry falls in the last 100 closed candles
      const minTo = windowCandles[0].to;
      const maxTo = windowCandles[windowCandles.length - 1].to;
      for (const sig of signals) {
        if (sig.asset.trim().toUpperCase() !== cleanAsset) continue;
        if (sig.result !== 'WIN' && sig.result !== 'LOSS' && sig.result !== 'TIE') continue;
        const sigSec =
          typeof sig.entry_candle_to === 'number' && sig.entry_candle_to > 0
            ? sig.entry_candle_to
            : Math.floor(parseSignalDate(sig.timestamp).getTime() / 1000);
        if (sigSec < minTo || sigSec > maxTo) continue;
        if (sig.result === 'WIN') totalWins += 1;
        else if (sig.result === 'LOSS') totalLosses += 1;
        else totalTies += 1;
      }
    }
  }

  const decided = totalWins + totalLosses;
  const winRate = decided > 0 ? (totalWins / decided) * 100 : null;

  return {
    totalWins,
    totalLosses,
    totalTies,
    totalEvaluated: decided + totalTies,
    winRate,
    assetsEvaluated,
  };
}

/**
 * Filters the signal/order history strictly to:
 * 1) Currently monitored assets (`activeAssets`), AND
 * 2) Signals recorded from the timestamp when the user clicked `Iniciar` (`sessionStartedAtMs`),
 *    excluding any pre-existing backend signals snapshotted prior to clicking `Iniciar`.
 * Pausing preserves the session timestamp (keeping the history intact); clicking `Iniciar` again
 * advances `sessionStartedAtMs` and updates `excludedSignalIds`, resetting the history to zero.
 */
export function filterSessionSignals(params: {
  signals: ReadonlyArray<SignalItem>;
  activeAssets: ReadonlySet<string>;
  sessionStartedAtMs: number | null;
  excludedSignalIds?: ReadonlySet<string>;
}): SignalItem[] {
  const { signals, activeAssets, sessionStartedAtMs, excludedSignalIds } = params;
  if (sessionStartedAtMs === null || activeAssets.size === 0 || signals.length === 0) {
    return [];
  }

  // Allow 1.5s clock rounding tolerance for newly generated server signals not in excludedSignalIds
  const minTimestampMs = sessionStartedAtMs > 0 ? sessionStartedAtMs - 1500 : 0;

  return signals.filter((sig) => {
    const cleanAsset = (sig.asset || '').trim().toUpperCase();
    if (!cleanAsset || !activeAssets.has(cleanAsset)) return false;
    if (excludedSignalIds?.has(sig.id)) return false;
    if (minTimestampMs > 0) {
      const tsMs = parseSignalDate(sig.timestamp).getTime();
      if (!Number.isFinite(tsMs) || tsMs < minTimestampMs) return false;
    }
    return true;
  });
}

/**
 * Returns the canonical display name for the globally standardized strategy/script.
 */
export function getStandardStrategyDisplayName(params: {
  strategy: StrategyType;
  scriptId: string;
  scripts: ReadonlyArray<QuadCodeScriptDefinition>;
  consecutiveCandles?: number;
}): string {
  const { strategy, scriptId, scripts, consecutiveCandles = 3 } = params;
  if (strategy === 'quadcode_script') {
    const found = scripts.find((s) => s.id === scriptId) ?? scripts[0];
    return found?.shortName || found?.name || 'Script JS';
  }
  if (strategy === 'sma100_macd_rsi') return 'SMA 100 + MACD + RSI';
  if (strategy === 'consecutive_candles') return `Velas ${consecutiveCandles}x`;
  if (strategy === 'consecutive_3') return 'Backend 3x';
  return 'Score Pro V5';
}

/**
 * Resolves the effective max monitor slot limit for the UI.
 * Never lowers the frontend cap below `MAX_MONITOR_SLOTS` (40), while dynamically scaling up
 * (capped at 60) if a backend advertises a higher `max_assets` limit.
 */
export function resolveMaxMonitorSlots(reportedMax?: number | null): number {
  if (
    typeof reportedMax === 'number' &&
    Number.isFinite(reportedMax) &&
    reportedMax >= MAX_MONITOR_SLOTS
  ) {
    return Math.min(60, Math.floor(reportedMax));
  }
  return MAX_MONITOR_SLOTS;
}

/**
 * Normalizes and validates an asset symbol from manual input or IQ Option catalog payloads
 * (supports OTC hyphens, forex slashes, index spaces, ampersands, colons, dots, and plus signs).
 */
export function normalizeAssetSymbolInput(rawSymbol: string): string | null {
  const clean = rawSymbol.trim().replace(/\s+/g, ' ').toUpperCase();
  if (!clean || !/^[A-Z0-9._/:&+ -]{2,36}$/.test(clean)) {
    return null;
  }
  return clean;
}


