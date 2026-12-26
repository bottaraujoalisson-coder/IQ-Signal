import type {
  Candle,
  ClosedCandleConditionsSummary,
  MarketOpenStatus,
  MonitorSlotConfig,
  MonitorSlotStatus,
  QuadCodeScriptDefinition,
  ScriptPlotLine,
  ScriptShapeEvent,
  SignalDirection,
  StatusResponse,
} from '../types.ts';
import {
  extractLiveScriptSignal,
  type LiveScriptSignalMatch,
} from './quadcodeEngine.ts';
import { evaluateStrategyScript } from './jsScriptEngine.ts';
import {
  buildConsecutiveConditionsSummary,
  evaluateConsecutiveStrategy,
  evaluateConsecutiveStrategyShapes,
  evaluateSma100MacdRsiStrategy,
  sliceShapesToWindow,
  splitClosedAndFormingCandles,
} from './strategy.ts';

/** Matches server.py INITIAL_CANDLES = 350 while keeping all STATUS_CANDLES = 310 + live rollover bars */
export const EXTERNAL_MAX_CANDLES_IN_MEMORY = 350;
export const CHART_VISIBLE_BARS = 100;

export interface RawExternalCandle {
  time?: number | string | null;
  from?: number | string | null;
  to?: number | string | null;
  open?: number | string | null;
  high?: number | string | null;
  low?: number | string | null;
  close?: number | string | null;
  max?: number | string | null;
  min?: number | string | null;
  volume?: number | string | null;
}

export interface SlotIndicatorEvaluation {
  plots: ScriptPlotLine[];
  shapes: ScriptShapeEvent[];
  conditionsSummary: ClosedCandleConditionsSummary | null;
  closedCandleCount: number;
  scriptName?: string;
  lastPattern: string | null;
  lastSignal: SignalDirection | null;
  liveTrigger: LiveScriptSignalMatch | null;
  error: string | null;
  overlayLineCount: number;
  visibleShapeCount: number;
  totalShapeCount: number;
  callCount: number;
  putCount: number;
  resultCount: number;
}

export interface InitialDiagnosticSummary {
  asset: string;
  receivedFromStatus: number;
  inMemoryCount: number;
  strategyLabel: string;
  overlayLineCount: number;
  totalAlerts: number;
  callCount: number;
  putCount: number;
  resultCount: number;
  error: string | null;
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normalizeUnixSeconds(val: number): number {
  return val > 1e12 ? Math.floor(val / 1000) : Math.floor(val);
}

/**
 * Normalizes a candle coming from external Flask/Python (`{ time, from, to, open, high, low, close, volume }`)
 * or raw IQ Option payloads (`{ min, max }`) into the canonical `Candle` structure expected by
 * both `evaluateQuadCodeScript` and `CandleVisualizer`.
 */
export function normalizeExternalCandle(
  raw: RawExternalCandle | Candle | null | undefined,
  timeframeSec = 60,
): Candle | null {
  if (!raw || typeof raw !== 'object') return null;

  const open = toFiniteNumber(raw.open);
  const close = toFiniteNumber(raw.close);
  if (open === null || close === null) return null;

  const rawHigh = toFiniteNumber(raw.high ?? (raw as RawExternalCandle).max);
  const rawLow = toFiniteNumber(raw.low ?? (raw as RawExternalCandle).min);
  const high = rawHigh !== null ? Math.max(rawHigh, open, close) : Math.max(open, close);
  const low = rawLow !== null ? Math.min(rawLow, open, close) : Math.min(open, close);
  const volume = toFiniteNumber(raw.volume);

  const safeTf = Math.max(1, Math.floor(timeframeSec || 60));
  const toRaw = toFiniteNumber(raw.to);
  const fromRaw = toFiniteNumber((raw as RawExternalCandle).from);
  const timeRaw = toFiniteNumber((raw as RawExternalCandle).time);

  let toSec: number | null = null;
  if (toRaw !== null && toRaw > 0) {
    toSec = normalizeUnixSeconds(toRaw);
  } else if (fromRaw !== null && fromRaw > 0) {
    toSec = normalizeUnixSeconds(fromRaw) + safeTf;
  } else if (timeRaw !== null && timeRaw > 0) {
    // External backends often expose candle open timestamp as `time`
    toSec = normalizeUnixSeconds(timeRaw);
  }

  if (toSec === null || toSec <= 0) return null;

  const candle: Candle = {
    open,
    close,
    high,
    low,
    to: toSec,
  };
  if (volume !== null) {
    candle.volume = volume;
  }
  if (fromRaw !== null && fromRaw > 0) {
    candle.from = normalizeUnixSeconds(fromRaw);
  }
  if (timeRaw !== null && timeRaw > 0) {
    candle.time = normalizeUnixSeconds(timeRaw);
  }
  return candle;
}

/**
 * Normalizes, deduplicates by `to`, and sorts chronologically an array of external candles
 * while preserving full 310+ bar history (up to `maxCandles`) for EMA 200 / ATR / S/R calculations.
 */
export function normalizeExternalCandles(
  rawList: ReadonlyArray<RawExternalCandle | Candle> | null | undefined,
  timeframeSec = 60,
  maxCandles = EXTERNAL_MAX_CANDLES_IN_MEMORY,
): Candle[] {
  if (!Array.isArray(rawList) || rawList.length === 0) return [];
  const byTo = new Map<number, Candle>();
  for (const item of rawList) {
    const c = normalizeExternalCandle(item, timeframeSec);
    if (c) {
      byTo.set(c.to, c);
    }
  }
  const sorted = Array.from(byTo.values()).sort((a, b) => a.to - b.to);
  return sorted.length > maxCandles ? sorted.slice(-maxCandles) : sorted;
}

/**
 * Merges incoming candles (and optional `lastCandle`) into an existing in-memory candle history
 * without ever discarding older historical bars needed for EMA 200 / S/R Macro / ATR calculations.
 */
export function mergeExternalCandles(
  existing: ReadonlyArray<Candle>,
  incoming: ReadonlyArray<RawExternalCandle | Candle> | null | undefined,
  lastCandleRaw: RawExternalCandle | Candle | null | undefined,
  timeframeSec = 60,
  maxCandles = EXTERNAL_MAX_CANDLES_IN_MEMORY,
): Candle[] {
  const byTo = new Map<number, Candle>();
  for (const c of existing) {
    byTo.set(c.to, c);
  }
  if (Array.isArray(incoming)) {
    for (const raw of incoming) {
      const c = normalizeExternalCandle(raw, timeframeSec);
      if (c) {
        byTo.set(c.to, c);
      }
    }
  }
  const single = normalizeExternalCandle(lastCandleRaw, timeframeSec);
  if (single) {
    byTo.set(single.to, single);
  }
  const sorted = Array.from(byTo.values()).sort((a, b) => a.to - b.to);
  return sorted.length > maxCandles ? sorted.slice(-maxCandles) : sorted;
}

export function buildCandlesSignature(candles: ReadonlyArray<Candle>): string {
  if (candles.length === 0) return 'empty';
  const first = candles[0];
  const prev = candles.length >= 2 ? candles[candles.length - 2] : null;
  const last = candles[candles.length - 1];
  const prevPart = prev ? `${prev.to}:${prev.close}` : 'noprev';
  return `${candles.length}:${first.to}:${prevPart}:${last.to}:${last.open}:${last.high}:${last.low}:${last.close}:${last.volume ?? ''}`;
}

export interface ExtractedAssetStatusFrame {
  asset: string;
  timeframe: number;
  rawCandles: ReadonlyArray<RawExternalCandle | Candle>;
  rawLastCandle: RawExternalCandle | Candle | null | undefined;
  assetError: string | null;
  marketOpen: boolean;
  marketStatus: MarketOpenStatus;
}

export function isClosedOrUnavailableErrorText(errorMsg: string | null | undefined): boolean {
  if (!errorMsg) return false;
  return /fechad|closed|suspens|opcode|inexist|nenhuma vela|indispon|not found|sem preg/i.test(
    errorMsg,
  );
}

/**
 * Extracts strictly isolated per-asset candle buffers, latest candles, and isolated error states
 * from Flask `server.py` `GET /api/status` (`candles_by_asset`, `last_candle_by_asset`, `asset_errors`, `assets`).
 * Never leaks one asset's candles into another asset.
 */
export function extractMultiAssetStatusFrames(
  status: Pick<
    StatusResponse,
    | 'asset'
    | 'assets'
    | 'timeframe'
    | 'candles'
    | 'last_candle'
    | 'candles_by_asset'
    | 'last_candle_by_asset'
    | 'asset_errors'
  >,
): {
  hasMultiAssetPayload: boolean;
  focusedAsset: string;
  timeframe: number;
  frames: ExtractedAssetStatusFrame[];
} {
  const timeframe = Math.max(1, Math.floor(status.timeframe || 60));
  const focusedAsset = (status.asset || '').trim().toUpperCase();

  const hasCandlesMap =
    Boolean(status.candles_by_asset) &&
    typeof status.candles_by_asset === 'object' &&
    !Array.isArray(status.candles_by_asset);
  const hasLastCandleMap =
    Boolean(status.last_candle_by_asset) &&
    typeof status.last_candle_by_asset === 'object' &&
    !Array.isArray(status.last_candle_by_asset);
  const hasErrorsMap =
    Boolean(status.asset_errors) &&
    typeof status.asset_errors === 'object' &&
    !Array.isArray(status.asset_errors);
  const hasAssetsList = Array.isArray(status.assets);

  const hasMultiAssetPayload =
    hasCandlesMap || hasLastCandleMap || hasErrorsMap || hasAssetsList;

  const candlesByAsset = new Map<string, ReadonlyArray<RawExternalCandle | Candle>>();
  const lastCandleByAsset = new Map<string, RawExternalCandle | Candle | null>();
  const assetErrors = new Map<string, string>();
  const orderedSymbols: string[] = [];
  const seenSymbols = new Set<string>();

  const registerSymbol = (rawSym: string | null | undefined) => {
    const clean = (rawSym || '').trim().toUpperCase();
    if (!clean || seenSymbols.has(clean)) return;
    seenSymbols.add(clean);
    orderedSymbols.push(clean);
  };

  if (hasAssetsList && status.assets) {
    for (const sym of status.assets) {
      if (typeof sym === 'string') registerSymbol(sym);
    }
  }

  if (hasCandlesMap && status.candles_by_asset) {
    for (const [rawKey, list] of Object.entries(status.candles_by_asset)) {
      const clean = rawKey.trim().toUpperCase();
      if (!clean) continue;
      registerSymbol(clean);
      if (Array.isArray(list)) {
        candlesByAsset.set(clean, list);
      }
    }
  }

  if (hasLastCandleMap && status.last_candle_by_asset) {
    for (const [rawKey, item] of Object.entries(status.last_candle_by_asset)) {
      const clean = rawKey.trim().toUpperCase();
      if (!clean) continue;
      registerSymbol(clean);
      lastCandleByAsset.set(clean, item ?? null);
    }
  }

  if (hasErrorsMap && status.asset_errors) {
    for (const [rawKey, errVal] of Object.entries(status.asset_errors)) {
      const clean = rawKey.trim().toUpperCase();
      if (!clean) continue;
      registerSymbol(clean);
      if (typeof errVal === 'string' && errVal.trim().length > 0) {
        assetErrors.set(clean, errVal.trim());
      }
    }
  }

  if (focusedAsset) {
    registerSymbol(focusedAsset);
  }

  const frames: ExtractedAssetStatusFrame[] = orderedSymbols.map((sym) => {
    const hasExplicitCandles = candlesByAsset.has(sym);
    const rawCandles = hasExplicitCandles
      ? candlesByAsset.get(sym) ?? []
      : sym === focusedAsset && Array.isArray(status.candles)
        ? status.candles
        : [];

    const hasExplicitLast = lastCandleByAsset.has(sym);
    const rawLastCandle = hasExplicitLast
      ? lastCandleByAsset.get(sym)
      : sym === focusedAsset
        ? status.last_candle ?? null
        : null;

    const assetError = assetErrors.get(sym) ?? null;
    const hasNoCandles = rawCandles.length === 0 && !rawLastCandle;
    const isClosed =
      assetError !== null && (hasNoCandles || isClosedOrUnavailableErrorText(assetError));

    return {
      asset: sym,
      timeframe,
      rawCandles,
      rawLastCandle,
      assetError,
      marketOpen: !isClosed,
      marketStatus: isClosed ? 'CLOSED' : 'OPEN',
    };
  });

  return {
    hasMultiAssetPayload,
    focusedAsset,
    timeframe,
    frames,
  };
}

/**
 * Detects if two candle series are exact duplicates (e.g., an external single-asset backend
 * ignored the `?asset=` query param and returned the primary asset's candles for a different ticker).
 */
export function areCandleSeriesIdentical(
  a: ReadonlyArray<Candle>,
  b: ReadonlyArray<Candle>,
  sampleCount = 5,
): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const n = Math.min(sampleCount, a.length, b.length);
  if (n < 2) {
    const ca = a[a.length - 1];
    const cb = b[b.length - 1];
    return (
      ca.to === cb.to &&
      Math.abs(ca.open - cb.open) < 1e-9 &&
      Math.abs(ca.high - cb.high) < 1e-9 &&
      Math.abs(ca.low - cb.low) < 1e-9 &&
      Math.abs(ca.close - cb.close) < 1e-9
    );
  }

  for (let k = 1; k <= n; k++) {
    const ca = a[a.length - k];
    const cb = b[b.length - k];
    if (
      ca.to !== cb.to ||
      Math.abs(ca.open - cb.open) > 1e-9 ||
      Math.abs(ca.high - cb.high) > 1e-9 ||
      Math.abs(ca.low - cb.low) > 1e-9 ||
      Math.abs(ca.close - cb.close) > 1e-9
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Validates that a `/api/candles?asset=X` response genuinely belongs to `requestedAsset` and was
 * not accidentally cloned from another `referenceAsset` by a single-asset external backend.
 */
export function validateAssetCandlesResponse(params: {
  requestedAsset: string;
  returnedAsset?: string | null;
  candles: ReadonlyArray<Candle>;
  referenceAsset?: string | null;
  referenceCandles?: ReadonlyArray<Candle> | null;
}): { ok: true } | { ok: false; reason: 'asset_mismatch' | 'cloned_from_primary' | 'empty' } {
  const reqClean = params.requestedAsset.trim().toUpperCase();
  if (!reqClean || params.candles.length === 0) {
    return { ok: false, reason: 'empty' };
  }

  const retClean = (params.returnedAsset ?? '').trim().toUpperCase();
  if (retClean && retClean !== reqClean) {
    return { ok: false, reason: 'asset_mismatch' };
  }

  const refClean = (params.referenceAsset ?? '').trim().toUpperCase();
  if (
    refClean &&
    refClean !== reqClean &&
    Array.isArray(params.referenceCandles) &&
    params.referenceCandles.length > 0 &&
    areCandleSeriesIdentical(params.candles, params.referenceCandles)
  ) {
    return { ok: false, reason: 'cloned_from_primary' };
  }

  return { ok: true };
}

/**
 * Finds the exact configured slot matching an incoming server monitor status without ever
 * assigning one asset's data to a slot configured for a different asset.
 */
export function findMatchingSlotsForMonitor(
  monitor: Pick<MonitorSlotStatus, 'id' | 'asset' | 'timeframe'>,
  slots: ReadonlyArray<MonitorSlotConfig>,
): MonitorSlotConfig[] {
  const monAsset = (monitor.asset || '').trim().toUpperCase();
  if (!monAsset) return [];

  const exactIdMatch = slots.find(
    (s) => s.id === monitor.id && s.asset.trim().toUpperCase() === monAsset,
  );
  if (exactIdMatch) {
    return [exactIdMatch];
  }

  const sameAssetAndTf = slots.filter(
    (s) => s.asset.trim().toUpperCase() === monAsset && s.timeframe === monitor.timeframe,
  );
  if (sameAssetAndTf.length > 0) {
    return sameAssetAndTf;
  }

  return slots.filter((s) => s.asset.trim().toUpperCase() === monAsset);
}

/**
 * Evaluates the active strategy's overlay lines, chart alert shapes, closed-candle condition summary,
 * and live signal trigger strictly on CLOSED candles (never painting patterns, signals, or WIN/LOSS
 * on an open forming candle, and never firing during a pre-close window).
 */
export function evaluateSlotFromCandles(
  slot: MonitorSlotConfig | undefined,
  candles: Candle[],
  scripts: QuadCodeScriptDefinition[],
  visibleBars = CHART_VISIBLE_BARS,
  nowSec?: number,
): SlotIndicatorEvaluation {
  if (candles.length === 0) {
    return {
      plots: [],
      shapes: [],
      conditionsSummary: null,
      closedCandleCount: 0,
      lastPattern: null,
      lastSignal: null,
      liveTrigger: null,
      error: null,
      overlayLineCount: 0,
      visibleShapeCount: 0,
      totalShapeCount: 0,
      callCount: 0,
      putCount: 0,
      resultCount: 0,
    };
  }

  const { closedCandles, closedCount } = splitClosedAndFormingCandles(candles, nowSec);
  const strategy = slot?.strategy ?? 'quadcode_script';

  if (strategy === 'quadcode_script') {
    const activeScript =
      scripts.find((s) => s.id === slot?.scriptId) ?? scripts[0];
    if (!activeScript || !activeScript.code.trim()) {
      return {
        plots: [],
        shapes: [],
        conditionsSummary: null,
        closedCandleCount: closedCount,
        lastPattern: null,
        lastSignal: null,
        liveTrigger: null,
        error: 'Nenhum script QuadCode válido selecionado.',
        overlayLineCount: 0,
        visibleShapeCount: 0,
        totalShapeCount: 0,
        callCount: 0,
        putCount: 0,
        resultCount: 0,
      };
    }

    const evalRes = evaluateStrategyScript(activeScript.code, candles, {
      closedBarCount: closedCount,
      language: activeScript.language,
    });
    if (!evalRes.ok) {
      return {
        plots: [],
        shapes: [],
        conditionsSummary: null,
        closedCandleCount: closedCount,
        scriptName: activeScript.shortName || activeScript.name,
        lastPattern: null,
        lastSignal: null,
        liveTrigger: null,
        error: evalRes.error || 'Erro ao executar script JavaScript.',
        overlayLineCount: 0,
        visibleShapeCount: 0,
        totalShapeCount: 0,
        callCount: 0,
        putCount: 0,
        resultCount: 0,
      };
    }

    const visiblePlots = evalRes.plots.map((pl) => ({
      ...pl,
      values: pl.values.slice(-visibleBars),
    }));
    const visibleShapes = sliceShapesToWindow(
      evalRes.shapes,
      candles.length,
      visibleBars,
      candles,
    );

    const resultCount = evalRes.shapes.filter((s) => s.kind === 'result').length;
    const liveTrigger = extractLiveScriptSignal(evalRes, candles, closedCount);

    return {
      plots: visiblePlots,
      shapes: visibleShapes,
      conditionsSummary: evalRes.conditionsSummary ?? null,
      closedCandleCount: closedCount,
      scriptName:
        evalRes.shortName || evalRes.instrumentName || activeScript.shortName || activeScript.name,
      lastPattern: evalRes.summary.latestPattern,
      lastSignal: liveTrigger?.direction ?? evalRes.latestSignal,
      liveTrigger,
      error: null,
      overlayLineCount: evalRes.plots.length,
      visibleShapeCount: visibleShapes.length,
      totalShapeCount: evalRes.shapes.length,
      callCount: evalRes.summary.totalCalls,
      putCount: evalRes.summary.totalPuts,
      resultCount,
    };
  }

  if (strategy === 'sma100_macd_rsi') {
    const smaRes = evaluateSma100MacdRsiStrategy(closedCandles);
    const formingPad = Math.max(0, candles.length - closedCandles.length);
    const alignedPlots = smaRes.plots.map((pl) => ({
      ...pl,
      values:
        formingPad > 0
          ? [...pl.values, ...new Array<number | null>(formingPad).fill(null)]
          : pl.values,
    }));
    const visiblePlots = alignedPlots.map((pl) => ({
      ...pl,
      values: pl.values.slice(-visibleBars),
    }));
    const visibleShapes = sliceShapesToWindow(
      smaRes.shapes,
      candles.length,
      visibleBars,
      candles,
    );
    const callCount = smaRes.shapes.filter((s) => s.kind === 'signal' && s.direction === 'CALL').length;
    const putCount = smaRes.shapes.filter((s) => s.kind === 'signal' && s.direction === 'PUT').length;
    const resultCount = smaRes.shapes.filter((s) => s.kind === 'result').length;
    const lastClosedBar = closedCandles[closedCandles.length - 1];
    const lastSigShape = [...smaRes.shapes].reverse().find((s) => s.kind === 'signal' && s.direction);
    const liveTrigger: LiveScriptSignalMatch | null =
      smaRes.direction && lastClosedBar
        ? {
            direction: smaRes.direction,
            signalBarTo: lastClosedBar.to,
            mode: 'confirmed_close',
            label: smaRes.direction,
          }
        : null;

    return {
      plots: visiblePlots,
      shapes: visibleShapes,
      conditionsSummary: smaRes.conditionsSummary,
      closedCandleCount: closedCount,
      lastPattern: null,
      lastSignal: smaRes.direction ?? lastSigShape?.direction ?? null,
      liveTrigger,
      error: null,
      overlayLineCount: smaRes.plots.length,
      visibleShapeCount: visibleShapes.length,
      totalShapeCount: smaRes.shapes.length,
      callCount,
      putCount,
      resultCount,
    };
  }

  if (strategy === 'consecutive_candles') {
    const threshold = slot?.consecutiveCandles ?? 3;
    const allShapes = evaluateConsecutiveStrategyShapes(closedCandles, threshold);
    const visibleShapes = sliceShapesToWindow(allShapes, candles.length, visibleBars, candles);
    const currentDir = evaluateConsecutiveStrategy(closedCandles, threshold);
    const conditionsSummary = buildConsecutiveConditionsSummary(closedCandles, threshold);
    const callCount = allShapes.filter((s) => s.kind === 'signal' && s.direction === 'CALL').length;
    const putCount = allShapes.filter((s) => s.kind === 'signal' && s.direction === 'PUT').length;
    const resultCount = allShapes.filter((s) => s.kind === 'result').length;
    const lastClosedBar = closedCandles[closedCandles.length - 1];
    const lastSigShape = [...allShapes].reverse().find((s) => s.kind === 'signal' && s.direction);
    const liveTrigger: LiveScriptSignalMatch | null =
      currentDir && lastClosedBar
        ? {
            direction: currentDir,
            signalBarTo: lastClosedBar.to,
            mode: 'confirmed_close',
            label: currentDir,
          }
        : null;

    return {
      plots: [],
      shapes: visibleShapes,
      conditionsSummary,
      closedCandleCount: closedCount,
      lastPattern: null,
      lastSignal: currentDir ?? lastSigShape?.direction ?? null,
      liveTrigger,
      error: null,
      overlayLineCount: 0,
      visibleShapeCount: visibleShapes.length,
      totalShapeCount: allShapes.length,
      callCount,
      putCount,
      resultCount,
    };
  }

  return {
    plots: [],
    shapes: [],
    conditionsSummary: null,
    closedCandleCount: closedCount,
    lastPattern: null,
    lastSignal: null,
    liveTrigger: null,
    error: null,
    overlayLineCount: 0,
    visibleShapeCount: 0,
    totalShapeCount: 0,
    callCount: 0,
    putCount: 0,
    resultCount: 0,
  };
}

export function formatInitialDiagnosticLog(summary: InitialDiagnosticSummary): string {
  const errText = summary.error ? `Erro: ${summary.error}` : 'Erros: nenhum';
  return (
    `Diagnóstico inicial [${summary.asset || 'ATIVO'}]: ` +
    `${summary.receivedFromStatus} velas recebidas de /api/status · ` +
    `${summary.inMemoryCount} em memória · ` +
    `${summary.strategyLabel}: ${summary.overlayLineCount} linhas overlay, ` +
    `${summary.totalAlerts} alertas (${summary.callCount} CALL / ${summary.putCount} PUT / ${summary.resultCount} WIN-LOSS-EMP) · ` +
    errText
  );
}
