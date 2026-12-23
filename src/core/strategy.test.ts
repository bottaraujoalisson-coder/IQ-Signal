import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConsecutiveConditionsSummary,
  calculateConsecutiveStreak,
  checkRiskLimits,
  countSignalsToday,
  evaluateConsecutiveStrategy,
  evaluateSignalOutcome,
  evaluateSma100MacdRsiStrategy,
  formatCountdown,
  formatCurrency,
  formatElapsedDuration,
  formatNetworkError,
  formatPrice,
  formatSignedCurrency,
  formatTimeframeLabel,
  getCandleDirection,
  getExpirationMinutesForTimeframe,
  getSecondsToCandleClose,
  getStandardCandleBounds,
  normalizeBackendUrl,
  sliceShapesToWindow,
  splitClosedAndFormingCandles,
} from './strategy.ts';
import type { Candle, ScriptShapeEvent, SignalItem } from '../types.ts';

function makeCandle(open: number, close: number, to: number): Candle {
  return {
    open,
    close,
    high: Math.max(open, close) + 0.0002,
    low: Math.min(open, close) - 0.0002,
    to,
  };
}

test('getCandleDirection classifies BULL, BEAR, and DOJI accurately', () => {
  assert.equal(getCandleDirection(makeCandle(1.08, 1.085, 100)), 'BULL');
  assert.equal(getCandleDirection(makeCandle(1.085, 1.08, 100)), 'BEAR');
  assert.equal(getCandleDirection(makeCandle(1.08, 1.08, 100)), 'DOJI');
});

test('calculateConsecutiveStreak counts trailing consecutive candles and resets on DOJI', () => {
  const bullRun = [
    makeCandle(1.09, 1.08, 1),
    makeCandle(1.08, 1.082, 2),
    makeCandle(1.082, 1.085, 3),
    makeCandle(1.085, 1.089, 4),
  ];
  assert.deepEqual(calculateConsecutiveStreak(bullRun), { direction: 'BULL', count: 3 });

  const withDoji = [...bullRun, makeCandle(1.089, 1.089, 5)];
  assert.deepEqual(calculateConsecutiveStreak(withDoji), { direction: null, count: 0 });
});

test('evaluateConsecutiveStrategy triggers PUT after N BULL candles and CALL after N BEAR candles', () => {
  const threeBull = [
    makeCandle(1.08, 1.081, 1),
    makeCandle(1.081, 1.082, 2),
    makeCandle(1.082, 1.083, 3),
  ];
  assert.equal(evaluateConsecutiveStrategy(threeBull, 3), 'PUT');
  assert.equal(evaluateConsecutiveStrategy(threeBull, 4), null);

  const threeBear = [
    makeCandle(1.083, 1.082, 1),
    makeCandle(1.082, 1.081, 2),
    makeCandle(1.081, 1.08, 3),
  ];
  assert.equal(evaluateConsecutiveStrategy(threeBear, 3), 'CALL');
});

test('evaluateSma100MacdRsiStrategy computes SMA 100 overlay, requires fresh impulse, and rejects counter-trend candles', () => {
  const shortSeries = Array.from({ length: 40 }, (_, i) =>
    makeCandle(1.08 + i * 0.0001, 1.0801 + i * 0.0001, 1000 + i * 60),
  );
  const resShort = evaluateSma100MacdRsiStrategy(shortSeries);
  assert.equal(resShort.direction, null);
  assert.equal(resShort.sma100, null);

  // Build 130 bars: uptrend above SMA100, pullback cooling RSI & MACD, then fresh bullish cross on bar 129
  const bullSeries: Candle[] = [];
  let price = 1.05;
  for (let i = 0; i < 130; i++) {
    let delta = 0.00018;
    if (i >= 95 && i < 118) {
      delta = i % 2 === 0 ? -0.00028 : 0.00014;
    } else if (i >= 118 && i < 127) {
      delta = i % 2 === 0 ? -0.00012 : 0.00018;
    } else if (i === 127) {
      delta = -0.00016;
    } else if (i === 128) {
      delta = 0.00018;
    } else if (i === 129) {
      delta = 0.00052;
    }
    const open = price;
    const close = price + delta;
    bullSeries.push(makeCandle(open, close, 1000 + i * 60));
    price = close;
  }
  const resBull = evaluateSma100MacdRsiStrategy(bullSeries);
  assert.ok(resBull.sma100 !== null, 'SMA 100 should be computed for 130 bars');
  assert.equal(resBull.plots.length, 1);
  assert.equal(resBull.plots[0].name, 'SMA 100');
  assert.equal(resBull.direction, 'CALL');

  // Turning the final candle bearish (even at the same close) must be rejected to prevent false signals
  const counterTrend = bullSeries.map((c, idx) =>
    idx === bullSeries.length - 1 ? makeCandle(c.close + 0.0004, c.close, c.to) : c,
  );
  const resRejected = evaluateSma100MacdRsiStrategy(counterTrend);
  assert.equal(resRejected.direction, null, 'Bearish candle must never fire a CALL signal');
});

test('getExpirationMinutesForTimeframe, getStandardCandleBounds, and formatCountdown standardize M1/M5/M15', () => {
  assert.equal(getExpirationMinutesForTimeframe(60), 1);
  assert.equal(getExpirationMinutesForTimeframe(300), 5);
  assert.equal(getExpirationMinutesForTimeframe(900), 15);

  // 1700001000 is an exact multiple of 60, 300, and 900
  assert.deepEqual(getStandardCandleBounds(1700001015, 60), {
    from: 1700001000,
    to: 1700001060,
    secondsToClose: 45,
  });
  assert.deepEqual(getStandardCandleBounds(1700001015, 300), {
    from: 1700001000,
    to: 1700001300,
    secondsToClose: 285,
  });
  assert.deepEqual(getStandardCandleBounds(1700001015, 900), {
    from: 1700001000,
    to: 1700001900,
    secondsToClose: 885,
  });

  assert.equal(formatCountdown(290), '04:50');
  assert.equal(formatCountdown(10), '00:10');
  assert.equal(formatCountdown(900), '15:00');
});

test('getSecondsToCandleClose computes accurate M1/M5/M15 countdown and never freezes M5 at 01:00', () => {
  // M5 bar closing at 1700001300; current time is 1700001015 (285s remaining = 04:45)
  const nowMs = 1_700_001_015 * 1000;
  const m5Remaining = getSecondsToCandleClose(1_700_001_300, nowMs, 300);
  assert.equal(m5Remaining, 285);
  assert.equal(formatCountdown(m5Remaining), '04:45');

  const m15Remaining = getSecondsToCandleClose(1_700_001_900, nowMs, 900);
  assert.equal(m15Remaining, 885);
  assert.equal(formatCountdown(m15Remaining), '14:45');

  const m1Remaining = getSecondsToCandleClose(1_700_001_060, nowMs, 60);
  assert.equal(m1Remaining, 45);
});

test('splitClosedAndFormingCandles separates open forming candle from closed history and populates conditionsSummary', () => {
  const c1 = makeCandle(1.08, 1.081, 1_700_001_060);
  const c2 = makeCandle(1.081, 1.082, 1_700_001_120);
  const c3 = makeCandle(1.082, 1.083, 1_700_001_180);
  const forming = makeCandle(1.083, 1.0825, 1_700_001_240);

  // At 1_700_001_200, c1..c3 are closed (to <= nowSec), while forming (to = 1_700_001_240) is open
  const split = splitClosedAndFormingCandles([c1, c2, c3, forming], 1_700_001_200);
  assert.equal(split.closedCount, 3);
  assert.equal(split.formingCandle?.to, forming.to);
  assert.equal(split.closedCandles.length, 3);
  assert.equal(split.closedCandles[2].to, c3.to);

  const consSummary = buildConsecutiveConditionsSummary(split.closedCandles, 3);
  assert.ok(consSummary);
  assert.equal(consSummary!.signalDirection, 'PUT');
  assert.equal(consSummary!.putConditions[0].met, true);
  assert.equal(consSummary!.callConditions[0].met, false);
});

test('evaluateSignalOutcome resolves WIN, LOSS, and TIE for CALL and PUT', () => {
  assert.equal(evaluateSignalOutcome('CALL', 1.08, 1.085), 'WIN');
  assert.equal(evaluateSignalOutcome('CALL', 1.08, 1.075), 'LOSS');
  assert.equal(evaluateSignalOutcome('CALL', 1.08, 1.08), 'TIE');

  assert.equal(evaluateSignalOutcome('PUT', 1.08, 1.075), 'WIN');
  assert.equal(evaluateSignalOutcome('PUT', 1.08, 1.085), 'LOSS');
  assert.equal(evaluateSignalOutcome('PUT', 1.08, 1.08), 'TIE');
});

test('checkRiskLimits enforces Stop Win and Stop Loss thresholds strictly', () => {
  assert.equal(checkRiskLimits(0, 20, 10), null);
  assert.equal(checkRiskLimits(19.99, 20, 10), null);
  assert.equal(checkRiskLimits(20, 20, 10), 'STOP_WIN');
  assert.equal(checkRiskLimits(25.5, 20, 10), 'STOP_WIN');
  assert.equal(checkRiskLimits(-9.99, 20, 10), null);
  assert.equal(checkRiskLimits(-10, 20, 10), 'STOP_LOSS');
  assert.equal(checkRiskLimits(-14.2, 20, 10), 'STOP_LOSS');
});

test('formatCurrency and formatSignedCurrency render clean pt-BR values', () => {
  assert.equal(formatCurrency(10000), '$ 10.000,00');
  assert.equal(formatSignedCurrency(12.5), '+$ 12,50');
  assert.equal(formatSignedCurrency(-4), '-$ 4,00');
  assert.equal(formatSignedCurrency(0), '$ 0,00');
});

test('formatPrice uses asset-appropriate decimals', () => {
  assert.equal(formatPrice(1.084251, 'EURUSD-OTC'), '1.08425');
  assert.equal(formatPrice(154.3219, 'USDJPY'), '154.322');
  assert.equal(formatPrice(94250.5, 'BTCUSD'), '94250.50');
  assert.equal(formatPrice(undefined, 'EURUSD'), '—');
});

test('formatTimeframeLabel formats standard timeframes', () => {
  assert.equal(formatTimeframeLabel(60), 'M1 (60s)');
  assert.equal(formatTimeframeLabel(300), 'M5 (300s)');
  assert.equal(formatTimeframeLabel(900), 'M15 (900s)');
});

test('normalizeBackendUrl trims trailing slashes and rejects invalid protocols', () => {
  assert.deepEqual(normalizeBackendUrl('  http://localhost:8000///  '), {
    ok: true,
    url: 'http://localhost:8000',
  });
  const invalidProto = normalizeBackendUrl('ftp://localhost:8000');
  assert.equal(invalidProto.ok, false);
  const empty = normalizeBackendUrl('   ');
  assert.equal(empty.ok, false);
});

test('countSignalsToday counts only signals from the reference local date', () => {
  const ref = new Date(2026, 11, 22, 14, 0, 0);
  const signals: SignalItem[] = [
    {
      id: '1',
      timestamp: new Date(2026, 11, 22, 9, 15, 0).toISOString(),
      asset: 'EURUSD',
      timeframe: 60,
      direction: 'CALL',
      price: 1.0842,
      telegram_sent: true,
    },
    {
      id: '2',
      timestamp: new Date(2026, 11, 22, 13, 45, 0).toISOString(),
      asset: 'GBPUSD',
      timeframe: 300,
      direction: 'PUT',
      price: 1.2671,
      telegram_sent: false,
    },
    {
      id: '3',
      timestamp: new Date(2026, 11, 21, 23, 59, 0).toISOString(),
      asset: 'EURUSD',
      timeframe: 60,
      direction: 'CALL',
      price: 1.081,
      telegram_sent: true,
    },
  ];

  assert.equal(countSignalsToday(signals, ref), 2);
});

test('formatNetworkError surfaces clear offline/CORS explanation for TypeError', () => {
  const msg = formatNetworkError(new TypeError('Failed to fetch'), 'http://localhost:8000', '/api/connect');
  assert.match(msg, /Backend local offline ou bloqueado por CORS/i);
  assert.match(msg, /http:\/\/localhost:8000\/api\/connect/);
});

test('formatElapsedDuration formats active monitoring seconds into HH:MM:SS cleanly', () => {
  assert.equal(formatElapsedDuration(undefined), '00:00:00');
  assert.equal(formatElapsedDuration(null), '00:00:00');
  assert.equal(formatElapsedDuration(-15), '00:00:00');
  assert.equal(formatElapsedDuration(0), '00:00:00');
  assert.equal(formatElapsedDuration(7), '00:00:07');
  assert.equal(formatElapsedDuration(65), '00:01:05');
  assert.equal(formatElapsedDuration(3661), '01:01:01');
  assert.equal(formatElapsedDuration(36000 + 120 + 9), '10:02:09');
});

test('sliceShapesToWindow filters shapes outside the visible window, re-indexes barIndex, and attaches candleTo', () => {
  const candles = Array.from({ length: 100 }, (_, i) =>
    makeCandle(1.08, 1.081, 1_700_000_000 + i * 60),
  );
  const rawShapes: ScriptShapeEvent[] = [
    { barIndex: 10, name: 'OLD', text: 'CALL', direction: 'CALL', kind: 'signal', color: '#00FF88' },
    { barIndex: 64, name: 'EDGE_IN', text: 'CALL', direction: 'CALL', kind: 'signal', color: '#00FF88' },
    { barIndex: 82, name: 'ENG', text: 'ENG', kind: 'pattern', color: '#FBBF24' },
    { barIndex: 99, name: 'LAST', text: 'PUT', direction: 'PUT', kind: 'signal', color: '#FF3355' },
  ];

  const sliced = sliceShapesToWindow(rawShapes, 100, 36, candles);
  assert.equal(sliced.length, 3);
  assert.equal(sliced[0].barIndex, 0);
  assert.equal(sliced[0].candleTo, candles[64].to);
  assert.equal(sliced[1].barIndex, 18);
  assert.equal(sliced[1].candleTo, candles[82].to);
  assert.equal(sliced[2].barIndex, 35);
  assert.equal(sliced[2].candleTo, candles[99].to);
});
