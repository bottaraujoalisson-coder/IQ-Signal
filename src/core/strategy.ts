import type {
  Candle,
  CandleDirection,
  ClosedCandleConditionsSummary,
  ScriptPlotLine,
  ScriptShapeEvent,
  SignalDirection,
  SignalItem,
  SignalResult,
  StrategyConditionItem,
} from '../types.ts';

/**
 * Splits a chronological candle array into confirmed closed candles and an optional currently forming
 * candle (`lastCandle.to > nowSec`). Signals, patterns, WIN/LOSS badges, and conditions summaries
 * MUST only be evaluated on closed candles — never on an open candle still in formation.
 */
export function splitClosedAndFormingCandles(
  candles: ReadonlyArray<Candle>,
  nowSec?: number,
): {
  closedCandles: Candle[];
  formingCandle: Candle | null;
  closedCount: number;
} {
  if (!Array.isArray(candles) || candles.length === 0) {
    return { closedCandles: [], formingCandle: null, closedCount: 0 };
  }
  const refNowSec =
    nowSec !== undefined && Number.isFinite(nowSec)
      ? nowSec > 1e12
        ? Math.floor(nowSec / 1000)
        : Math.floor(nowSec)
      : Math.floor(Date.now() / 1000);

  const last = candles[candles.length - 1];
  const lastToSec = last.to > 1e12 ? Math.floor(last.to / 1000) : Math.floor(last.to);

  if (lastToSec > refNowSec) {
    const closed = candles.slice(0, -1);
    return {
      closedCandles: closed,
      formingCandle: last,
      closedCount: closed.length,
    };
  }

  return {
    closedCandles: candles.slice(),
    formingCandle: null,
    closedCount: candles.length,
  };
}

/**
 * Classifies a single OHLC candle as BULL (alta), BEAR (baixa), or DOJI (neutra).
 */
export function getCandleDirection(candle: Candle): CandleDirection {
  const diff = candle.close - candle.open;
  if (Math.abs(diff) < 1e-9) {
    return 'DOJI';
  }
  return diff > 0 ? 'BULL' : 'BEAR';
}

/**
 * Computes the current consecutive streak of same-direction candles from the end of the array.
 * A DOJI candle breaks any streak.
 */
export function calculateConsecutiveStreak(candles: Candle[]): {
  direction: 'BULL' | 'BEAR' | null;
  count: number;
} {
  if (candles.length === 0) {
    return { direction: null, count: 0 };
  }

  const lastDir = getCandleDirection(candles[candles.length - 1]);
  if (lastDir === 'DOJI') {
    return { direction: null, count: 0 };
  }

  let count = 0;
  for (let i = candles.length - 1; i >= 0; i--) {
    const dir = getCandleDirection(candles[i]);
    if (dir === lastDir) {
      count += 1;
    } else {
      break;
    }
  }

  return { direction: lastDir, count };
}

/**
 * Evaluates the "Velas Consecutivas" reversal strategy:
 * - N consecutive BULL candles -> PUT signal (reversal expectation)
 * - N consecutive BEAR candles -> CALL signal (reversal expectation)
 * Filters out flat/micro-doji candles when recent volatility is available to reduce false signals.
 */
export function evaluateConsecutiveStrategy(
  candles: Candle[],
  threshold: number,
): SignalDirection | null {
  const safeThreshold = Math.max(2, Math.floor(threshold));
  if (candles.length < safeThreshold) {
    return null;
  }

  const streak = calculateConsecutiveStreak(candles);
  if (!streak.direction || streak.count < safeThreshold) {
    return null;
  }

  // Guard against ultra-weak micro-body noise candles when a larger candle history exists
  if (candles.length >= 10) {
    const recentRanges = candles.slice(-10).map((c) => Math.max(0, c.high - c.low));
    const avgRange = recentRanges.reduce((acc, v) => acc + v, 0) / recentRanges.length;
    const last = candles[candles.length - 1];
    const lastBody = Math.abs(last.close - last.open);
    if (avgRange > 0 && lastBody < avgRange * 0.12) {
      return null;
    }
  }

  return streak.direction === 'BULL' ? 'PUT' : 'CALL';
}

function computeSmaSeries(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) {
      sum -= values[i - period];
    }
    if (i >= period - 1) {
      out[i] = sum / period;
    }
  }
  return out;
}

function computeEmaSeries(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i++) {
    seed += values[i];
  }
  let ema = seed / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function computeRsiSeries(values: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (values.length <= period) return out;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const change = values[i] - values[i - 1];
    if (change >= 0) avgGain += change;
    else avgLoss += -change;
  }
  avgGain /= period;
  avgLoss /= period;

  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function evaluateConsecutiveStrategyShapes(
  candles: Candle[],
  threshold: number,
): ScriptShapeEvent[] {
  const safeThreshold = Math.max(2, Math.floor(threshold));
  if (candles.length < safeThreshold) return [];

  const shapes: ScriptShapeEvent[] = [];
  let streakDir: 'BULL' | 'BEAR' | null = null;
  let streakCount = 0;
  let lastSignalBar = -2;
  let prevSignalDir: SignalDirection | null = null;
  let prevSignalBar = -2;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const dir = getCandleDirection(c);

    // Resolve WIN/LOSS/EMP on the bar immediately after a fired signal
    if (prevSignalDir && i === prevSignalBar + 1) {
      const outcome = evaluateSignalOutcome(prevSignalDir, candles[prevSignalBar].close, c.close);
      const label = outcome === 'TIE' ? 'EMP' : outcome;
      shapes.push({
        barIndex: i,
        triggerBarIndex: i,
        candleTo: c.to,
        name: label,
        text: label,
        kind: 'result',
        color: outcome === 'WIN' ? '#00FF88' : outcome === 'LOSS' ? '#FF3355' : '#AAAAAA',
        location: 'abovebar',
      });
      prevSignalDir = null;
    }

    if (dir === 'DOJI') {
      streakDir = null;
      streakCount = 0;
      continue;
    }

    if (dir === streakDir) {
      streakCount += 1;
    } else {
      streakDir = dir;
      streakCount = 1;
    }

    if (streakCount >= safeThreshold && i - lastSignalBar >= 2) {
      let bodyOk = true;
      if (i >= 9) {
        let rangeSum = 0;
        for (let k = i - 9; k <= i; k++) {
          rangeSum += Math.max(0, candles[k].high - candles[k].low);
        }
        const avgRange = rangeSum / 10;
        const body = Math.abs(c.close - c.open);
        if (avgRange > 0 && body < avgRange * 0.12) {
          bodyOk = false;
        }
      }

      if (bodyOk) {
        const sigDir: SignalDirection = streakDir === 'BULL' ? 'PUT' : 'CALL';
        lastSignalBar = i;
        prevSignalDir = sigDir;
        prevSignalBar = i;
        shapes.push({
          barIndex: i,
          triggerBarIndex: i,
          candleTo: c.to,
          name: sigDir,
          text: sigDir,
          direction: sigDir,
          kind: 'signal',
          color: sigDir === 'CALL' ? '#00FF88' : '#FF3355',
          location: sigDir === 'CALL' ? 'belowbar' : 'abovebar',
        });
      }
    }
  }

  return shapes;
}

export interface SmaMacdRsiEvaluation {
  direction: SignalDirection | null;
  sma100: number | null;
  macd: number | null;
  macdSignal: number | null;
  rsi: number | null;
  plots: ScriptPlotLine[];
  shapes: ScriptShapeEvent[];
  conditionsSummary: ClosedCandleConditionsSummary | null;
}

export function buildConsecutiveConditionsSummary(
  closedCandles: ReadonlyArray<Candle>,
  threshold: number,
): ClosedCandleConditionsSummary | null {
  if (closedCandles.length === 0) return null;
  const safeThreshold = Math.max(2, Math.floor(threshold));
  const last = closedCandles[closedCandles.length - 1];
  const candleDirection = getCandleDirection(last);
  const streak = calculateConsecutiveStreak(closedCandles as Candle[]);

  let bodyOk = true;
  let bodyRatioText = 'OK';
  if (closedCandles.length >= 10) {
    const recentRanges = closedCandles.slice(-10).map((c) => Math.max(0, c.high - c.low));
    const avgRange = recentRanges.reduce((acc, v) => acc + v, 0) / recentRanges.length;
    const lastBody = Math.abs(last.close - last.open);
    const ratioPct = avgRange > 0 ? Math.round((lastBody / avgRange) * 100) : 100;
    bodyOk = !(avgRange > 0 && lastBody < avgRange * 0.12);
    bodyRatioText = `${ratioPct}% do range médio (mín. 12%)`;
  }

  const callStreakMet = streak.direction === 'BEAR' && streak.count >= safeThreshold;
  const putStreakMet = streak.direction === 'BULL' && streak.count >= safeThreshold;
  const signalDirection: SignalDirection | null =
    callStreakMet && bodyOk ? 'CALL' : putStreakMet && bodyOk ? 'PUT' : null;

  const sharedConditions: StrategyConditionItem[] = [
    {
      id: 'body_filter',
      label: 'Corpo real acima do filtro anti-doji',
      met: bodyOk,
      detail: bodyRatioText,
      side: 'BOTH',
    },
  ];
  const callConditions: StrategyConditionItem[] = [
    {
      id: 'bear_streak',
      label: `${safeThreshold}+ velas de baixa consecutivas (reversão CALL)`,
      met: callStreakMet,
      detail:
        streak.direction === 'BEAR'
          ? `${streak.count}/${safeThreshold} velas de baixa`
          : `Atual: ${streak.count} ${streak.direction === 'BULL' ? 'alta' : 'doji'}`,
      side: 'CALL',
    },
  ];
  const putConditions: StrategyConditionItem[] = [
    {
      id: 'bull_streak',
      label: `${safeThreshold}+ velas de alta consecutivas (reversão PUT)`,
      met: putStreakMet,
      detail:
        streak.direction === 'BULL'
          ? `${streak.count}/${safeThreshold} velas de alta`
          : `Atual: ${streak.count} ${streak.direction === 'BEAR' ? 'baixa' : 'doji'}`,
      side: 'PUT',
    },
  ];

  const sharedMet = sharedConditions.filter((c) => c.met).length;
  return {
    candleTo: last.to,
    candleDirection,
    signalDirection,
    strategyLabel: `Velas Consecutivas (${safeThreshold})`,
    callMetCount: sharedMet + callConditions.filter((c) => c.met).length,
    callTotalCount: sharedConditions.length + callConditions.length,
    putMetCount: sharedMet + putConditions.filter((c) => c.met).length,
    putTotalCount: sharedConditions.length + putConditions.length,
    sharedConditions,
    callConditions,
    putConditions,
  };
}

/**
 * Evaluates the hardened SMA 100 + MACD (12, 26, 9) + RSI (14) confluence strategy:
 * - CALL:
 *   1. Close > SMA 100 and SMA 100 is non-falling (trend aligned)
 *   2. Current candle closes bullish (close > open) with real body
 *   3. Fresh MACD momentum turn/impulse: hist > 0, hist > prevHist, and (prevHist <= 0 or prevHist <= prevPrevHist)
 *   4. RSI inside healthy bullish momentum zone (52..68) to avoid weak or overbought entries
 * - PUT: exact symmetric bearish confluence (close < SMA 100, non-rising SMA 100, bearish candle, fresh negative MACD impulse, RSI 32..48)
 */
export function evaluateSma100MacdRsiStrategy(candles: Candle[]): SmaMacdRsiEvaluation {
  const closes = candles.map((c) => c.close);
  const sma100Series = computeSmaSeries(closes, 100);
  const ema12 = computeEmaSeries(closes, 12);
  const ema26 = computeEmaSeries(closes, 26);

  const macdLine: number[] = [];
  const macdIndices: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (ema12[i] !== null && ema26[i] !== null) {
      macdLine.push(ema12[i]! - ema26[i]!);
      macdIndices.push(i);
    }
  }

  const macdSignalCompact = computeEmaSeries(macdLine, 9);
  const macdSeries: Array<number | null> = new Array(closes.length).fill(null);
  const macdSignalSeries: Array<number | null> = new Array(closes.length).fill(null);
  for (let k = 0; k < macdIndices.length; k++) {
    const idx = macdIndices[k];
    macdSeries[idx] = macdLine[k];
    macdSignalSeries[idx] = macdSignalCompact[k];
  }

  const rsiSeries = computeRsiSeries(closes, 14);
  const lastIdx = closes.length - 1;
  const sma100 = lastIdx >= 0 ? sma100Series[lastIdx] : null;
  const macd = lastIdx >= 0 ? macdSeries[lastIdx] : null;
  const macdSignal = lastIdx >= 0 ? macdSignalSeries[lastIdx] : null;
  const rsi = lastIdx >= 0 ? rsiSeries[lastIdx] : null;

  const plots: ScriptPlotLine[] = [
    {
      name: 'SMA 100',
      color: '#F59E0B',
      width: 2,
      values: sma100Series,
    },
  ];

  const shapes: ScriptShapeEvent[] = [];
  let lastSignalBar = -2;
  let prevSignalDir: SignalDirection | null = null;
  let prevSignalBar = -2;
  let latestDirection: SignalDirection | null = null;

  for (let i = 102; i < candles.length; i++) {
    if (prevSignalDir && i === prevSignalBar + 1) {
      const outcome = evaluateSignalOutcome(prevSignalDir, candles[prevSignalBar].close, candles[i].close);
      const label = outcome === 'TIE' ? 'EMP' : outcome;
      shapes.push({
        barIndex: i,
        triggerBarIndex: i,
        candleTo: candles[i].to,
        name: label,
        text: label,
        kind: 'result',
        color: outcome === 'WIN' ? '#00FF88' : outcome === 'LOSS' ? '#FF3355' : '#AAAAAA',
        location: 'abovebar',
      });
      prevSignalDir = null;
    }

    const s100 = sma100Series[i];
    const ps100 = sma100Series[i - 1];
    const m = macdSeries[i];
    const ms = macdSignalSeries[i];
    const pm = macdSeries[i - 1];
    const pms = macdSignalSeries[i - 1];
    const ppm = macdSeries[i - 2];
    const ppms = macdSignalSeries[i - 2];
    const r = rsiSeries[i];

    if (
      s100 === null ||
      ps100 === null ||
      m === null ||
      ms === null ||
      pm === null ||
      pms === null ||
      ppm === null ||
      ppms === null ||
      r === null
    ) {
      continue;
    }

    const c = candles[i];
    const candleDir = getCandleDirection(c);
    const hist = m - ms;
    const prevHist = pm - pms;
    const prevPrevHist = ppm - ppms;

    const freshBullImpulse = hist > 0 && hist > prevHist && (prevHist <= 0 || prevHist <= prevPrevHist);
    const freshBearImpulse = hist < 0 && hist < prevHist && (prevHist >= 0 || prevHist >= prevPrevHist);

    let barDir: SignalDirection | null = null;
    if (
      candleDir === 'BULL' &&
      c.close > s100 &&
      s100 >= ps100 &&
      freshBullImpulse &&
      r >= 52 &&
      r <= 68
    ) {
      barDir = 'CALL';
    } else if (
      candleDir === 'BEAR' &&
      c.close < s100 &&
      s100 <= ps100 &&
      freshBearImpulse &&
      r <= 48 &&
      r >= 32
    ) {
      barDir = 'PUT';
    }

    if (i === lastIdx) {
      latestDirection = barDir;
    }

    if (barDir && i - lastSignalBar >= 2) {
      lastSignalBar = i;
      prevSignalDir = barDir;
      prevSignalBar = i;
      shapes.push({
        barIndex: i,
        triggerBarIndex: i,
        candleTo: c.to,
        name: barDir,
        text: barDir,
        direction: barDir,
        kind: 'signal',
        color: barDir === 'CALL' ? '#00FF88' : '#FF3355',
        location: barDir === 'CALL' ? 'belowbar' : 'abovebar',
      });
    }
  }

  let conditionsSummary: ClosedCandleConditionsSummary | null = null;
  if (lastIdx >= 0) {
    const last = candles[lastIdx];
    const candleDir = getCandleDirection(last);
    const s100 = sma100Series[lastIdx];
    const ps100 = lastIdx >= 1 ? sma100Series[lastIdx - 1] : null;
    const m = macdSeries[lastIdx];
    const ms = macdSignalSeries[lastIdx];
    const pm = lastIdx >= 1 ? macdSeries[lastIdx - 1] : null;
    const pms = lastIdx >= 1 ? macdSignalSeries[lastIdx - 1] : null;
    const ppm = lastIdx >= 2 ? macdSeries[lastIdx - 2] : null;
    const ppms = lastIdx >= 2 ? macdSignalSeries[lastIdx - 2] : null;
    const r = rsiSeries[lastIdx];

    const hist = m !== null && ms !== null ? m - ms : null;
    const prevHist = pm !== null && pms !== null ? pm - pms : null;
    const prevPrevHist = ppm !== null && ppms !== null ? ppm - ppms : null;

    const freshBullImpulse =
      hist !== null &&
      prevHist !== null &&
      prevPrevHist !== null &&
      hist > 0 &&
      hist > prevHist &&
      (prevHist <= 0 || prevHist <= prevPrevHist);
    const freshBearImpulse =
      hist !== null &&
      prevHist !== null &&
      prevPrevHist !== null &&
      hist < 0 &&
      hist < prevHist &&
      (prevHist >= 0 || prevHist >= prevPrevHist);

    const callConditions: StrategyConditionItem[] = [
      {
        id: 'call_candle',
        label: 'Vela fechada de alta (close > open)',
        met: candleDir === 'BULL',
        detail: candleDir === 'BULL' ? 'Alta' : candleDir === 'BEAR' ? 'Baixa' : 'Doji',
        side: 'CALL',
      },
      {
        id: 'call_sma_pos',
        label: 'Fechamento acima da SMA 100',
        met: s100 !== null && last.close > s100,
        detail: s100 !== null ? `SMA 100: ${s100.toFixed(5)}` : 'Aguardando 100 velas',
        side: 'CALL',
      },
      {
        id: 'call_sma_slope',
        label: 'SMA 100 em inclinação positiva/estável',
        met: s100 !== null && ps100 !== null && s100 >= ps100,
        side: 'CALL',
      },
      {
        id: 'call_macd',
        label: 'Impulso novo positivo do MACD',
        met: freshBullImpulse,
        detail: hist !== null ? `Hist: ${hist.toFixed(6)}` : undefined,
        side: 'CALL',
      },
      {
        id: 'call_rsi',
        label: 'RSI (14) na zona compradora (52 a 68)',
        met: r !== null && r >= 52 && r <= 68,
        detail: r !== null ? `RSI: ${r.toFixed(1)}` : undefined,
        side: 'CALL',
      },
    ];

    const putConditions: StrategyConditionItem[] = [
      {
        id: 'put_candle',
        label: 'Vela fechada de baixa (close < open)',
        met: candleDir === 'BEAR',
        detail: candleDir === 'BEAR' ? 'Baixa' : candleDir === 'BULL' ? 'Alta' : 'Doji',
        side: 'PUT',
      },
      {
        id: 'put_sma_pos',
        label: 'Fechamento abaixo da SMA 100',
        met: s100 !== null && last.close < s100,
        detail: s100 !== null ? `SMA 100: ${s100.toFixed(5)}` : 'Aguardando 100 velas',
        side: 'PUT',
      },
      {
        id: 'put_sma_slope',
        label: 'SMA 100 em inclinação negativa/estável',
        met: s100 !== null && ps100 !== null && s100 <= ps100,
        side: 'PUT',
      },
      {
        id: 'put_macd',
        label: 'Impulso novo negativo do MACD',
        met: freshBearImpulse,
        detail: hist !== null ? `Hist: ${hist.toFixed(6)}` : undefined,
        side: 'PUT',
      },
      {
        id: 'put_rsi',
        label: 'RSI (14) na zona vendedora (32 a 48)',
        met: r !== null && r <= 48 && r >= 32,
        detail: r !== null ? `RSI: ${r.toFixed(1)}` : undefined,
        side: 'PUT',
      },
    ];

    conditionsSummary = {
      candleTo: last.to,
      candleDirection: candleDir,
      signalDirection: latestDirection,
      strategyLabel: 'SMA 100 + MACD + RSI',
      callMetCount: callConditions.filter((c) => c.met).length,
      callTotalCount: callConditions.length,
      putMetCount: putConditions.filter((c) => c.met).length,
      putTotalCount: putConditions.length,
      sharedConditions: [],
      callConditions,
      putConditions,
    };
  }

  return {
    direction: latestDirection,
    sma100,
    macd,
    macdSignal,
    rsi,
    plots,
    shapes,
    conditionsSummary,
  };
}

/**
 * Returns the standardized order expiration in minutes matching the candle timeframe:
 * M1 (60s) -> 1 min, M5 (300s) -> 5 min, M15 (900s) -> 15 min.
 */
export function getExpirationMinutesForTimeframe(timeframeSec: number): 1 | 5 | 15 {
  if (timeframeSec >= 900) return 15;
  if (timeframeSec >= 300) return 5;
  return 1;
}

/**
 * Computes the exact standardized candle boundaries aligned to UTC clock multiples of timeframeSec:
 * - M1 (60s): closes every :00
 * - M5 (300s): closes every :00, :05, :10, ...
 * - M15 (900s): closes every :00, :15, :30, :45
 */
export function getStandardCandleBounds(
  nowSec: number,
  timeframeSec: number,
): { from: number; to: number; secondsToClose: number } {
  const safeTf = Math.max(60, Math.floor(timeframeSec));
  const alignedFrom = Math.floor(nowSec / safeTf) * safeTf;
  const alignedTo = alignedFrom + safeTf;
  const secondsToClose = Math.max(1, alignedTo - nowSec);
  return {
    from: alignedFrom,
    to: alignedTo,
    secondsToClose,
  };
}

/**
 * Returns remaining seconds until the current candle closes using exact standardized candle alignment.
 */
export function getSecondsToCandleClose(
  candleCloseTimestamp: number,
  nowMs: number = Date.now(),
  timeframeSec = 60,
): number {
  const safeTf = Math.max(60, Math.floor(timeframeSec));
  const closeSec =
    candleCloseTimestamp > 1e12
      ? Math.floor(candleCloseTimestamp / 1000)
      : Math.floor(candleCloseTimestamp);
  const nowSec = Math.floor(nowMs / 1000);
  const diff = closeSec - nowSec;
  if (diff > 0 && diff <= safeTf) {
    return diff;
  }
  return getStandardCandleBounds(nowSec, safeTf).secondsToClose;
}

/**
 * Formats a remaining seconds countdown into standardized MM:SS (e.g. 04:50, 00:10).
 */
export function formatCountdown(seconds: number | undefined | null): string {
  if (seconds === undefined || seconds === null || !Number.isFinite(seconds)) {
    return '--:--';
  }
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Formats an active monitoring elapsed duration in seconds into HH:MM:SS (e.g. 00:05:12, 01:24:09).
 */
export function formatElapsedDuration(totalSeconds: number | undefined | null): string {
  if (totalSeconds === undefined || totalSeconds === null || !Number.isFinite(totalSeconds)) {
    return '00:00:00';
  }
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Slices QuadCode script shapes to the last `windowBars` candles and re-indexes `barIndex` to 0..(windowLen-1),
 * preserving each bar's `candleTo` timestamp for exact chart alignment.
 */
export function sliceShapesToWindow(
  shapes: ScriptShapeEvent[],
  totalBars: number,
  windowBars: number,
  candles?: Candle[],
): ScriptShapeEvent[] {
  if (!Array.isArray(shapes) || shapes.length === 0 || totalBars <= 0 || windowBars <= 0) {
    return [];
  }
  const startIdx = Math.max(0, totalBars - windowBars);
  const out: ScriptShapeEvent[] = [];
  for (const shape of shapes) {
    if (shape.barIndex < startIdx || shape.barIndex >= totalBars) continue;
    out.push({
      ...shape,
      barIndex: shape.barIndex - startIdx,
      candleTo: shape.candleTo ?? candles?.[shape.barIndex]?.to,
    });
  }
  return out;
}


/**
 * Evaluates a binary/digital option outcome comparing entry vs exit price.
 */
export function evaluateSignalOutcome(
  direction: SignalDirection,
  entryPrice: number,
  exitPrice: number,
): Exclude<SignalResult, 'PENDING'> {
  const diff = exitPrice - entryPrice;
  if (Math.abs(diff) < 1e-9) {
    return 'TIE';
  }
  if (direction === 'CALL') {
    return diff > 0 ? 'WIN' : 'LOSS';
  }
  return diff < 0 ? 'WIN' : 'LOSS';
}

/**
 * Checks whether daily Stop Win or Stop Loss limits have been reached.
 */
export function checkRiskLimits(
  sessionPnl: number,
  stopWin: number,
  stopLoss: number,
): 'STOP_WIN' | 'STOP_LOSS' | null {
  if (stopWin > 0 && sessionPnl >= stopWin) {
    return 'STOP_WIN';
  }
  if (stopLoss > 0 && sessionPnl <= -Math.abs(stopLoss)) {
    return 'STOP_LOSS';
  }
  return null;
}

/**
 * Formats currency amounts cleanly in pt-BR style (e.g. "$ 10.000,00").
 */
export function formatCurrency(value: number | undefined | null, currencySymbol = '$'): string {
  if (value === undefined || value === null || !Number.isFinite(value)) {
    return `${currencySymbol} —`;
  }
  const sign = value < 0 ? '-' : '';
  const absFormatted = Math.abs(value).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}${currencySymbol} ${absFormatted}`;
}

export function formatSignedCurrency(value: number | undefined | null, currencySymbol = '$'): string {
  if (value === undefined || value === null || !Number.isFinite(value)) {
    return `${currencySymbol} 0,00`;
  }
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  const absFormatted = Math.abs(value).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}${currencySymbol} ${absFormatted}`;
}

/**
 * Determines decimal precision for an asset symbol.
 */
export function getAssetDecimals(asset: string): number {
  const normalized = asset.trim().toUpperCase();
  if (normalized.includes('BTC') || normalized.includes('ETH') || normalized.includes('XAU')) {
    return 2;
  }
  if (normalized.includes('JPY')) {
    return 3;
  }
  return 5;
}

/**
 * Formats a numeric price using tabular decimal precision appropriate for the asset.
 */
export function formatPrice(price: number | undefined | null, asset: string): string {
  if (price === undefined || price === null || Number.isNaN(price)) {
    return '—';
  }
  const decimals = getAssetDecimals(asset);
  return price.toFixed(decimals);
}

/**
 * Formats timeframe in seconds to M1 / M5 / M15 or fallback Xs.
 */
export function formatTimeframeLabel(seconds: number): string {
  if (seconds === 60) return 'M1 (60s)';
  if (seconds === 300) return 'M5 (300s)';
  if (seconds === 900) return 'M15 (900s)';
  if (seconds >= 60 && seconds % 60 === 0) return `M${seconds / 60} (${seconds}s)`;
  return `${seconds}s`;
}

export function formatTimeframeShort(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) {
    return `M${seconds / 60}`;
  }
  return `${seconds}s`;
}

/**
 * Parses a signal timestamp (ISO string, unix seconds, or unix ms) into a Date object.
 */
export function parseSignalDate(timestamp: string | number): Date {
  if (typeof timestamp === 'number') {
    const ms = timestamp < 1e12 ? timestamp * 1000 : timestamp;
    return new Date(ms);
  }
  const parsed = new Date(timestamp);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed;
  }
  const numeric = Number(timestamp);
  if (!Number.isNaN(numeric)) {
    return new Date(numeric < 1e12 ? numeric * 1000 : numeric);
  }
  return new Date();
}

/**
 * Formats a timestamp as HH:mm:ss in pt-BR locale.
 */
export function formatTime(timestamp: string | number): string {
  const date = parseSignalDate(timestamp);
  return date.toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/**
 * Counts how many signals occurred on the same local calendar day as `referenceDate`.
 */
export function countSignalsToday(signals: SignalItem[], referenceDate: Date = new Date()): number {
  const refY = referenceDate.getFullYear();
  const refM = referenceDate.getMonth();
  const refD = referenceDate.getDate();

  let count = 0;
  for (const sig of signals) {
    const d = parseSignalDate(sig.timestamp);
    if (d.getFullYear() === refY && d.getMonth() === refM && d.getDate() === refD) {
      count += 1;
    }
  }
  return count;
}

/**
 * Normalizes and validates a user-entered backend URL (must be http:// or https://).
 */
export function normalizeBackendUrl(rawUrl: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Informe a URL do backend local (ex.: http://localhost:8000).' };
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'A URL do backend deve usar protocolo http:// ou https://.' };
    }
    const clean = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    return { ok: true, url: clean };
  } catch {
    return { ok: false, error: 'URL do backend inválida. Use o formato http://localhost:8000.' };
  }
}

/**
 * Converts fetch/HTTP failures into clear, actionable Portuguese messages for offline/CORS debugging.
 */
export function formatNetworkError(error: unknown, backendUrl: string, endpoint: string): string {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return `Tempo limite excedido ao chamar ${endpoint} em ${backendUrl}. Verifique se o backend Python está respondendo.`;
  }

  if (error instanceof TypeError) {
    return `Backend local offline ou bloqueado por CORS em ${backendUrl}${endpoint}. Confirme se o servidor Python está rodando na porta configurada e com CORS habilitado.`;
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return `Erro inesperado na comunicação com ${backendUrl}${endpoint}.`;
}
