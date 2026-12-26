import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeServerClockOffsetMs,
  formatTelegramResultMessage,
  formatTelegramSignalMessage,
  IqReadOnlySession,
  isCandleFeedFresh,
  isIqActiveOpenAt,
  isValidTelegramToken,
  mergeLiveCandle,
  normalizeIqCandle,
  parseDigitalUnderlyings,
  parseInitializationActives,
  parseInstrumentsPayload,
  parseTopAssetsPayload,
  resolveIqActiveId,
  sendTelegramMessage,
} from './iqClient.ts';

test('normalizeIqCandle maps IQ Option min/max and optional volume cleanly', () => {
  const normalized = normalizeIqCandle({
    open: 1.060485,
    close: 1.060255,
    min: 1.060005,
    max: 1.060845,
    volume: 142,
    to: 1797965040,
  });

  assert.deepEqual(normalized, {
    open: 1.060485,
    close: 1.060255,
    high: 1.060845,
    low: 1.060005,
    volume: 142,
    to: 1797965040,
  });
});

test('resolveIqActiveId resolves standard symbols, OTC symbols, and dynamic overrides', () => {
  assert.equal(resolveIqActiveId('eurusd-otc'), 76);
  assert.equal(resolveIqActiveId('EURUSD'), 1);
  assert.equal(resolveIqActiveId('GBPUSD'), 5);
  assert.equal(resolveIqActiveId('CUSTOMPAIR', { CUSTOMPAIR: 999 }), 999);
  assert.equal(resolveIqActiveId('UNKNOWN_SYMBOL_XYZ'), null);
});

test('parseInitializationActives extracts market status, schedules, and resolves multi-market overrides', () => {
  const catalog = parseInitializationActives({
    binary: {
      actives: {
        '76': {
          id: 76,
          name: 'front.EURUSD-OTC',
          enabled: true,
          is_suspended: false,
          schedule: [[1_700_000_000, 1_700_050_000]],
        },
        '31': {
          id: 31,
          name: 'front.AAPL',
          enabled: true,
          is_suspended: true,
          schedule: [[1_700_000_000, 1_700_010_000]],
        },
      },
    },
    turbo: {
      actives: {
        '1': {
          id: 1,
          name: 'front.EURUSD',
          enabled: false,
          is_suspended: false,
        },
      },
    },
    digital: {
      actives: {
        '1': {
          id: 1,
          name: 'front.EURUSD',
          enabled: true,
          is_suspended: false,
          schedule: [[1_700_000_000, 1_700_020_000]],
        },
      },
    },
  });

  assert.equal(catalog.size, 3);
  const otc = catalog.get('EURUSD-OTC')!;
  assert.equal(otc.id, 76);
  assert.equal(isIqActiveOpenAt(otc, 1_700_010_000), true);
  assert.equal(isIqActiveOpenAt(otc, 1_700_060_000), false, 'Outside schedule window must be closed');

  const aapl = catalog.get('AAPL')!;
  assert.equal(aapl.isSuspended, true);
  assert.equal(isIqActiveOpenAt(aapl, 1_700_005_000), false, 'Suspended active must be closed');

  const eurusd = catalog.get('EURUSD')!;
  assert.equal(eurusd.enabled, true, 'Enabled in digital overrides disabled in turbo');
  assert.deepEqual(eurusd.markets.sort(), ['digital', 'turbo']);
  assert.equal(isIqActiveOpenAt(eurusd, 1_700_005_000), true);
  assert.equal(isIqActiveOpenAt(eurusd, 1_700_030_000), false);
});

test('parseInitializationActives preserves -OTC suffix from info.name even when info.ticker omits -OTC', () => {
  const otcInit = parseInitializationActives({
    turbo: {
      actives: {
        '1932': {
          id: 1932,
          name: 'front.APPLE-OTC',
          ticker: 'AAPL',
          description: 'Apple (OTC)',
          enabled: true,
          is_suspended: false,
          option: { profit: { commission: 12 } },
        },
      },
    },
  });
  const appleOtc = otcInit.get('APPLE-OTC');
  assert.ok(appleOtc, 'APPLE-OTC must be preserved from info.name instead of stripped to AAPL');
  assert.equal(appleOtc.category, 'otc');
  assert.equal(appleOtc.payout, 88);
  assert.equal(otcInit.has('AAPL'), false);
});

test('parseInitializationActives captures CFD stocks and payout commissions, plus digital/instruments/top-assets parsers', () => {
  const initCatalog = parseInitializationActives({
    cfd: {
      actives: {
        '252': {
          id: 252,
          name: 'front.NVDA',
          ticker: 'NVDA',
          description: 'NVIDIA Corp.',
          enabled: true,
          is_suspended: false,
          option: { profit: { commission: 12 } },
        },
      },
    },
    commodity: {
      actives: {
        '1945': {
          id: 1945,
          name: 'front.XAUUSD',
          enabled: true,
          is_suspended: false,
        },
      },
    },
  });

  const nvda = initCatalog.get('NVDA')!;
  assert.ok(nvda);
  assert.equal(nvda.category, 'stocks');
  assert.equal(nvda.payout, 88);
  assert.equal(initCatalog.get('XAUUSD')?.category, 'commodities');

  const digitalMap = parseDigitalUnderlyings({
    underlying: [
      { active_id: 1933, name: 'TESLA-OTC', is_suspended: false, schedule: [[1000, 2000]] },
    ],
  });
  assert.equal(digitalMap.get('TESLA-OTC')?.category, 'otc');
  assert.deepEqual(digitalMap.get('TESLA-OTC')?.markets, ['digital']);

  const cfdInst = parseInstrumentsPayload(
    {
      instruments: [
        { active_id: 167, id: 'TSLA', ticker: 'TSLA', name: 'Tesla Inc.', is_suspended: false },
      ],
    },
    'cfd',
  );
  assert.equal(cfdInst.get('TSLA')?.category, 'stocks');

  const topMetrics = parseTopAssetsPayload({
    data: [
      {
        active_id: 252,
        name: 'front.NVDA',
        volatility: { value: 1.4 },
        cur_profit: { value: 89 },
        popularity: { value: 96 },
      },
    ],
  });
  assert.equal(topMetrics.length, 1);
  assert.equal(topMetrics[0].symbol, 'NVDA');
  assert.equal(topMetrics[0].payout, 89);
  assert.equal(topMetrics[0].popularity, 96);
  assert.ok((topMetrics[0].volatility ?? 0) >= 85);
});

test('isCandleFeedFresh distinguishes live candles from stale historical candles of closed assets', () => {
  const nowSec = 1_700_010_000;
  // Fresh M1 candle closing 20s from now
  assert.equal(isCandleFeedFresh(nowSec + 20, 60, nowSec, true), true);
  // Slightly behind M1 candle (90s ago) still within 120s floor
  assert.equal(isCandleFeedFresh(nowSec - 90, 60, nowSec, false), true);
  // Stale M1 candle from 2 hours ago (closed market) -> must return false
  assert.equal(isCandleFeedFresh(nowSec - 7200, 60, nowSec, false), false);
  // Stale M5 candle from 25 minutes ago (> 2 * 300s = 600s) -> must return false
  assert.equal(isCandleFeedFresh(nowSec - 1500, 300, nowSec, false), false);
  // Missing timestamp -> false
  assert.equal(isCandleFeedFresh(undefined, 60, nowSec, false), false);
});

test('isValidTelegramToken validates standard BotFather token structure', () => {
  assert.equal(isValidTelegramToken('123456789:AAH_valid_token_string_123456'), true);
  assert.equal(isValidTelegramToken('not-a-token'), false);
  assert.equal(isValidTelegramToken(''), false);
});

test('sendTelegramMessage rejects malformed token and empty chat ID before hitting network', async () => {
  const badToken = await sendTelegramMessage('invalid', '123456', 'hello');
  assert.equal(badToken.ok, false);
  if (!badToken.ok) assert.match(badToken.error, /inválido/i);

  const emptyChat = await sendTelegramMessage('123456789:AAH_valid_token_string_123456', '   ', 'hello');
  assert.equal(emptyChat.ok, false);
  if (!emptyChat.ok) assert.match(emptyChat.error, /Chat ID/i);

  const session = new IqReadOnlySession();
  session.updateTelegramConfig(' 123456789:AAH_valid_token_string_123456 ', ' 987654321 ');
  assert.ok(session.lastActivityAt > 0);
});

test('formatTelegramSignalMessage formats signal-only and Auto-Trade alerts cleanly', () => {
  const signalOnlyMsg = formatTelegramSignalMessage({
    id: 'sig-1',
    timestamp: '2026-12-22T14:30:00.000Z',
    asset: 'EURUSD-OTC',
    timeframe: 60,
    direction: 'CALL',
    price: 1.06025,
    telegram_sent: true,
    source: 'CONFLUENCIA V3',
    trigger_seconds_left: 10,
    account_mode: 'PRACTICE',
    order_executed: false,
  });

  assert.match(signalOnlyMsg, /SINAL CALL — EURUSD-OTC/);
  assert.match(signalOnlyMsg, /M1 \(60s\)/);
  assert.match(signalOnlyMsg, /1\.06025/);
  assert.match(signalOnlyMsg, /fechamento da vela/i);
  assert.match(signalOnlyMsg, /CONFLUENCIA V3/);
  assert.match(signalOnlyMsg, /Somente Sinal \(CONTA PRACTICE\)/);

  const autoTradeMsg = formatTelegramSignalMessage({
    id: 'sig-2',
    timestamp: '2026-12-22T14:31:00.000Z',
    asset: 'GBPUSD-OTC',
    timeframe: 60,
    direction: 'PUT',
    price: 1.2671,
    telegram_sent: true,
    source: 'SMA 100 + MACD + RSI',
    account_mode: 'REAL',
    order_executed: true,
    order_id: 'ORD-9988',
    market_type: 'digital',
    expiration: 5,
  });

  assert.match(autoTradeMsg, /ORDEM ORD-9988/);
  assert.match(autoTradeMsg, /Digital, 5m/);
  assert.match(autoTradeMsg, /CONTA REAL/);
});

test('formatTelegramResultMessage formats WIN and LOSS outcomes with session scoreboard', () => {
  const winMsg = formatTelegramResultMessage(
    {
      id: 'sig-win',
      timestamp: '2026-12-22T14:35:00.000Z',
      asset: 'EURUSD-OTC',
      timeframe: 60,
      direction: 'CALL',
      price: 1.0842,
      exit_price: 1.0848,
      telegram_sent: true,
      order_executed: true,
      order_id: 'ORD-101',
      result: 'WIN',
      pnl: 1.7,
    },
    { wins: 3, losses: 1, ties: 0, sessionPnl: 3.1 },
  );

  assert.match(winMsg, /✅ WIN — EURUSD-OTC \(CALL\)/);
  assert.match(winMsg, /ORD-101/);
  assert.match(winMsg, /3W \/ 1L/);
});

test('computeServerClockOffsetMs normalizes seconds/ms timestamps and rejects corrupted skew', () => {
  const localNowMs = 1_700_010_000_000;
  // Server ahead by 3.5 seconds (in seconds format)
  assert.equal(computeServerClockOffsetMs(1_700_010_003.5, localNowMs), 3500);
  // Server behind by 1200ms (in milliseconds format)
  assert.equal(computeServerClockOffsetMs(localNowMs - 1200, localNowMs), -1200);
  // Corrupted skew (> 1 hour) rejected
  assert.equal(computeServerClockOffsetMs(localNowMs + 5_000_000, localNowMs), null);
  // Invalid inputs rejected
  assert.equal(computeServerClockOffsetMs(null, localNowMs), null);
  assert.equal(computeServerClockOffsetMs('bad', localNowMs), null);
  assert.equal(computeServerClockOffsetMs(0, localNowMs), null);
});

test('mergeLiveCandle preserves monotonic chronological order on same-bar updates, next-bar appends, and out-of-order ticks', () => {
  const c1 = { open: 1.1, close: 1.11, high: 1.12, low: 1.09, volume: 10, to: 1_700_000_060 };
  const c2 = { open: 1.11, close: 1.12, high: 1.13, low: 1.1, volume: 20, to: 1_700_000_120 };
  const c3 = { open: 1.12, close: 1.13, high: 1.14, low: 1.11, volume: 30, to: 1_700_000_180 };

  let history = mergeLiveCandle([], c1, 3);
  assert.deepEqual(history, [c1]);

  // Append newer bar
  history = mergeLiveCandle(history, c2, 3);
  assert.equal(history.length, 2);
  assert.equal(history[1].to, c2.to);

  // Update current bar in-place
  const c2Updated = { ...c2, close: 1.125, high: 1.135 };
  history = mergeLiveCandle(history, c2Updated, 3);
  assert.equal(history.length, 2);
  assert.equal(history[1].close, 1.125);

  // Append third bar and check maxHistory cap
  history = mergeLiveCandle(history, c3, 3);
  assert.equal(history.length, 3);

  // Out-of-order update for c1 updates c1 in-place without reordering or duplicating
  const c1Revised = { ...c1, volume: 99 };
  history = mergeLiveCandle(history, c1Revised, 3);
  assert.equal(history.length, 3);
  assert.equal(history[0].volume, 99);
  assert.ok(history[0].to < history[1].to && history[1].to < history[2].to);

  // Unknown stale bar older than window is safely ignored (never appended backwards)
  const ancient = { ...c1, to: 1_699_999_000 };
  const afterAncient = mergeLiveCandle(history, ancient, 3);
  assert.deepEqual(afterAncient, history);
});

test('isCandleFeedFresh respects catalogConfirmedOpen tolerance during brief quiet periods', () => {
  const nowSec = 1_700_010_000;
  // M1 candle closed 240s ago: without catalog confirmation (> 150s) -> false; with catalogConfirmedOpen (<= 300s) -> true
  assert.equal(isCandleFeedFresh(nowSec - 240, 60, nowSec, false, false), false);
  assert.equal(isCandleFeedFresh(nowSec - 240, 60, nowSec, false, true), true);
  // Still marks genuinely dead/stale feed (> 300s) as false even if catalogConfirmedOpen is true
  assert.equal(isCandleFeedFresh(nowSec - 400, 60, nowSec, false, true), false);
});
