import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../types.ts';
import { evaluateQuadCodeScript, extractLiveScriptSignal } from './quadcodeEngine.ts';

const SAMPLE_LUA_CONFLUENCIA = `instrument {
    name = "Confluencia Total V3 (Lua)",
    short_name = "CONFLUENCIA LUA",
    overlay = true
}
input_group {
    "Params",
    ema_fast = input (21, "EMA 21", input.integer, 5, 100, 1),
    ema_mid  = input (50, "EMA 50", input.integer, 10, 200, 1),
    ema_slow = input (200, "EMA 200", input.integer, 50, 500, 1)
}
ema21 = ema(close, ema_fast)
ema50 = ema(close, ema_mid)
ema200 = ema(close, ema_slow)
plot(ema21, "EMA 21", "#00E5FF", 2)
plot(ema50, "EMA 50", "#FFD700", 2)
plot(ema200, "EMA 200", "#FFFFFF", 2)
plot_shape(ema21 ~= nil and ema50 ~= nil and ema21 > ema50 and close > open, "CALL", shape_style.arrowup, shape_size.large, "#00FF88", shape_location.belowbar, 0, "CALL", "#00FF88")
`;

const SAMPLE_LUA_EMA_RSI = `instrument {
    name = "Cruzamento EMA + RSI (Lua)",
    short_name = "EMA+RSI LUA",
    overlay = true
}
ef = ema(close, 9)
es = ema(close, 21)
r  = rsi(close, 14)
plot(ef, "EMA Rapida", "#00E5FF", 2)
plot(es, "EMA Lenta", "#FFD700", 2)
sinal_call = ef ~= nil and es ~= nil and ef > es and ef[1] <= es[1] and r >= 45 and r <= 75
sinal_put  = ef ~= nil and es ~= nil and ef < es and ef[1] >= es[1] and r <= 55 and r >= 25
plot_shape(sinal_call, "CALL", shape_style.arrowup, shape_size.large, "#00FF88", shape_location.belowbar, 0, "CALL", "#00FF88")
plot_shape(sinal_put, "PUT", shape_style.arrowdown, shape_size.large, "#FF3355", shape_location.abovebar, 0, "PUT", "#FF3355")
`;

function buildTrendingCandles(count: number): Candle[] {
  const candles: Candle[] = [];
  let price = 1.08;
  const startSec = 1797900000;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 12) * 0.0012;
    const drift = i < 160 ? 0.00018 : -0.00016;
    const open = price;
    const close = Number((open + drift + wave * 0.25).toFixed(5));
    const high = Number((Math.max(open, close) + 0.00045).toFixed(5));
    const low = Number((Math.min(open, close) - 0.00045).toFixed(5));
    price = close;
    candles.push({
      open,
      close,
      high,
      low,
      volume: 120 + (i % 50),
      to: startSec + i * 60,
    });
  }
  return candles;
}

test('QuadCode Lua fallback parses and executes legacy Lua script with EMA 200', () => {
  const candles = buildTrendingCandles(260);
  const res = evaluateQuadCodeScript(SAMPLE_LUA_CONFLUENCIA, candles);

  assert.equal(res.ok, true, res.error);
  assert.equal(res.instrumentName, 'Confluencia Total V3 (Lua)');
  assert.equal(res.shortName, 'CONFLUENCIA LUA');
  assert.ok(res.inputCount >= 3);
  assert.equal(res.summary.barsEvaluated, 260);
  assert.ok(res.plots.length >= 3);

  const ema200 = res.plots.find((p) => p.name === 'EMA 200');
  assert.ok(ema200, 'Expected EMA 200 plot line');
  assert.equal(ema200!.values[100], null, 'EMA 200 should be null during warmup');
  assert.equal(typeof ema200!.values[259], 'number', 'EMA 200 should be numeric after warmup');
});

test('QuadCode engine triggers CALL and PUT signals automatically via plot_shape', () => {
  const candles: Candle[] = [];
  let price = 1.1;
  const startSec = 1797900000;
  // Downward drift then sharp upward crossover then downward crossover
  for (let i = 0; i < 80; i++) {
    const step = i < 30 ? -0.0006 : i < 55 ? 0.0009 : -0.0009;
    const open = price;
    const close = Number((open + step).toFixed(5));
    candles.push({
      open,
      close,
      high: Number((Math.max(open, close) + 0.0002).toFixed(5)),
      low: Number((Math.min(open, close) - 0.0002).toFixed(5)),
      volume: 150,
      to: startSec + i * 60,
    });
    price = close;
  }

  const res = evaluateQuadCodeScript(SAMPLE_LUA_EMA_RSI, candles);
  assert.equal(res.ok, true, res.error);
  assert.ok(res.summary.totalCalls >= 1, 'Expected at least 1 CALL signal on bullish EMA cross');
  assert.ok(res.summary.totalPuts >= 1, 'Expected at least 1 PUT signal on bearish EMA cross');
  assert.ok(res.latestSignal === 'CALL' || res.latestSignal === 'PUT');
});

test('extractLiveScriptSignal fires strictly on closed candles (never on forming bar or pre-close)', () => {
  const candles = buildTrendingCandles(30);
  // Make bar 28 (last closed bar) strongly bullish (close > open) and bar 29 an open forming candle
  candles[28] = {
    open: 1.09,
    close: 1.095,
    high: 1.096,
    low: 1.089,
    volume: 200,
    to: candles[28].to,
  };
  candles[29] = {
    open: 1.095,
    close: 1.0948,
    high: 1.0955,
    low: 1.0945,
    volume: 100,
    to: candles[29].to,
  };

  // Script simulating Confluencia V3 modo_sinal == 1 (offset = -1, confirmed on previous closed bar)
  const confirmedScript = `
instrument { name = "Confirmed Test", short_name = "CONF", overlay = true }
local bull_cond = (close - open) > 0.004
local bull_s = make_series()
bull_s:set(bull_cond)
plot_shape(bull_s[1] == true, "CALL CONF", shape_style.triangleup, shape_size.huge, "#00FF88", shape_location.belowbar, -1, "CALL", "#FFFFFF")
`;
  const evalConfirmed = evaluateQuadCodeScript(confirmedScript, candles, { closedBarCount: 29 });
  assert.equal(evalConfirmed.ok, true, evalConfirmed.error);
  assert.equal(evalConfirmed.shapes.length, 1);
  assert.equal(evalConfirmed.shapes[0].barIndex, 28);
  assert.equal(evalConfirmed.shapes[0].triggerBarIndex, 29);

  // Confirmed closed-bar signal MUST fire on bar 28 (last closed candle)
  const matchClosed = extractLiveScriptSignal(evalConfirmed, candles, 29);
  assert.ok(matchClosed, 'Confirmed closed-bar signal (offset=-1) must fire on closed bar 28');
  assert.equal(matchClosed!.direction, 'CALL');
  assert.equal(matchClosed!.mode, 'confirmed_close');
  assert.equal(matchClosed!.signalBarTo, candles[28].to);

  // Script with offset = 0 evaluated while bar 29 is still forming (closedBarCount = 29):
  // MUST NOT paint any shape on bar 29 and MUST NOT fire a signal for bar 29!
  const realtimeScript = `
instrument { name = "Forming Bar Guard", short_name = "GUARD", overlay = true }
local ef = ema(close, 5)
plot(ef, "EMA5", "#38BDF8", 2)
plot_shape {
  series = close < open,
  name = "PUT RT",
  style = shape_style.triangledown,
  size = shape_size.large,
  color = "#FF4444",
  location = shape_location.abovebar,
  offset = 0,
  text = "PUT"
}
`;
  const evalForming = evaluateQuadCodeScript(realtimeScript, candles, { closedBarCount: 29 });
  assert.equal(evalForming.ok, true, evalForming.error);
  assert.equal(
    evalForming.shapes.some((s) => s.barIndex >= 29),
    false,
    'Forming bar 29 must NEVER receive any painted shape before closing',
  );
  assert.equal(
    evalForming.plots[0].values[29],
    null,
    'Plot value on forming bar 29 must be masked until bar closes',
  );
  // Bar 28 was bullish (close > open), so PUT must NOT fire on bar 28 either
  assert.equal(extractLiveScriptSignal(evalForming, candles, 29), null);
});

test('QuadCode engine updates local variables reassigned inside if/elseif/else blocks and builds conditionsSummary', () => {
  const candles = buildTrendingCandles(40);
  // Last closed bar (index 38) is strongly bullish; index 39 is forming
  candles[38] = {
    open: 1.09,
    close: 1.096,
    high: 1.097,
    low: 1.0895,
    volume: 220,
    to: candles[38].to,
  };
  const v4StyleScript = `
instrument { name = "CONFLUENCIA V4 AUTO", short_name = "CONFLUENCIA V4", overlay = true }
local e9 = ema(close, 9)
local score_call = 0
local score_put = 0
local filtro_vol = (high - low) > 0.0005
local tendencia_alta = close > e9
local vela_verde = close > open

if filtro_vol then
  score_call = score_call + 1
end
if tendencia_alta then
  score_call = score_call + 1
else
  score_put = score_put + 1
end
if vela_verde then
  score_call = score_call + 1
else
  score_put = score_put + 1
end

plot(e9, "EMA 9", "#00E5FF", 2)
plot_shape(score_call >= 3, "CALL V4", shape_style.triangleup, shape_size.huge, "#00FF88", shape_location.belowbar, 0, "CALL", "#FFFFFF")
plot_shape(score_put >= 3, "PUT V4", shape_style.triangledown, shape_size.huge, "#FF3355", shape_location.abovebar, 0, "PUT", "#FFFFFF")
`;
  const res = evaluateQuadCodeScript(v4StyleScript, candles, { closedBarCount: 39 });
  assert.equal(res.ok, true, res.error);
  const callOn38 = res.shapes.find((s) => s.barIndex === 38 && s.direction === 'CALL');
  assert.ok(
    callOn38,
    'Local variable score_call reassigned inside if blocks must accumulate to 3 and trigger CALL on bar 38',
  );
  assert.equal(
    res.shapes.some((s) => s.barIndex === 39),
    false,
    'Forming bar 39 must never have a shape',
  );
  assert.ok(res.conditionsSummary, 'conditionsSummary must be populated on last closed bar');
  assert.equal(res.conditionsSummary!.candleTo, candles[38].to);
  assert.equal(res.conditionsSummary!.signalDirection, 'CALL');
  assert.ok(res.conditionsSummary!.callConditions.length > 0);
});

test('QuadCode engine supports local series history, user functions, loops, crossover/nz/atr/wma, and table-style plot_shape', () => {
  const candles = buildTrendingCandles(60);
  const customScript = `
instrument { name = "Custom Full Lua", short_name = "CUSTOM", overlay = true }

local function calc_score(a, b)
  local acc = 0
  for i = 1, 3 do
    acc = acc + i
  end
  if a > b then
    return acc
  end
  return -acc
end

local ef = ema(close, 5)
local es = wma(close, 12)
local vol = atr(10)
local total_vol = sum(volume, 5)
local prev_ef = nz(ef[1], close)
local sc = calc_score(ef, prev_ef)
local cross_up = crossover(ef, es)
local cross_dn = crossunder(ef, es)

local k = 0
while k < 2 do
  k = k + 1
  if k == 2 then
    break
  end
end

plot(ef, "EMA5", "#38BDF8", 2)
plot(es, "WMA12", "#F59E0B", 2)
plot_shape {
  series = cross_up and vol > 0 and total_vol > 0 and sc > 0,
  name = "CALL",
  color = "#10B981",
  location = shape_location.belowbar,
  text = "CALL"
}
plot_shape {
  series = cross_dn and not na(vol),
  name = "PUT",
  color = "#EF4444",
  location = shape_location.abovebar,
  text = "PUT"
}
`;
  const res = evaluateQuadCodeScript(customScript, candles);
  assert.equal(res.ok, true, res.error);
  assert.equal(res.plots.length, 2);
  assert.equal(typeof res.plots[0].values[59], 'number');
  assert.equal(typeof res.plots[1].values[59], 'number');
});

test('QuadCode engine catches syntax errors cleanly without throwing', () => {
  const res = evaluateQuadCodeScript('if close > open then plot(close', buildTrendingCandles(10));
  assert.equal(res.ok, false);
  assert.ok(res.error && res.error.length > 0);
});
