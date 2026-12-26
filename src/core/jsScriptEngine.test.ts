import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candle } from '../types.ts';
import {
  BOLLINGER_REVERSAO_JS_CODE,
  CONFLUENCIA_TOTAL_V3_CODE,
  EMA_RSI_CROSS_SCRIPT_CODE,
} from './defaultScripts.ts';
import {
  evaluateJsScript,
  evaluateStrategyScript,
  isLegacyLuaScript,
} from './jsScriptEngine.ts';
import { extractLiveScriptSignal } from './quadcodeEngine.ts';
import {
  clampChartBars,
  sanitizeFirestoreId,
  sanitizeScriptPayload,
  sanitizeVaultPayload,
} from '../services/vaultSanitizers.ts';

function buildTrendingCandles(count: number): Candle[] {
  const candles: Candle[] = [];
  let price = 1.08;
  const startSec = 1797900000;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 10) * 0.0012;
    const drift = i < 160 ? 0.00022 : -0.00018;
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

test('JS engine executes Confluencia Total V3 (JS) end-to-end with EMA plots and conditionsSummary', () => {
  const candles = buildTrendingCandles(260);
  const res = evaluateJsScript(CONFLUENCIA_TOTAL_V3_CODE, candles, { closedBarCount: 259 });

  assert.equal(res.ok, true, res.error);
  assert.equal(res.instrumentName, 'Confluência Total V3 (JS)');
  assert.equal(res.shortName, 'CONFLUENCIA JS');
  assert.ok(res.inputCount >= 10, `Expected >= 10 params, got ${res.inputCount}`);
  assert.equal(res.summary.barsEvaluated, 259);
  assert.equal(res.plots.length, 5);
  // Forming bar 259 must be masked as null
  assert.equal(res.plots[0].values.length, 260);
  assert.equal(res.plots[0].values[259], null);
  assert.equal(typeof res.plots[2].values[258], 'number');
  assert.ok(res.conditionsSummary, 'Expected conditionsSummary on last closed bar');
  assert.equal(res.conditionsSummary!.candleTo, candles[258].to);
});

test('JS engine emits CALL and PUT signals on EMA+RSI crossover and Bollinger scripts', () => {
  const candles: Candle[] = [];
  let price = 1.1;
  const startSec = 1797900000;
  for (let i = 0; i < 80; i++) {
    const step = i < 30 ? -0.0006 : i < 55 ? 0.0009 : -0.0009;
    const open = price;
    const close = Number((open + step).toFixed(5));
    candles.push({
      open,
      close,
      high: Number((Math.max(open, close) + 0.00025).toFixed(5)),
      low: Number((Math.min(open, close) - 0.00025).toFixed(5)),
      volume: 150,
      to: startSec + i * 60,
    });
    price = close;
  }

  const res = evaluateJsScript(EMA_RSI_CROSS_SCRIPT_CODE, candles);
  assert.equal(res.ok, true, res.error);
  assert.ok(res.summary.totalCalls >= 1, 'Expected >= 1 CALL on bullish cross');
  assert.ok(res.summary.totalPuts >= 1, 'Expected >= 1 PUT on bearish cross');

  const bbRes = evaluateJsScript(BOLLINGER_REVERSAO_JS_CODE, candles);
  assert.equal(bbRes.ok, true, bbRes.error);
  assert.equal(bbRes.plots.length, 3);
});

test('JS engine strictly excludes forming candle from signal shapes and extractLiveScriptSignal', () => {
  const candles = buildTrendingCandles(30);
  candles[28] = { open: 1.09, close: 1.096, high: 1.097, low: 1.089, volume: 180, to: candles[28].to };
  candles[29] = { open: 1.096, close: 1.09, high: 1.097, low: 1.089, volume: 180, to: candles[29].to };

  const script = `
instrument({ name: "Strict Close JS", shortName: "STRICT" });
for (let i = 0; i < length; i++) {
  if (close[i] > open[i]) signalCall(i);
  if (close[i] < open[i]) signalPut(i);
}
`;
  const res = evaluateJsScript(script, candles, { closedBarCount: 29 });
  assert.equal(res.ok, true, res.error);
  assert.equal(
    res.shapes.some((s) => s.barIndex >= 29),
    false,
    'Forming bar 29 must never receive a shape',
  );
  const match = extractLiveScriptSignal(res, candles, 29);
  assert.ok(match);
  assert.equal(match!.direction, 'CALL');
  assert.equal(match!.signalBarTo, candles[28].to);
});

test('JS engine blocks unsafe sandbox identifiers and syntax errors cleanly', () => {
  const candles = buildTrendingCandles(15);
  const blocked = evaluateJsScript('fetch("https://example.com");', candles);
  assert.equal(blocked.ok, false);
  assert.match(blocked.error ?? '', /não permitido/i);

  const syntaxErr = evaluateJsScript('for (let i = 0; i <', candles);
  assert.equal(syntaxErr.ok, false);
  assert.match(syntaxErr.error ?? '', /Erro no script JavaScript/i);
});

test('evaluateStrategyScript auto-detects legacy Lua vs JavaScript', () => {
  const candles = buildTrendingCandles(40);
  const luaSample = `
instrument { name = "Legacy Lua", short_name = "LUA", overlay = true }
ef = ema(close, 5)
plot(ef, "EMA5", "#00E5FF", 2)
plot_shape(close > open, "CALL", shape_style.arrowup, shape_size.large, "#00FF88", shape_location.belowbar, 0, "CALL", "#00FF88")
`;
  assert.equal(isLegacyLuaScript(luaSample), true);
  assert.equal(isLegacyLuaScript(CONFLUENCIA_TOTAL_V3_CODE), false);

  const luaRes = evaluateStrategyScript(luaSample, candles);
  assert.equal(luaRes.ok, true, luaRes.error);
  assert.equal(luaRes.instrumentName, 'Legacy Lua');

  const jsRes = evaluateStrategyScript(EMA_RSI_CROSS_SCRIPT_CODE, candles);
  assert.equal(jsRes.ok, true, jsRes.error);
  assert.equal(jsRes.shortName, 'EMA+RSI JS');
});

test('Firebase storage pure sanitizers clamp chart zoom (10..100) and validate payloads', () => {
  assert.equal(clampChartBars(5), 10);
  assert.equal(clampChartBars(150), 100);
  assert.equal(clampChartBars(42.7), 43);
  assert.equal(clampChartBars(undefined), 40);

  assert.equal(sanitizeFirestoreId('My Custom Script! #1'), 'My-Custom-Script-1');

  const vault = sanitizeVaultPayload('uid_123', {
    iqEmail: '  trader@example.com ',
    iqPassword: 'secret',
    telegramToken: '123:abc',
    telegramChatId: '987654',
    globalTimeframe: 300,
    chartVisibleBars: 999,
    amount: -5,
  });
  assert.equal(vault.ownerId, 'uid_123');
  assert.equal(vault.iqEmail, 'trader@example.com');
  assert.equal(vault.globalTimeframe, 300);
  assert.equal(vault.chartVisibleBars, 100);
  assert.equal(vault.amount, 2);

  const scriptPayload = sanitizeScriptPayload('uid_123', {
    id: 'test-js',
    name: '  Meu Script JS ',
    shortName: 'MEU JS',
    language: 'javascript',
    code: 'signalCall(0);',
    updatedAt: new Date().toISOString(),
  });
  assert.equal(scriptPayload.ownerId, 'uid_123');
  assert.equal(scriptPayload.language, 'javascript');
  assert.equal(scriptPayload.name, 'Meu Script JS');
});
