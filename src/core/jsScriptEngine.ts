import type {
  Candle,
  ClosedCandleConditionsSummary,
  ScriptEvaluationResult,
  ScriptLanguage,
  ScriptPlotLine,
  ScriptShapeEvent,
  SignalDirection,
  StrategyConditionItem,
} from '../types.ts';
import { evaluateQuadCodeScript } from './quadcodeEngine.ts';
import { getCandleDirection } from './strategy.ts';

export type NumericSeries = Array<number | null>;

const MAX_JS_SCRIPT_LENGTH = 65_536;
const MAX_PLOTS = 12;
const MAX_SHAPES = 800;

const FORBIDDEN_IDENTIFIERS_RE =
  /\b(window|document|globalThis|self|top|parent|frames|process|require|module|exports|fetch|XMLHttpRequest|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|navigator|history|cookie|importScripts|Function|eval|Proxy|Reflect|__proto__|constructor)\b/;

function stripStringsAndComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/`(?:\\.|[^`\\])*`/g, '""')
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
}

/**
 * Detects whether a script uses legacy QuadCode Lua syntax so existing Lua scripts
 * continue working seamlessly alongside the new JavaScript engine.
 */
export function isLegacyLuaScript(code: string): boolean {
  const trimmed = code.trim();
  if (!trimmed) return false;
  if (/^\s*instrument\s*\{/m.test(trimmed)) return true;
  if (/\binput_group\s*\{/.test(trimmed)) return true;
  if (/\bplot_shape\s*(\(|\{)/.test(trimmed)) return true;
  if (/\blocal\s+[a-zA-Z_]\w*\s*=/.test(trimmed) && /\bthen\b/.test(trimmed)) return true;
  if (/~=\s*nil/.test(trimmed)) return true;
  return false;
}

function toFinite(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function calcSma(src: ReadonlyArray<number | null>, period: number): NumericSeries {
  const p = Math.max(1, Math.floor(period));
  const out: NumericSeries = new Array(src.length).fill(null);
  let sum = 0;
  let validInWindow = 0;

  for (let i = 0; i < src.length; i++) {
    const cur = toFinite(src[i]);
    if (cur !== null) {
      sum += cur;
      validInWindow += 1;
    }
    if (i >= p) {
      const prev = toFinite(src[i - p]);
      if (prev !== null) {
        sum -= prev;
        validInWindow -= 1;
      }
    }
    if (i >= p - 1 && validInWindow === p) {
      out[i] = sum / p;
    }
  }
  return out;
}

export function calcEma(src: ReadonlyArray<number | null>, period: number): NumericSeries {
  const p = Math.max(1, Math.floor(period));
  const out: NumericSeries = new Array(src.length).fill(null);
  const alpha = 2 / (p + 1);
  let seedSum = 0;
  let seedCount = 0;
  let prevEma: number | null = null;

  for (let i = 0; i < src.length; i++) {
    const v = toFinite(src[i]);
    if (v === null) {
      out[i] = null;
      continue;
    }
    if (prevEma === null) {
      seedSum += v;
      seedCount += 1;
      if (seedCount === p) {
        prevEma = seedSum / p;
        out[i] = prevEma;
      }
    } else {
      prevEma = v * alpha + prevEma * (1 - alpha);
      out[i] = prevEma;
    }
  }
  return out;
}

export function calcRma(src: ReadonlyArray<number | null>, period: number): NumericSeries {
  const p = Math.max(1, Math.floor(period));
  const out: NumericSeries = new Array(src.length).fill(null);
  const alpha = 1 / p;
  let seedSum = 0;
  let seedCount = 0;
  let prevRma: number | null = null;

  for (let i = 0; i < src.length; i++) {
    const v = toFinite(src[i]);
    if (v === null) {
      out[i] = null;
      continue;
    }
    if (prevRma === null) {
      seedSum += v;
      seedCount += 1;
      if (seedCount === p) {
        prevRma = seedSum / p;
        out[i] = prevRma;
      }
    } else {
      prevRma = v * alpha + prevRma * (1 - alpha);
      out[i] = prevRma;
    }
  }
  return out;
}

export function calcStdev(src: ReadonlyArray<number | null>, period: number): NumericSeries {
  const p = Math.max(1, Math.floor(period));
  const out: NumericSeries = new Array(src.length).fill(null);
  for (let i = p - 1; i < src.length; i++) {
    let sum = 0;
    let valid = true;
    for (let j = i - p + 1; j <= i; j++) {
      const v = toFinite(src[j]);
      if (v === null) {
        valid = false;
        break;
      }
      sum += v;
    }
    if (!valid) continue;
    const mean = sum / p;
    let sq = 0;
    for (let j = i - p + 1; j <= i; j++) {
      const diff = (src[j] as number) - mean;
      sq += diff * diff;
    }
    out[i] = Math.sqrt(sq / p);
  }
  return out;
}

export function calcRsi(src: ReadonlyArray<number | null>, period = 14): NumericSeries {
  const p = Math.max(2, Math.floor(period));
  const gains: NumericSeries = new Array(src.length).fill(null);
  const losses: NumericSeries = new Array(src.length).fill(null);

  for (let i = 1; i < src.length; i++) {
    const cur = toFinite(src[i]);
    const prev = toFinite(src[i - 1]);
    if (cur === null || prev === null) continue;
    const diff = cur - prev;
    gains[i] = diff > 0 ? diff : 0;
    losses[i] = diff < 0 ? -diff : 0;
  }

  const avgGain = calcRma(gains, p);
  const avgLoss = calcRma(losses, p);
  const out: NumericSeries = new Array(src.length).fill(null);

  for (let i = 0; i < src.length; i++) {
    const g = avgGain[i];
    const l = avgLoss[i];
    if (g === null || l === null) continue;
    if (l === 0) {
      out[i] = g === 0 ? 50 : 100;
    } else {
      const rs = g / l;
      out[i] = 100 - 100 / (1 + rs);
    }
  }
  return out;
}

export function calcMacd(
  src: ReadonlyArray<number | null>,
  fast = 12,
  slow = 26,
  signalPeriod = 9,
): { line: NumericSeries; signal: NumericSeries; hist: NumericSeries } {
  const ef = calcEma(src, fast);
  const es = calcEma(src, slow);
  const line: NumericSeries = src.map((_, i) =>
    ef[i] !== null && es[i] !== null ? (ef[i] as number) - (es[i] as number) : null,
  );
  const signal = calcEma(line, signalPeriod);
  const hist: NumericSeries = line.map((v, i) =>
    v !== null && signal[i] !== null ? v - (signal[i] as number) : null,
  );
  return { line, signal, hist };
}

export function calcBollinger(
  src: ReadonlyArray<number | null>,
  period = 20,
  mult = 2.0,
): { mid: NumericSeries; upper: NumericSeries; lower: NumericSeries; pct: NumericSeries } {
  const mid = calcSma(src, period);
  const dev = calcStdev(src, period);
  const upper: NumericSeries = new Array(src.length).fill(null);
  const lower: NumericSeries = new Array(src.length).fill(null);
  const pct: NumericSeries = new Array(src.length).fill(null);

  for (let i = 0; i < src.length; i++) {
    const m = mid[i];
    const d = dev[i];
    const v = toFinite(src[i]);
    if (m === null || d === null) continue;
    const up = m + mult * d;
    const dn = m - mult * d;
    upper[i] = up;
    lower[i] = dn;
    if (v !== null) {
      const width = Math.max(up - dn, 1e-9);
      pct[i] = ((v - dn) / width) * 100;
    }
  }
  return { mid, upper, lower, pct };
}

export function calcAtr(candles: ReadonlyArray<Candle>, period = 14): NumericSeries {
  const tr: NumericSeries = candles.map((c, i) => {
    const hl = c.high - c.low;
    if (i === 0) return hl;
    const prevClose = candles[i - 1].close;
    return Math.max(hl, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
  });
  return calcRma(tr, period);
}

export function calcHighest(src: ReadonlyArray<number | null>, period: number): NumericSeries {
  const p = Math.max(1, Math.floor(period));
  const out: NumericSeries = new Array(src.length).fill(null);
  for (let i = p - 1; i < src.length; i++) {
    let best = -Infinity;
    let valid = true;
    for (let j = i - p + 1; j <= i; j++) {
      const v = toFinite(src[j]);
      if (v === null) {
        valid = false;
        break;
      }
      if (v > best) best = v;
    }
    if (valid && Number.isFinite(best)) {
      out[i] = best;
    }
  }
  return out;
}

export function calcLowest(src: ReadonlyArray<number | null>, period: number): NumericSeries {
  const p = Math.max(1, Math.floor(period));
  const out: NumericSeries = new Array(src.length).fill(null);
  for (let i = p - 1; i < src.length; i++) {
    let best = Infinity;
    let valid = true;
    for (let j = i - p + 1; j <= i; j++) {
      const v = toFinite(src[j]);
      if (v === null) {
        valid = false;
        break;
      }
      if (v < best) best = v;
    }
    if (valid && Number.isFinite(best)) {
      out[i] = best;
    }
  }
  return out;
}

function seriesAt(series: ReadonlyArray<number | null> | number, index: number): number | null {
  if (typeof series === 'number') {
    return Number.isFinite(series) ? series : null;
  }
  if (!Array.isArray(series) || index < 0 || index >= series.length) return null;
  return toFinite(series[index]);
}

function crossover(
  a: ReadonlyArray<number | null>,
  b: ReadonlyArray<number | null> | number,
  i: number,
): boolean {
  if (i <= 0) return false;
  const aNow = seriesAt(a, i);
  const aPrev = seriesAt(a, i - 1);
  const bNow = seriesAt(b, i);
  const bPrev = seriesAt(b, i - 1);
  if (aNow === null || aPrev === null || bNow === null || bPrev === null) return false;
  return aNow > bNow && aPrev <= bPrev;
}

function crossunder(
  a: ReadonlyArray<number | null>,
  b: ReadonlyArray<number | null> | number,
  i: number,
): boolean {
  if (i <= 0) return false;
  const aNow = seriesAt(a, i);
  const aPrev = seriesAt(a, i - 1);
  const bNow = seriesAt(b, i);
  const bPrev = seriesAt(b, i - 1);
  if (aNow === null || aPrev === null || bNow === null || bPrev === null) return false;
  return aNow < bNow && aPrev >= bPrev;
}

interface JsShapeOptions {
  kind?: 'signal' | 'pattern' | 'result';
  direction?: SignalDirection;
  text?: string;
  name?: string;
  color?: string;
  location?: 'abovebar' | 'belowbar';
}

interface JsConditionsInput {
  shared?: Array<{ id?: string; label: string; met: boolean; detail?: string }>;
  call?: Array<{ id?: string; label: string; met: boolean; detail?: string }>;
  put?: Array<{ id?: string; label: string; met: boolean; detail?: string }>;
  signal?: SignalDirection | null;
}

/**
 * Evaluates a user-authored JavaScript indicator/strategy script strictly on CLOSED candles.
 * Forming candles are excluded from script execution and masked with `null` in plot arrays
 * so signals never repaint or trigger before candle close.
 */
export function evaluateJsScript(
  code: string,
  candles: Candle[],
  options?: { closedBarCount?: number },
): ScriptEvaluationResult {
  const baseEmpty = (error: string): ScriptEvaluationResult => ({
    ok: false,
    instrumentName: 'Script JavaScript',
    shortName: 'JS SCRIPT',
    inputCount: 0,
    plots: [],
    shapes: [],
    latestSignal: null,
    latestSignalBarIndex: null,
    latestSignalName: null,
    conditionsSummary: null,
    summary: {
      barsEvaluated: 0,
      totalCalls: 0,
      totalPuts: 0,
      wins: 0,
      losses: 0,
      ties: 0,
      latestPattern: null,
    },
    error,
  });

  if (!code || !code.trim()) {
    return baseEmpty('O código do script JavaScript está vazio.');
  }
  if (code.length > MAX_JS_SCRIPT_LENGTH) {
    return baseEmpty(`Script excede o limite máximo de ${MAX_JS_SCRIPT_LENGTH} caracteres.`);
  }

  const sanitizedForCheck = stripStringsAndComments(code);
  const forbiddenMatch = sanitizedForCheck.match(FORBIDDEN_IDENTIFIERS_RE);
  if (forbiddenMatch) {
    return baseEmpty(
      `Identificador não permitido no sandbox de estratégia: "${forbiddenMatch[1]}". Use apenas a API de velas e indicadores (ema, sma, rsi, macd, bb, atr, plot, signalCall, signalPut).`,
    );
  }

  const effectiveClosedCount =
    options?.closedBarCount !== undefined
      ? Math.max(0, Math.min(candles.length, Math.floor(options.closedBarCount)))
      : candles.length;

  const closedCandles = candles.slice(0, effectiveClosedCount);
  const formingPad = Math.max(0, candles.length - closedCandles.length);

  let instrumentName = 'Script JavaScript';
  let shortName = 'JS SCRIPT';
  let overlay = true;
  let inputCount = 0;

  const plots: ScriptPlotLine[] = [];
  const shapes: ScriptShapeEvent[] = [];
  let customConditions: JsConditionsInput | null = null;

  const openArr = closedCandles.map((c) => c.open);
  const highArr = closedCandles.map((c) => c.high);
  const lowArr = closedCandles.map((c) => c.low);
  const closeArr = closedCandles.map((c) => c.close);
  const volumeArr = closedCandles.map((c) => c.volume ?? 0);
  const timeArr = closedCandles.map((c) => c.to);

  const instrument = (meta: {
    name?: string;
    shortName?: string;
    short_name?: string;
    overlay?: boolean;
    inputs?: number;
  }) => {
    if (!meta || typeof meta !== 'object') return;
    if (typeof meta.name === 'string' && meta.name.trim()) {
      instrumentName = meta.name.trim().slice(0, 80);
    }
    const rawShort = meta.shortName ?? meta.short_name;
    if (typeof rawShort === 'string' && rawShort.trim()) {
      shortName = rawShort.trim().slice(0, 24);
    } else if (instrumentName) {
      shortName = instrumentName.slice(0, 18).toUpperCase();
    }
    if (typeof meta.overlay === 'boolean') {
      overlay = meta.overlay;
    }
    if (typeof meta.inputs === 'number' && Number.isFinite(meta.inputs) && meta.inputs >= 0) {
      inputCount = Math.floor(meta.inputs);
    }
  };

  const param = <T,>(defaultValue: T): T => {
    inputCount += 1;
    return defaultValue;
  };

  const plot = (
    values: ReadonlyArray<number | null>,
    name: string,
    color = '#38BDF8',
    width = 2,
  ) => {
    if (!Array.isArray(values) || plots.length >= MAX_PLOTS) return;
    const cleanValues: NumericSeries = new Array(closedCandles.length).fill(null);
    const len = Math.min(values.length, closedCandles.length);
    for (let i = 0; i < len; i++) {
      cleanValues[i] = toFinite(values[i]);
    }
    if (formingPad > 0) {
      for (let k = 0; k < formingPad; k++) {
        cleanValues.push(null);
      }
    }
    plots.push({
      name: String(name || `Linha ${plots.length + 1}`).slice(0, 40),
      color: typeof color === 'string' && color.trim() ? color.trim() : '#38BDF8',
      width: typeof width === 'number' && Number.isFinite(width) ? Math.max(1, Math.min(4, width)) : 2,
      values: cleanValues,
    });
  };

  const plotShape = (barIndex: number, opts: JsShapeOptions = {}) => {
    if (shapes.length >= MAX_SHAPES) return;
    const idx = Math.floor(barIndex);
    if (!Number.isFinite(idx) || idx < 0 || idx >= closedCandles.length) return;
    const bar = closedCandles[idx];
    if (!bar) return;

    const kind = opts.kind ?? (opts.direction ? 'signal' : 'pattern');
    const direction = opts.direction;
    const text = String(opts.text ?? direction ?? opts.name ?? '').slice(0, 16);
    const name = String(opts.name ?? text ?? kind).slice(0, 32);
    const location =
      opts.location ??
      (direction === 'CALL' ? 'belowbar' : direction === 'PUT' ? 'abovebar' : 'abovebar');
    const color =
      opts.color ??
      (direction === 'CALL'
        ? '#10B981'
        : direction === 'PUT'
          ? '#F43F5E'
          : kind === 'result'
            ? '#38BDF8'
            : '#F59E0B');

    shapes.push({
      barIndex: idx,
      triggerBarIndex: idx,
      candleTo: bar.to,
      kind,
      direction,
      name,
      text,
      color,
      location,
    });
  };

  const signalCall = (barIndex: number, text = 'CALL', color = '#10B981') => {
    plotShape(barIndex, {
      kind: 'signal',
      direction: 'CALL',
      name: text,
      text,
      color,
      location: 'belowbar',
    });
  };

  const signalPut = (barIndex: number, text = 'PUT', color = '#F43F5E') => {
    plotShape(barIndex, {
      kind: 'signal',
      direction: 'PUT',
      name: text,
      text,
      color,
      location: 'abovebar',
    });
  };

  const plotResult = (barIndex: number, outcome: 'WIN' | 'LOSS' | 'EMP') => {
    const clean = outcome === 'WIN' ? 'WIN' : outcome === 'LOSS' ? 'LOSS' : 'EMP';
    plotShape(barIndex, {
      kind: 'result',
      name: clean,
      text: clean,
      color: clean === 'WIN' ? '#10B981' : clean === 'LOSS' ? '#F43F5E' : '#94A3B8',
      location: 'abovebar',
    });
  };

  const setConditions = (input: JsConditionsInput) => {
    if (input && typeof input === 'object') {
      customConditions = input;
    }
  };

  const nz = (v: number | null | undefined, fallback = 0): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;

  const api = {
    candles: closedCandles,
    length: closedCandles.length,
    open: openArr,
    high: highArr,
    low: lowArr,
    close: closeArr,
    volume: volumeArr,
    time: timeArr,
    instrument,
    param,
    sma: calcSma,
    ema: calcEma,
    rma: calcRma,
    stdev: calcStdev,
    rsi: calcRsi,
    macd: calcMacd,
    bb: calcBollinger,
    atr: (period = 14) => calcAtr(closedCandles, period),
    highest: calcHighest,
    lowest: calcLowest,
    crossover,
    crossunder,
    nz,
    plot,
    plotShape,
    signalCall,
    signalPut,
    plotResult,
    setConditions,
  };

  try {
    const runner = new Function(
      'api',
      'window',
      'document',
      'globalThis',
      'self',
      'location',
      'fetch',
      'XMLHttpRequest',
      'WebSocket',
      'localStorage',
      'sessionStorage',
      'Function',
      `"use strict";
const {
  candles, length, open, high, low, close, volume, time,
  instrument, param, sma, ema, rma, stdev, rsi, macd, bb, atr,
  highest, lowest, crossover, crossunder, nz,
  plot, plotShape, signalCall, signalPut, plotResult, setConditions
} = api;
${code}
`,
    );

    runner(
      api,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return baseEmpty(`Erro no script JavaScript: ${msg}`);
  }

  // Deduplicate & sort shapes chronologically
  shapes.sort((a, b) => a.barIndex - b.barIndex);

  let totalCalls = 0;
  let totalPuts = 0;
  let wins = 0;
  let losses = 0;
  let ties = 0;
  let latestSignal: SignalDirection | null = null;
  let latestSignalBarIndex: number | null = null;
  let latestSignalName: string | null = null;
  let latestPattern: string | null = null;

  for (const sh of shapes) {
    if (sh.kind === 'signal' && sh.direction) {
      if (sh.direction === 'CALL') totalCalls += 1;
      if (sh.direction === 'PUT') totalPuts += 1;
      latestSignal = sh.direction;
      latestSignalBarIndex = sh.barIndex;
      latestSignalName = sh.text || sh.name || sh.direction;
    } else if (sh.kind === 'result') {
      const upper = (sh.text || sh.name).toUpperCase();
      if (upper.includes('WIN')) wins += 1;
      else if (upper.includes('LOSS')) losses += 1;
      else ties += 1;
    } else if (sh.kind === 'pattern') {
      latestPattern = sh.text || sh.name;
    }
  }

  let conditionsSummary: ClosedCandleConditionsSummary | null = null;
  if (closedCandles.length > 0) {
    const lastClosedIdx = closedCandles.length - 1;
    const lastClosed = closedCandles[lastClosedIdx];
    const lastBarSignal =
      [...shapes]
        .reverse()
        .find((s) => s.kind === 'signal' && s.barIndex === lastClosedIdx && s.direction)
        ?.direction ?? null;

    if (customConditions) {
      const condInput = customConditions as JsConditionsInput;
      const mapItems = (
        arr: Array<{ id?: string; label: string; met: boolean; detail?: string }> | undefined,
        side: 'CALL' | 'PUT' | 'BOTH',
      ): StrategyConditionItem[] =>
        (arr ?? []).slice(0, 12).map((item, idx) => ({
          id: item.id || `${side.toLowerCase()}_${idx}`,
          label: String(item.label || `Critério ${idx + 1}`).slice(0, 80),
          met: Boolean(item.met),
          detail: item.detail !== undefined ? String(item.detail).slice(0, 40) : undefined,
          side,
        }));

      const sharedConditions = mapItems(condInput.shared, 'BOTH');
      const callConditions = mapItems(condInput.call, 'CALL');
      const putConditions = mapItems(condInput.put, 'PUT');
      const signalDirection = condInput.signal !== undefined ? condInput.signal : lastBarSignal;

      conditionsSummary = {
        candleTo: lastClosed.to,
        candleDirection: getCandleDirection(lastClosed),
        signalDirection,
        strategyLabel: shortName || instrumentName,
        callMetCount: callConditions.filter((c) => c.met).length,
        callTotalCount: callConditions.length,
        putMetCount: putConditions.filter((c) => c.met).length,
        putTotalCount: putConditions.length,
        sharedConditions,
        callConditions,
        putConditions,
      };
    } else {
      conditionsSummary = {
        candleTo: lastClosed.to,
        candleDirection: getCandleDirection(lastClosed),
        signalDirection: lastBarSignal,
        strategyLabel: shortName || instrumentName,
        callMetCount: lastBarSignal === 'CALL' ? 1 : 0,
        callTotalCount: 1,
        putMetCount: lastBarSignal === 'PUT' ? 1 : 0,
        putTotalCount: 1,
        sharedConditions: [],
        callConditions: [
          {
            id: 'js_call',
            label: 'Sinal CALL emitido pelo script JS',
            met: lastBarSignal === 'CALL',
            side: 'CALL',
          },
        ],
        putConditions: [
          {
            id: 'js_put',
            label: 'Sinal PUT emitido pelo script JS',
            met: lastBarSignal === 'PUT',
            side: 'PUT',
          },
        ],
      };
    }
  }

  return {
    ok: true,
    instrumentName,
    shortName,
    inputCount,
    plots,
    shapes,
    latestSignal,
    latestSignalBarIndex,
    latestSignalName,
    conditionsSummary,
    summary: {
      barsEvaluated: closedCandles.length,
      totalCalls,
      totalPuts,
      wins,
      losses,
      ties,
      latestPattern,
    },
  };
}

/**
 * Unified strategy script evaluator: runs native JavaScript scripts by default and
 * automatically falls back to the QuadCode Lua interpreter if a legacy Lua script is passed.
 */
export function evaluateStrategyScript(
  code: string,
  candles: Candle[],
  options?: { closedBarCount?: number; language?: ScriptLanguage },
): ScriptEvaluationResult {
  const useLua =
    options?.language === 'lua' ||
    (options?.language !== 'javascript' && isLegacyLuaScript(code));
  if (useLua) {
    return evaluateQuadCodeScript(code, candles, { closedBarCount: options?.closedBarCount });
  }
  return evaluateJsScript(code, candles, { closedBarCount: options?.closedBarCount });
}
