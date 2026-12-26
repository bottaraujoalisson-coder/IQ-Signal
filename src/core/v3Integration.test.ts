import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeChartPanWindow,
  computeLast100CandlesWinLoss,
  filterSessionSignals,
  getActiveRunningOrdersByAsset,
  getStandardStrategyDisplayName,
  normalizeAssetSymbolInput,
  resolveMaxMonitorSlots,
} from './chartNavigation';
import {
  buildStatusQuery,
  mapStrategyForBackendStart,
} from './apiClient';
import { DEFAULT_SCRIPTS } from './defaultScripts';
import type {
  Candle,
  MonitorSlotConfig,
  MonitorSlotStatus,
  SignalItem,
} from '../types';

test('computeChartPanWindow clamps pan offset and switches isLive accurately', () => {
  // 200 loaded candles, 40 visible -> maxPanOffset = 160
  const live = computeChartPanWindow(200, 40, 0);
  assert.equal(live.startIndex, 160);
  assert.equal(live.endIndex, 200);
  assert.equal(live.visibleCount, 40);
  assert.equal(live.clampedPanOffset, 0);
  assert.equal(live.maxPanOffset, 160);
  assert.equal(live.isLive, true);

  // Panning 35 bars into history
  const mid = computeChartPanWindow(200, 40, 35);
  assert.equal(mid.startIndex, 125);
  assert.equal(mid.endIndex, 165);
  assert.equal(mid.visibleCount, 40);
  assert.equal(mid.clampedPanOffset, 35);
  assert.equal(mid.isLive, false);

  // Overshooting left clamps at oldest bar (index 0)
  const oldest = computeChartPanWindow(200, 40, 999);
  assert.equal(oldest.startIndex, 0);
  assert.equal(oldest.endIndex, 40);
  assert.equal(oldest.clampedPanOffset, 160);
  assert.equal(oldest.isLive, false);

  // Negative offset clamps to 0 (live)
  const neg = computeChartPanWindow(200, 40, -25);
  assert.equal(neg.clampedPanOffset, 0);
  assert.equal(neg.isLive, true);

  // Visible bars clamped within 10..100
  const zoomedIn = computeChartPanWindow(150, 4, 10);
  assert.equal(zoomedIn.visibleCount, 10);
  assert.equal(zoomedIn.endIndex, 140);
  assert.equal(zoomedIn.startIndex, 130);

  const zoomedOut = computeChartPanWindow(150, 250, 10);
  assert.equal(zoomedOut.visibleCount, 100);
  assert.equal(zoomedOut.endIndex, 140);
  assert.equal(zoomedOut.startIndex, 40);

  // Empty buffer handled gracefully
  const empty = computeChartPanWindow(0, 60, 10);
  assert.equal(empty.visibleCount, 0);
  assert.equal(empty.maxPanOffset, 0);
  assert.equal(empty.isLive, true);
});

test('getActiveRunningOrdersByAsset groups only PENDING CALL/PUT signals per asset', () => {
  const base: Omit<SignalItem, 'id' | 'asset' | 'direction' | 'result'> = {
    timestamp: '2026-12-24T12:00:00Z',
    timeframe: 60,
    price: 1.1025,
    source: 'Script JS',
    telegram_sent: true,
    order_executed: true,
  };

  const signals: SignalItem[] = [
    { ...base, id: '1', asset: 'eurusd-otc', direction: 'CALL', result: 'PENDING' },
    { ...base, id: '2', asset: 'GBPUSD-OTC', direction: 'PUT', result: 'PENDING' },
    { ...base, id: '3', asset: 'USDJPY-OTC', direction: 'CALL', result: 'WIN' },
    { ...base, id: '4', asset: 'AUDUSD-OTC', direction: 'PUT', result: 'FAILED' },
    { ...base, id: '5', asset: 'USDCAD-OTC', direction: 'CALL', result: 'UNKNOWN' },
    { ...base, id: '6', asset: 'EURUSD-OTC', direction: 'PUT', result: 'PENDING' },
  ];

  const active = getActiveRunningOrdersByAsset(signals);
  assert.equal(active.size, 2);

  const eur = active.get('EURUSD-OTC');
  assert.ok(eur);
  assert.equal(eur.count, 2);
  assert.equal(eur.hasCall, true);
  assert.equal(eur.hasPut, true);
  assert.equal(eur.direction, 'CALL');

  const gbp = active.get('GBPUSD-OTC');
  assert.ok(gbp);
  assert.equal(gbp.count, 1);
  assert.equal(gbp.hasCall, false);
  assert.equal(gbp.hasPut, true);

  assert.equal(active.has('USDJPY-OTC'), false);
  assert.equal(active.has('AUDUSD-OTC'), false);
  assert.equal(active.has('USDCAD-OTC'), false);
});

test('buildStatusQuery serializes compact=1, asset, and candles_limit cleanly', () => {
  assert.equal(buildStatusQuery(), '');
  assert.equal(buildStatusQuery({ compact: false }), '');
  assert.equal(buildStatusQuery({ compact: true }), '?compact=1');
  assert.equal(
    buildStatusQuery({ compact: true, focusedAsset: ' eurusd-otc ' }),
    '?compact=1&asset=EURUSD-OTC',
  );
  assert.equal(
    buildStatusQuery({ compact: true, focusedAsset: 'GBPUSD', candlesLimit: 310 }),
    '?compact=1&asset=GBPUSD&candles_limit=310',
  );
});

test('mapStrategyForBackendStart preserves client-side consecutive_candles and maps backend strategies explicitly', () => {
  // CRITICAL v3 rule: client-side strategies must NEVER be rewritten into backend strategies
  assert.equal(mapStrategyForBackendStart('quadcode_script'), 'quadcode_script');
  assert.equal(mapStrategyForBackendStart('sma100_macd_rsi'), 'sma100_macd_rsi');
  assert.equal(mapStrategyForBackendStart('consecutive_candles'), 'consecutive_candles');

  // Explicit backend strategies
  assert.equal(mapStrategyForBackendStart('custom_backend'), 'score_pro_v5');
  assert.equal(mapStrategyForBackendStart('consecutive_3'), 'consecutive_3');
});

test('computeLast100CandlesWinLoss aggregates WIN/LOSS/winRate strictly over the last 100 closed candles per asset', () => {
  const makeSeries = (count: number, startSec: number): Candle[] =>
    Array.from({ length: count }, (_, i) => {
      const base = 1.1 + i * 0.0001;
      return {
        from: startSec + i * 60,
        to: startSec + (i + 1) * 60,
        open: base,
        close: base + 0.00005,
        high: base + 0.0001,
        low: base - 0.0001,
        volume: 100,
      };
    });

  // 111 candles: 110 closed + 1 forming at index 110 -> last 100 closed are indices 10..109
  const eurCandles = makeSeries(111, 1_700_000_000);
  // Make bar 50 -> 51 go UP (CALL WIN), bar 70 -> 71 go DOWN (CALL LOSS), bar 90 -> 91 go DOWN (PUT WIN)
  eurCandles[50].close = 1.12;
  eurCandles[51].close = 1.125; // CALL WIN
  eurCandles[70].close = 1.13;
  eurCandles[71].close = 1.125; // CALL LOSS
  eurCandles[90].close = 1.14;
  eurCandles[91].close = 1.135; // PUT WIN
  // Signal on bar 5 (outside last 100 closed!) should be IGNORED
  eurCandles[5].close = 1.101;
  eurCandles[6].close = 1.105;
  // Signal on bar 109 (very last closed bar — bar 110 is still forming!) should be IGNORED
  eurCandles[109].close = 1.15;
  eurCandles[110].close = 1.16;

  const slots: MonitorSlotConfig[] = [
    {
      id: 's1',
      asset: 'EURUSD-OTC',
      timeframe: 60,
      strategy: 'quadcode_script',
      consecutiveCandles: 3,
      scriptId: DEFAULT_SCRIPTS[0].id,
      enabled: true,
    },
    {
      id: 's2',
      asset: 'GBPUSD-OTC',
      timeframe: 60,
      strategy: 'quadcode_script',
      consecutiveCandles: 3,
      scriptId: DEFAULT_SCRIPTS[0].id,
      enabled: false, // disabled slot must be excluded
    },
  ];

  const statuses: Record<string, MonitorSlotStatus> = {
    s1: {
      id: 's1',
      asset: 'EURUSD-OTC',
      timeframe: 60,
      strategy: 'quadcode_script',
      monitoring: true,
      market_open: true,
      market_status: 'OPEN',
      candle_count: 111,
      closed_candle_count: 110,
      candles: eurCandles,
      shapes: [
        { name: 'old', barIndex: 5, candleTo: eurCandles[5].to, kind: 'signal', direction: 'CALL', text: 'CALL', color: '#22C55E', location: 'belowbar' },
        { name: 'win1', barIndex: 50, candleTo: eurCandles[50].to, kind: 'signal', direction: 'CALL', text: 'CALL', color: '#22C55E', location: 'belowbar' },
        { name: 'loss1', barIndex: 70, candleTo: eurCandles[70].to, kind: 'signal', direction: 'CALL', text: 'CALL', color: '#22C55E', location: 'belowbar' },
        { name: 'win2', barIndex: 90, candleTo: eurCandles[90].to, kind: 'signal', direction: 'PUT', text: 'PUT', color: '#EF4444', location: 'abovebar' },
        { name: 'pending_last', barIndex: 109, candleTo: eurCandles[109].to, kind: 'signal', direction: 'CALL', text: 'CALL', color: '#22C55E', location: 'belowbar' },
      ],
    },
    s2: {
      id: 's2',
      asset: 'GBPUSD-OTC',
      timeframe: 60,
      strategy: 'quadcode_script',
      monitoring: false,
      market_open: true,
      market_status: 'OPEN',
      candle_count: 111,
      closed_candle_count: 110,
      candles: eurCandles,
      shapes: [
        { name: 'ignored', barIndex: 50, candleTo: eurCandles[50].to, kind: 'signal', direction: 'CALL', text: 'CALL', color: '#22C55E', location: 'belowbar' },
      ],
    },
  };

  const stats = computeLast100CandlesWinLoss({ slots, slotStatuses: statuses });
  assert.equal(stats.assetsEvaluated, 1);
  assert.equal(stats.totalWins, 2);
  assert.equal(stats.totalLosses, 1);
  assert.equal(stats.totalTies, 0);
  assert.ok(stats.winRate !== null);
  assert.equal(Number(stats.winRate.toFixed(1)), 66.7);

  // Empty state returns winRate === null
  const emptyStats = computeLast100CandlesWinLoss({ slots: [], slotStatuses: {} });
  assert.equal(emptyStats.totalWins, 0);
  assert.equal(emptyStats.totalLosses, 0);
  assert.equal(emptyStats.winRate, null);
});

test('filterSessionSignals scopes history to current assets from Iniciar, keeps on Parar, and resets on next Iniciar', () => {
  const mkSig = (id: string, asset: string, iso: string): SignalItem => ({
    id,
    asset,
    timestamp: iso,
    timeframe: 60,
    direction: 'CALL',
    price: 1.1,
    source: 'Script JS',
    telegram_sent: false,
    order_executed: false,
    result: 'WIN',
  });

  const t0 = Date.parse('2026-12-25T10:00:00.000Z');
  const sigBeforeStart = mkSig('s-old', 'EURUSD-OTC', '2026-12-25T09:58:00.000Z');
  const sigDuringRunActive = mkSig('s-run-1', 'EURUSD-OTC', '2026-12-25T10:01:00.000Z');
  const sigDuringRunOtherAsset = mkSig('s-run-other', 'USDJPY-OTC', '2026-12-25T10:02:00.000Z');
  const sigAfterRestart = mkSig('s-run-2', 'GBPUSD-OTC', '2026-12-25T10:06:00.000Z');

  const allSignals = [sigAfterRestart, sigDuringRunOtherAsset, sigDuringRunActive, sigBeforeStart];
  const activeAssets = new Set(['EURUSD-OTC', 'GBPUSD-OTC']);

  // Before clicking Iniciar: empty history
  assert.deepEqual(
    filterSessionSignals({ signals: allSignals, activeAssets, sessionStartedAtMs: null }),
    [],
  );

  // After clicking Iniciar at t0 (excluding pre-existing s-old): only active assets since t0
  const run1 = filterSessionSignals({
    signals: [sigDuringRunOtherAsset, sigDuringRunActive, sigBeforeStart],
    activeAssets,
    sessionStartedAtMs: t0,
    excludedSignalIds: new Set(['s-old']),
  });
  assert.deepEqual(
    run1.map((s) => s.id),
    ['s-run-1'],
  );

  // Pausing (Parar) does NOT change sessionStartedAtMs -> history stays identical
  const paused = filterSessionSignals({
    signals: [sigDuringRunOtherAsset, sigDuringRunActive, sigBeforeStart],
    activeAssets,
    sessionStartedAtMs: t0,
    excludedSignalIds: new Set(['s-old']),
  });
  assert.deepEqual(
    paused.map((s) => s.id),
    ['s-run-1'],
  );

  // Clicking Iniciar again at t1 resets history to zero (snapshots prior IDs + advances sessionStartedAtMs)
  const t1 = Date.parse('2026-12-25T10:05:00.000Z');
  const rightAfterRestart = filterSessionSignals({
    signals: [sigDuringRunOtherAsset, sigDuringRunActive, sigBeforeStart],
    activeAssets,
    sessionStartedAtMs: t1,
    excludedSignalIds: new Set(['s-old', 's-run-1', 's-run-other']),
  });
  assert.deepEqual(rightAfterRestart, []);

  // New signal arriving after restart appears cleanly
  const afterNewSignal = filterSessionSignals({
    signals: allSignals,
    activeAssets,
    sessionStartedAtMs: t1,
    excludedSignalIds: new Set(['s-old', 's-run-1', 's-run-other']),
  });
  assert.deepEqual(
    afterNewSignal.map((s) => s.id),
    ['s-run-2'],
  );
});

test('getStandardStrategyDisplayName returns readable names for JS scripts and built-in strategies', () => {
  assert.equal(
    getStandardStrategyDisplayName({
      strategy: 'quadcode_script',
      scriptId: DEFAULT_SCRIPTS[0].id,
      scripts: DEFAULT_SCRIPTS,
    }),
    DEFAULT_SCRIPTS[0].shortName,
  );
  assert.equal(
    getStandardStrategyDisplayName({
      strategy: 'sma100_macd_rsi',
      scriptId: '',
      scripts: DEFAULT_SCRIPTS,
    }),
    'SMA 100 + MACD + RSI',
  );
  assert.equal(
    getStandardStrategyDisplayName({
      strategy: 'consecutive_candles',
      scriptId: '',
      scripts: DEFAULT_SCRIPTS,
      consecutiveCandles: 4,
    }),
    'Velas 4x',
  );
  assert.equal(
    getStandardStrategyDisplayName({
      strategy: 'consecutive_3',
      scriptId: '',
      scripts: DEFAULT_SCRIPTS,
    }),
    'Backend 3x',
  );
  assert.equal(
    getStandardStrategyDisplayName({
      strategy: 'custom_backend',
      scriptId: '',
      scripts: DEFAULT_SCRIPTS,
    }),
    'Score Pro V5',
  );
});

test('resolveMaxMonitorSlots never lowers capacity below 40 and scales up cleanly when server supports more', () => {
  assert.equal(resolveMaxMonitorSlots(undefined), 40);
  assert.equal(resolveMaxMonitorSlots(null), 40);
  assert.equal(resolveMaxMonitorSlots(10), 40);
  assert.equal(resolveMaxMonitorSlots(15), 40);
  assert.equal(resolveMaxMonitorSlots(20), 40);
  assert.equal(resolveMaxMonitorSlots(40), 40);
  assert.equal(resolveMaxMonitorSlots(45), 45);
  assert.equal(resolveMaxMonitorSlots(99), 60);
});

test('normalizeAssetSymbolInput accepts standard, OTC, slash, space, ampersand, and colon IQ Option symbols', () => {
  assert.equal(normalizeAssetSymbolInput(' eurusd-otc '), 'EURUSD-OTC');
  assert.equal(normalizeAssetSymbolInput('EUR/USD'), 'EUR/USD');
  assert.equal(normalizeAssetSymbolInput('S&P500'), 'S&P500');
  assert.equal(normalizeAssetSymbolInput('BRENT   OIL'), 'BRENT OIL');
  assert.equal(normalizeAssetSymbolInput('AAPL:US'), 'AAPL:US');
  assert.equal(normalizeAssetSymbolInput(''), null);
  assert.equal(normalizeAssetSymbolInput('A'), null);
  assert.equal(normalizeAssetSymbolInput('INVALID$SYMBOL!'), null);
});


