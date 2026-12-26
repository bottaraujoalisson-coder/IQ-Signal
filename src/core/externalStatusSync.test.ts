import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFLUENCIA_TOTAL_V3_CODE, DEFAULT_SCRIPTS } from './defaultScripts.ts';
import {
  areCandleSeriesIdentical,
  buildCandlesSignature,
  evaluateSlotFromCandles,
  extractMultiAssetStatusFrames,
  findMatchingSlotsForMonitor,
  formatInitialDiagnosticLog,
  mergeExternalCandles,
  normalizeExternalCandle,
  normalizeExternalCandles,
  validateAssetCandlesResponse,
  type RawExternalCandle,
} from './externalStatusSync.ts';
import type { MonitorSlotConfig } from '../types.ts';

function buildFlaskCandles(count: number, startSec = 1_798_000_000, tf = 60): RawExternalCandle[] {
  const out: RawExternalCandle[] = [];
  let price = 1.085;
  for (let i = 0; i < count; i++) {
    const from = startSec + i * tf;
    const to = from + tf;
    // Structured swings + pullbacks to exercise EMA 21/50/200, S/R Macro, ATR and signals
    const wave = Math.sin(i / 9) * 0.0009;
    const trend = i < 180 ? 0.00014 : -0.00012;
    const open = Number(price.toFixed(5));
    const close = Number((open + trend + wave * 0.35).toFixed(5));
    const high = Number((Math.max(open, close) + 0.00042).toFixed(5));
    const low = Number((Math.min(open, close) - 0.00042).toFixed(5));
    price = close;
    out.push({
      time: from,
      from,
      to,
      open,
      high,
      low,
      close,
      volume: 140 + (i % 45),
    });
  }
  return out;
}

test('normalizeExternalCandle handles Flask server.py format ({ time, from, to, open, high, low, close, volume }) and fallbacks', () => {
  const c = normalizeExternalCandle(
    {
      time: 1_798_000_000,
      from: 1_798_000_000,
      to: 1_798_000_060,
      open: 1.0851,
      high: 1.0859,
      low: 1.0848,
      close: 1.0855,
      volume: 215,
    },
    60,
  );
  assert.deepEqual(c, {
    open: 1.0851,
    close: 1.0855,
    high: 1.0859,
    low: 1.0848,
    volume: 215,
    to: 1_798_000_060,
    from: 1_798_000_000,
    time: 1_798_000_000,
  });

  // Fallback when only `time` + `min`/`max` are provided (ms timestamp normalized to seconds)
  const fallback = normalizeExternalCandle(
    {
      time: 1_798_000_120_000,
      open: '1.0855',
      close: '1.0860',
      max: '1.0865',
      min: '1.0850',
      volume: '88',
    },
    60,
  );
  assert.ok(fallback);
  assert.equal(fallback!.to, 1_798_000_120);
  assert.equal(fallback!.high, 1.0865);
  assert.equal(fallback!.low, 1.085);
  assert.equal(fallback!.volume, 88);
});

test('normalizeExternalCandles and mergeExternalCandles preserve all 310+ candles without truncating to 60', () => {
  const raw310 = buildFlaskCandles(310);
  // Shuffle order slightly to verify chronological sorting & deduplication
  const reversed = [...raw310].reverse();
  const normalized = normalizeExternalCandles(reversed, 60);

  assert.equal(normalized.length, 310, 'Must preserve all 310 candles in memory (never slice to 60)');
  assert.ok(normalized[0].to < normalized[309].to, 'Candles must be sorted chronologically ascending');

  // Merge a live update to the latest bar + 1 brand-new bar
  const latest = raw310[309];
  const updatedLast: RawExternalCandle = {
    ...latest,
    close: Number((Number(latest.close) + 0.0003).toFixed(5)),
  };
  const nextBar: RawExternalCandle = {
    time: Number(latest.to),
    from: Number(latest.to),
    to: Number(latest.to) + 60,
    open: updatedLast.close,
    high: Number((Number(updatedLast.close) + 0.0004).toFixed(5)),
    low: Number((Number(updatedLast.close) - 0.0002).toFixed(5)),
    close: Number((Number(updatedLast.close) + 0.0001).toFixed(5)),
    volume: 95,
  };

  const merged = mergeExternalCandles(normalized, [updatedLast], nextBar, 60);
  assert.equal(merged.length, 311);
  assert.equal(merged[309].close, updatedLast.close);
  assert.equal(merged[310].to, nextBar.to);
});

test('evaluateSlotFromCandles runs untouched Confluencia Total V3 on 310 Flask candles and produces all 5 overlay lines', () => {
  const raw310 = buildFlaskCandles(310);
  const candles = normalizeExternalCandles(raw310, 60);
  assert.equal(candles.length, 310);

  const slot: MonitorSlotConfig = {
    id: 'slot-1',
    asset: 'EURUSD-OTC',
    timeframe: 60,
    strategy: 'quadcode_script',
    consecutiveCandles: 3,
    scriptId: DEFAULT_SCRIPTS[0].id,
    enabled: true,
  };

  const afterLastTo = candles[candles.length - 1].to + 10;
  const res = evaluateSlotFromCandles(slot, candles, DEFAULT_SCRIPTS, 36, afterLastTo);
  assert.equal(res.error, null, `Unexpected script error: ${res.error}`);
  assert.equal(res.scriptName, 'CONFLUENCIA JS');
  assert.equal(res.overlayLineCount, 5, 'Expected all 5 Confluencia V3 overlay lines');
  assert.equal(res.closedCandleCount, 310);
  assert.ok(res.conditionsSummary, 'Confluencia V3 must produce closed-candle conditionsSummary');

  const plotNames = res.plots.map((p) => p.name);
  assert.ok(plotNames.includes('EMA 21'), `Missing EMA 21 in ${plotNames.join(', ')}`);
  assert.ok(plotNames.includes('EMA 50'), `Missing EMA 50 in ${plotNames.join(', ')}`);
  assert.ok(plotNames.includes('EMA 200'), `Missing EMA 200 in ${plotNames.join(', ')}`);
  assert.ok(plotNames.includes('Resistencia Macro'), `Missing Resistencia Macro in ${plotNames.join(', ')}`);
  assert.ok(plotNames.includes('Suporte Macro'), `Missing Suporte Macro in ${plotNames.join(', ')}`);

  // Every single one of the 5 lines must have numeric values on the latest visible bar (requires >= 200 bars in memory!)
  for (const pl of res.plots) {
    assert.equal(pl.values.length, 36, `Visible plot ${pl.name} must align with 36 visible bars`);
    const lastVal = pl.values[pl.values.length - 1];
    assert.equal(
      typeof lastVal,
      'number',
      `Plot ${pl.name} must have a finite numeric value with 310 candles in memory`,
    );
  }

  // When the final candle is still forming (nowSec < lastCandle.to), closedCandleCount must be 309
  const duringForming = candles[candles.length - 1].to - 25;
  const resForming = evaluateSlotFromCandles(slot, candles, DEFAULT_SCRIPTS, 36, duringForming);
  assert.equal(resForming.closedCandleCount, 309);
  assert.equal(resForming.shapes.some((s) => s.barIndex === 35), false, 'No marker may paint on open forming candle');

  // Verify the default JS script string still matches expected instrument header
  assert.match(CONFLUENCIA_TOTAL_V3_CODE, /Confluência Total V3 \(JS\)/);
});

test('evaluateSlotFromCandles surfaces CALL, PUT, WIN, LOSS, and EMP shapes for chart rendering', () => {
  const candles = normalizeExternalCandles(buildFlaskCandles(80), 60);
  const scriptWithResults = {
    id: 'test-res-script',
    name: 'Test Markers',
    shortName: 'MARKERS',
    updatedAt: '2026-12-22T00:00:00.000Z',
    code: `
instrument { name = "Test Markers", short_name = "MARKERS", overlay = true }
local e1 = ema(close, 5)
plot(e1, "EMA 5", "#00E5FF", 2)
plot_shape(close > open, "CALL", shape_style.triangleup, shape_size.huge, "#00FF88", shape_location.belowbar, 0, "CALL", "#FFFFFF")
plot_shape(close < open, "PUT", shape_style.triangledown, shape_size.huge, "#FF3355", shape_location.abovebar, 0, "PUT", "#FFFFFF")
plot_shape(close > open, "WIN", shape_style.labelup, shape_size.small, "#00FF88", shape_location.abovebar, 0, "WIN", "#FFFFFF")
plot_shape(close < open, "LOSS", shape_style.labeldown, shape_size.small, "#FF3355", shape_location.belowbar, 0, "LOSS", "#FFFFFF")
plot_shape(close == open, "EMP", shape_style.circle, shape_size.small, "#CCCCCC", shape_location.abovebar, 0, "EMP", "#FFFFFF")
`,
  };
  const slot: MonitorSlotConfig = {
    id: 'slot-markers',
    asset: 'EURUSD-OTC',
    timeframe: 60,
    strategy: 'quadcode_script',
    consecutiveCandles: 3,
    scriptId: scriptWithResults.id,
    enabled: true,
  };

  const afterLastTo = candles[candles.length - 1].to + 10;
  const res = evaluateSlotFromCandles(slot, candles, [scriptWithResults], 36, afterLastTo);
  assert.equal(res.error, null);
  assert.equal(res.overlayLineCount, 1);
  assert.ok(res.callCount >= 1);
  assert.ok(res.putCount >= 1);
  assert.ok(res.resultCount >= 1);
  assert.ok(res.shapes.some((s) => s.kind === 'signal' && s.direction === 'CALL'));
  assert.ok(res.shapes.some((s) => s.kind === 'signal' && s.direction === 'PUT'));
  assert.ok(res.shapes.some((s) => s.kind === 'result'));
  for (const sh of res.shapes) {
    assert.equal(typeof sh.candleTo, 'number');
    assert.ok(sh.barIndex >= 0 && sh.barIndex < 36);
  }
});

test('formatInitialDiagnosticLog formats concise first-load summary with counts and errors', () => {
  const line = formatInitialDiagnosticLog({
    asset: 'EURUSD-OTC',
    receivedFromStatus: 310,
    inMemoryCount: 310,
    strategyLabel: 'Motor Lua (CONFLUENCIA V3)',
    overlayLineCount: 5,
    totalAlerts: 12,
    callCount: 4,
    putCount: 3,
    resultCount: 5,
    error: null,
  });
  assert.match(line, /EURUSD-OTC/);
  assert.match(line, /310 velas recebidas de \/api\/status/);
  assert.match(line, /310 em memória/);
  assert.match(line, /5 linhas overlay/);
  assert.match(line, /12 alertas \(4 CALL \/ 3 PUT \/ 5 WIN-LOSS-EMP\)/);
  assert.match(line, /Erros: nenhum/);
});

test('validateAssetCandlesResponse rejects cloned primary candles and asset mismatches while accepting distinct asset series', () => {
  const eurusd = normalizeExternalCandles(buildFlaskCandles(60, 1_798_000_000, 60), 60);
  const gbpusd = eurusd.map((c) => ({
    ...c,
    open: Number((c.open + 0.18).toFixed(5)),
    high: Number((c.high + 0.18).toFixed(5)),
    low: Number((c.low + 0.18).toFixed(5)),
    close: Number((c.close + 0.18).toFixed(5)),
  }));

  assert.equal(areCandleSeriesIdentical(eurusd, eurusd), true);
  assert.equal(areCandleSeriesIdentical(eurusd, gbpusd), false);

  // Server ignored ?asset=GBPUSD-OTC and returned EURUSD-OTC candles without `asset` field
  const cloned = validateAssetCandlesResponse({
    requestedAsset: 'GBPUSD-OTC',
    returnedAsset: undefined,
    candles: eurusd,
    referenceAsset: 'EURUSD-OTC',
    referenceCandles: eurusd,
  });
  assert.deepEqual(cloned, { ok: false, reason: 'cloned_from_primary' });

  // Server echoed `asset: 'GBPUSD-OTC'` in JSON while returning identical EURUSD-OTC candles!
  const clonedWithEchoedAsset = validateAssetCandlesResponse({
    requestedAsset: 'GBPUSD-OTC',
    returnedAsset: 'GBPUSD-OTC',
    candles: eurusd,
    referenceAsset: 'EURUSD-OTC',
    referenceCandles: eurusd,
  });
  assert.deepEqual(clonedWithEchoedAsset, { ok: false, reason: 'cloned_from_primary' });

  // Server explicitly returned wrong asset field
  const mismatched = validateAssetCandlesResponse({
    requestedAsset: 'GBPUSD-OTC',
    returnedAsset: 'EURUSD-OTC',
    candles: gbpusd,
    referenceAsset: 'EURUSD-OTC',
    referenceCandles: eurusd,
  });
  assert.deepEqual(mismatched, { ok: false, reason: 'asset_mismatch' });

  // Genuine distinct GBPUSD-OTC candles pass
  const valid = validateAssetCandlesResponse({
    requestedAsset: 'GBPUSD-OTC',
    returnedAsset: 'GBPUSD-OTC',
    candles: gbpusd,
    referenceAsset: 'EURUSD-OTC',
    referenceCandles: eurusd,
  });
  assert.deepEqual(valid, { ok: true });
});

test('findMatchingSlotsForMonitor strictly isolates assets and never assigns Asset A to a slot configured for Asset B', () => {
  const slots: MonitorSlotConfig[] = [
    {
      id: 'slot-1',
      asset: 'EURUSD-OTC',
      timeframe: 60,
      strategy: 'sma100_macd_rsi',
      consecutiveCandles: 3,
      scriptId: DEFAULT_SCRIPTS[0].id,
      enabled: true,
    },
    {
      id: 'slot-2',
      asset: 'GBPUSD-OTC',
      timeframe: 60,
      strategy: 'quadcode_script',
      consecutiveCandles: 3,
      scriptId: DEFAULT_SCRIPTS[0].id,
      enabled: true,
    },
  ];

  // Even if monitor.id happens to collide with slot-2, asset mismatch must route to slot-1 (EURUSD-OTC), never slot-2!
  const matched = findMatchingSlotsForMonitor(
    { id: 'slot-2', asset: 'EURUSD-OTC', timeframe: 60 },
    slots,
  );
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'slot-1');
  assert.equal(matched[0].asset, 'EURUSD-OTC');

  // Unknown asset must return [] (never fall back to any configured slot)
  const none = findMatchingSlotsForMonitor(
    { id: 'slot-1', asset: 'USDJPY-OTC', timeframe: 60 },
    slots,
  );
  assert.equal(none.length, 0);
});

test('evaluateSlotFromCandles emits CALL/PUT/WIN/LOSS shapes and liveTrigger for sma100_macd_rsi and consecutive_candles', () => {
  const candles = normalizeExternalCandles(buildFlaskCandles(180, 1_798_000_000, 60), 60);

  const consSlot: MonitorSlotConfig = {
    id: 'slot-cons',
    asset: 'EURUSD-OTC',
    timeframe: 60,
    strategy: 'consecutive_candles',
    consecutiveCandles: 3,
    scriptId: DEFAULT_SCRIPTS[0].id,
    enabled: true,
  };
  const afterLastTo = candles[candles.length - 1].to + 10;
  const consRes = evaluateSlotFromCandles(consSlot, candles, DEFAULT_SCRIPTS, 100, afterLastTo);
  assert.equal(consRes.error, null);
  assert.ok(consRes.callCount + consRes.putCount >= 1, 'Consecutive strategy must emit CALL/PUT chart alerts');
  assert.ok(consRes.resultCount >= 1, 'Consecutive strategy must emit WIN/LOSS/EMP result badges');
  assert.ok(consRes.shapes.some((s) => s.kind === 'signal'));
  assert.ok(consRes.shapes.some((s) => s.kind === 'result'));
  assert.ok(consRes.conditionsSummary, 'Consecutive strategy must produce conditionsSummary');

  const smaSlot: MonitorSlotConfig = {
    id: 'slot-sma',
    asset: 'EURUSD-OTC',
    timeframe: 60,
    strategy: 'sma100_macd_rsi',
    consecutiveCandles: 3,
    scriptId: DEFAULT_SCRIPTS[0].id,
    enabled: true,
  };
  const smaRes = evaluateSlotFromCandles(smaSlot, candles, DEFAULT_SCRIPTS, 100, afterLastTo);
  assert.equal(smaRes.error, null);
  assert.equal(smaRes.overlayLineCount, 1, 'SMA 100 plot must be present');
  assert.ok(smaRes.callCount + smaRes.putCount >= 1, 'SMA100+MACD+RSI must emit CALL/PUT chart alerts');
  assert.ok(smaRes.shapes.some((s) => s.kind === 'signal'));
  assert.ok(smaRes.conditionsSummary, 'SMA100+MACD+RSI must produce conditionsSummary');
});

test('extractMultiAssetStatusFrames isolates candles_by_asset, last_candle_by_asset, and asset_errors with 310 candles per asset', () => {
  const eurusdRaw = buildFlaskCandles(310, 1_798_000_000, 60);
  const gbpusdRaw = buildFlaskCandles(310, 1_798_000_000, 60).map((c) => ({
    ...c,
    open: Number((Number(c.open) + 0.215).toFixed(5)),
    high: Number((Number(c.high) + 0.215).toFixed(5)),
    low: Number((Number(c.low) + 0.215).toFixed(5)),
    close: Number((Number(c.close) + 0.215).toFixed(5)),
  }));

  const eurusdLast = {
    ...eurusdRaw[309],
    close: Number((Number(eurusdRaw[309].close) + 0.00025).toFixed(5)),
  };
  const gbpusdLast = {
    ...gbpusdRaw[309],
    close: Number((Number(gbpusdRaw[309].close) - 0.00019).toFixed(5)),
  };

  const extracted = extractMultiAssetStatusFrames({
    asset: 'EURUSD-OTC',
    assets: ['EURUSD-OTC', 'GBPUSD-OTC', 'ATIVO-FECHADO'],
    timeframe: 60,
    candles: eurusdRaw as never[],
    last_candle: eurusdLast as never,
    candles_by_asset: {
      'EURUSD-OTC': eurusdRaw as never[],
      'GBPUSD-OTC': gbpusdRaw as never[],
    },
    last_candle_by_asset: {
      'EURUSD-OTC': eurusdLast as never,
      'GBPUSD-OTC': gbpusdLast as never,
    },
    asset_errors: {
      'ATIVO-FECHADO': 'Nenhuma vela retornada...',
    },
  });

  assert.equal(extracted.hasMultiAssetPayload, true);
  assert.equal(extracted.focusedAsset, 'EURUSD-OTC');
  assert.equal(extracted.frames.length, 3);

  const eurFrame = extracted.frames.find((f) => f.asset === 'EURUSD-OTC')!;
  const gbpFrame = extracted.frames.find((f) => f.asset === 'GBPUSD-OTC')!;
  const closedFrame = extracted.frames.find((f) => f.asset === 'ATIVO-FECHADO')!;

  assert.equal(eurFrame.rawCandles.length, 310);
  assert.equal(eurFrame.marketOpen, true);
  assert.equal(eurFrame.assetError, null);

  assert.equal(gbpFrame.rawCandles.length, 310);
  assert.equal(gbpFrame.marketOpen, true);
  assert.equal(gbpFrame.assetError, null);

  // Strict isolation: closed asset NEVER inherits focused asset's top-level `candles`!
  assert.equal(closedFrame.rawCandles.length, 0);
  assert.equal(closedFrame.rawLastCandle, null);
  assert.equal(closedFrame.marketOpen, false);
  assert.equal(closedFrame.marketStatus, 'CLOSED');
  assert.equal(closedFrame.assetError, 'Nenhuma vela retornada...');

  // Merge each open asset independently and run Confluencia Total V3 (Coesa) over all 310 bars
  const eurMerged = mergeExternalCandles([], eurFrame.rawCandles, eurFrame.rawLastCandle, 60);
  const gbpMerged = mergeExternalCandles([], gbpFrame.rawCandles, gbpFrame.rawLastCandle, 60);
  assert.equal(eurMerged.length, 310);
  assert.equal(gbpMerged.length, 310);
  assert.equal(eurMerged[309].close, eurusdLast.close);
  assert.equal(gbpMerged[309].close, gbpusdLast.close);
  assert.notEqual(eurMerged[309].close, gbpMerged[309].close);

  const gbpEval = evaluateSlotFromCandles(
    {
      id: 'slot-gbp',
      asset: 'GBPUSD-OTC',
      timeframe: 60,
      strategy: 'quadcode_script',
      consecutiveCandles: 3,
      scriptId: DEFAULT_SCRIPTS[0].id,
      enabled: true,
    },
    gbpMerged,
    DEFAULT_SCRIPTS,
    60,
  );
  assert.equal(gbpEval.error, null);
  assert.equal(gbpEval.overlayLineCount, 5);
});

test('buildCandlesSignature invalidates cache when penultimate candle finalizes on bar rollover', () => {
  const base = normalizeExternalCandles(buildFlaskCandles(10, 1_798_000_000, 60), 60);
  const sigBefore = buildCandlesSignature(base);
  const mutatedPenultimate = base.map((c, idx) =>
    idx === base.length - 2 ? { ...c, close: Number((c.close + 0.0005).toFixed(5)) } : c,
  );
  const sigAfter = buildCandlesSignature(mutatedPenultimate);
  assert.notEqual(sigBefore, sigAfter);
});

