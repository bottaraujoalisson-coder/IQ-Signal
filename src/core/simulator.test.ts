import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_MONITOR_SLOTS } from '../types.ts';
import { CONFLUENCIA_TOTAL_V3_CODE, EMA_RSI_CROSS_SCRIPT_CODE } from './defaultScripts.ts';
import { isSimulatedMarketOpen, SimulationEngine } from './simulator.ts';

function createSeededRng(seed = 42): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

// 1700001000s is an exact UTC boundary for M1 (60s), M5 (300s), and M15 (900s)
const ALIGNED_BASE_MS = 1_700_001_000 * 1000;

test('SimulationEngine M1 (60s) enforces full 60s candle duration, candle-close-only trigger (no pre-close), 1m expiration, and WIN/LOSS resolution without orders when auto_trade=false', () => {
  const sim = new SimulationEngine(createSeededRng(101));

  const connRes = sim.connect({
    email: 'demo@practice.local',
    password: 'secret',
    telegram_token: '123456:ABC',
    telegram_chat_id: '987654',
  });
  assert.equal(connRes.connected, true);
  assert.equal(connRes.mode, 'PRACTICE');
  assert.equal(connRes.balance, 10000);

  const startRes = sim.startMonitor(
    {
      asset: 'EURUSD-OTC',
      timeframe: 60,
      strategy: 'consecutive_candles',
      params: { consecutive_candles: 2 },
      auto_trade: false,
    },
    ALIGNED_BASE_MS,
  );
  assert.equal(startRes.monitoring, true);

  // Confirm first M1 candle stays open for the entire 60 seconds (never closes every 10s)
  const t1 = sim.pollStatus(ALIGNED_BASE_MS + 10_000);
  const firstCandleTo = t1.status.last_candle?.to;
  assert.equal(firstCandleTo, 1_700_001_060);
  assert.equal(t1.status.seconds_to_close, 50);

  const t2 = sim.pollStatus(ALIGNED_BASE_MS + 40_000);
  assert.equal(t2.status.last_candle?.to, firstCandleTo, 'M1 candle must NOT close after 40s');
  assert.equal(t2.status.seconds_to_close, 20);

  // At 55s (5s left), NO pre-close signal may fire anymore (candle is still forming)
  const tPreClose = sim.pollStatus(ALIGNED_BASE_MS + 55_000);
  assert.equal(tPreClose.newSignals.length, 0, 'Pre-close trigger must be disabled completely');

  let generatedSignals = 0;
  let resolvedCount = 0;
  for (let sec = 56; sec <= 420; sec++) {
    const { status, newSignals, resolvedSignals } = sim.pollStatus(ALIGNED_BASE_MS + sec * 1000);
    assert.equal(status.connected, true);
    assert.equal(status.account_mode, 'PRACTICE');
    assert.equal(status.balance, 10000, 'Signals-only mode must never change balance');
    for (const sig of newSignals) {
      generatedSignals += 1;
      assert.equal(sig.order_executed, false);
      assert.equal(sig.order_id, null);
      assert.equal(sig.expiration, 1, 'M1 signal expiration must match 1 min');
      assert.equal(sig.trigger_seconds_left, 0, 'Signals must fire strictly on candle close');
    }
    for (const res of resolvedSignals) {
      resolvedCount += 1;
      assert.ok(res.result === 'WIN' || res.result === 'LOSS' || res.result === 'TIE');
      assert.equal(res.result_telegram_sent, true);
    }
  }

  assert.ok(generatedSignals >= 1, 'Expected at least 1 closed-candle M1 signal in 7 minutes');
  assert.ok(resolvedCount >= 1, 'Expected at least 1 M1 signal to resolve after full 60s candle');
  const bal = sim.getAccountBalance();
  assert.equal(bal.wins + bal.losses + (bal.ties ?? 0), resolvedCount);

  sim.stopMonitor();
  const afterStop = sim.pollStatus(ALIGNED_BASE_MS + 500_000);
  assert.equal(afterStop.status.monitoring, false);
  assert.equal(afterStop.newSignal, null);
});

test('SimulationEngine M5 (300s) and M15 (900s) keep standardized candle durations and sync action expiration 1:1 (5m / 15m)', () => {
  const sim = new SimulationEngine(createSeededRng(303));
  sim.connect({
    email: 'demo@practice.local',
    password: 'secret',
    telegram_token: '123456:ABC',
    telegram_chat_id: '987654',
  });

  sim.startMonitor(
    {
      monitors: [
        {
          id: 'slot-m5',
          asset: 'EURUSD-OTC',
          timeframe: 300,
          strategy: 'consecutive_candles',
          params: { consecutive_candles: 2 },
        },
        {
          id: 'slot-m15',
          asset: 'GBPUSD-OTC',
          timeframe: 900,
          strategy: 'consecutive_candles',
          params: { consecutive_candles: 2 },
        },
      ],
      auto_trade: true,
      market_type: 'binary',
      amount: 2.0,
      expiration: 1, // Even if caller sends 1, engine MUST enforce per-slot 5m for M5 and 15m for M15
      stop_win: 50,
      stop_loss: 50,
    },
    ALIGNED_BASE_MS,
  );

  // At +60s, NEITHER M5 nor M15 candle may close!
  const at60 = sim.pollStatus(ALIGNED_BASE_MS + 60_000);
  const m5At60 = at60.status.monitors?.find((m) => m.id === 'slot-m5');
  const m15At60 = at60.status.monitors?.find((m) => m.id === 'slot-m15');
  assert.equal(m5At60?.last_candle?.to, 1_700_001_300);
  assert.equal(m5At60?.seconds_to_close, 240);
  assert.equal(m15At60?.last_candle?.to, 1_700_001_900);
  assert.equal(m15At60?.seconds_to_close, 840);
  assert.ok(m5At60?.conditions_summary, 'M5 monitor must expose closed-candle conditions_summary');

  // Verify spacing between consecutive historical candles is exact 300s (M5) and 900s (M15)
  assert.ok((m5At60?.candles?.length ?? 0) >= 2);
  const m5Last = m5At60!.candles![m5At60!.candles!.length - 1];
  const m5Prev = m5At60!.candles![m5At60!.candles!.length - 2];
  assert.equal(m5Last.to - m5Prev.to, 300, 'M5 candles must be exactly 300 seconds apart');

  const m15Last = m15At60!.candles![m15At60!.candles!.length - 1];
  const m15Prev = m15At60!.candles![m15At60!.candles!.length - 2];
  assert.equal(m15Last.to - m15Prev.to, 900, 'M15 candles must be exactly 900 seconds apart');

  // Advance across 240 simulated minutes with realistic intra-candle ticks + pre-close polls
  let sawM5Signal = false;
  let sawM15Signal = false;
  for (let min = 0; min < 240; min++) {
    for (const offsetSec of [10, 25, 40, 52, 60]) {
      const tick = sim.pollStatus(ALIGNED_BASE_MS + (min * 60 + offsetSec) * 1000);
      for (const sig of tick.newSignals) {
        if (sig.timeframe === 300) {
          assert.equal(sig.expiration, 5, 'M5 action expiration MUST be 5 minutes');
          sawM5Signal = true;
        }
        if (sig.timeframe === 900) {
          assert.equal(sig.expiration, 15, 'M15 action expiration MUST be 15 minutes');
          sawM15Signal = true;
        }
      }
    }
    if (sawM5Signal && sawM15Signal) break;
  }

  assert.equal(sawM5Signal, true, 'Expected at least one M5 signal with synced 5m expiration');
  assert.equal(sawM15Signal, true, 'Expected at least one M15 signal with synced 15m expiration');
});

test('SimulationEngine Auto-Trade executes orders, updates balance/P&L, and auto-pauses on Stop Win or Stop Loss', () => {
  const sim = new SimulationEngine(createSeededRng(2027));
  sim.connect({
    email: 'demo@practice.local',
    password: 'secret',
    telegram_token: '123456:ABC',
    telegram_chat_id: '987654',
  });

  // Switch to REAL and back to PRACTICE to verify account mode transition
  const realRes = sim.setAccountMode('REAL');
  assert.equal(realRes.mode, 'REAL');
  assert.equal(realRes.balance, 1500);
  const backPractice = sim.setAccountMode('PRACTICE');
  assert.equal(backPractice.mode, 'PRACTICE');
  assert.equal(backPractice.balance, 10000);

  // Tight Stop Win ($3) & Stop Loss ($3) with $4 entry guarantees auto-pause on first WIN or LOSS
  sim.startMonitor(
    {
      asset: 'EURUSD-OTC',
      timeframe: 60,
      strategy: 'consecutive_candles',
      params: { consecutive_candles: 2 },
      auto_trade: true,
      market_type: 'digital',
      amount: 4.0,
      expiration: 1,
      stop_win: 3.0,
      stop_loss: 3.0,
    },
    ALIGNED_BASE_MS,
  );

  let sawOrder = false;
  let stopTriggeredMessage: string | null = null;
  for (let sec = 1; sec <= 600; sec++) {
    const tick = sim.pollStatus(ALIGNED_BASE_MS + sec * 1000);
    for (const sig of tick.newSignals) {
      assert.equal(sig.order_executed, true);
      assert.match(sig.order_id ?? '', /^SIM-DIG-\d+$/);
      assert.equal(sig.expiration, 1);
      sawOrder = true;
    }
    if (tick.stopAlert) {
      stopTriggeredMessage = tick.stopAlert;
      assert.equal(tick.status.monitoring, false, 'Monitoring must auto-pause on Stop Win/Loss');
      break;
    }
  }

  assert.equal(sawOrder, true, 'Expected Auto-Trade to create a simulated order ID');
  assert.ok(stopTriggeredMessage, 'Expected Stop Win or Stop Loss to auto-pause the simulator');
  const bal = sim.getAccountBalance();
  assert.notEqual(bal.balance, 10000, 'Balance should reflect executed Auto-Trade P&L');
  assert.notEqual(bal.session_pnl, 0, 'Session P&L should be non-zero after resolved order');
});

test('SimulationEngine supports up to 10 simultaneous monitors including QuadCode scripts and SMA 100 + MACD + RSI', () => {
  const sim = new SimulationEngine(createSeededRng(2026));
  sim.connect({
    email: 'demo@practice.local',
    password: 'secret',
    telegram_token: '123456:ABC',
    telegram_chat_id: '987654',
  });

  const assets = [
    'EURUSD-OTC',
    'GBPUSD-OTC',
    'USDJPY-OTC',
    'EURGBP-OTC',
    'EURJPY-OTC',
    'GBPJPY-OTC',
    'AUDCAD-OTC',
    'NZDUSD-OTC',
    'USDCHF-OTC',
    'AUDUSD-OTC',
    'USDCAD-OTC',
    'AUDJPY-OTC',
    'EURAUD-OTC',
    'GBPCAD-OTC',
    'APPLE-OTC',
    'TESLA-OTC',
    'AMAZON-OTC',
    'GOOGLE-OTC',
    'META-OTC',
    'NVIDIA-OTC',
    'MSFT-OTC',
    'NFLX-OTC',
    'XAUUSD-OTC',
    'EURCAD-OTC',
    'EURNZD-OTC',
    'GBPAUD-OTC',
    'GBPCHF-OTC',
    'CHFJPY-OTC',
    'CADCHF-OTC',
    'CADJPY-OTC',
    'AUDCHF-OTC',
    'EURCHF-OTC',
    'NZDJPY-OTC',
    'BTCUSD-OTC',
    'ETHUSD-OTC',
    'SOLUSD-OTC',
    'XRPUSD-OTC',
    'LTCUSD-OTC',
    'DOGEUSD-OTC',
    'XAGUSD-OTC',
    'EXTRA-SHOULD-BE-CAPPED-OTC',
  ];

  const startRes = sim.startMonitor(
    {
      monitors: assets.map((asset, i) => ({
        id: `slot-${i + 1}`,
        asset,
        timeframe: i % 2 === 0 ? 60 : 300,
        strategy:
          i === 0
            ? 'quadcode_script'
            : i === 1
              ? 'sma100_macd_rsi'
              : i === 2
                ? 'quadcode_script'
                : 'consecutive_candles',
        params: { consecutive_candles: 2 },
        script_name: i === 0 ? 'CONFLUENCIA V3' : 'EMA+RSI',
        script_code:
          i === 0 ? CONFLUENCIA_TOTAL_V3_CODE : i === 2 ? EMA_RSI_CROSS_SCRIPT_CODE : undefined,
      })),
    },
    ALIGNED_BASE_MS,
  );

  assert.equal(startRes.monitoring, true);
  assert.equal(startRes.active_count, MAX_MONITOR_SLOTS);

  const { status } = sim.pollStatus(ALIGNED_BASE_MS + 1000);
  assert.equal(status.monitors?.length, MAX_MONITOR_SLOTS);
  const firstMonitor = status.monitors![0];
  assert.equal(firstMonitor.asset, 'EURUSD-OTC');
  assert.equal(firstMonitor.error, null);
  assert.ok((firstMonitor.plots?.length ?? 0) >= 5, 'Confluencia V3 should expose EMA & S/R overlay plots');
  assert.ok(Array.isArray(firstMonitor.shapes), 'QuadCode monitor must expose shapes array for chart overlay');
  for (const sh of firstMonitor.shapes ?? []) {
    assert.ok(sh.barIndex >= 0 && sh.barIndex < 36, 'Shape barIndex must be re-indexed into 0..35 window');
    assert.equal(typeof sh.candleTo, 'number', 'Shape must include candleTo timestamp for exact alignment');
  }
  assert.ok(firstMonitor.candle_count >= 235, 'QuadCode monitor should warm up >= 235 candles');

  const emaRsiMonitor = status.monitors![2];
  assert.equal(emaRsiMonitor.strategy, 'quadcode_script');
  assert.ok(Array.isArray(emaRsiMonitor.shapes), 'EMA+RSI QuadCode monitor must expose shapes array');

  const smaMonitor = status.monitors![1];
  assert.equal(smaMonitor.strategy, 'sma100_macd_rsi');
  assert.equal(smaMonitor.plots?.[0]?.name, 'SMA 100');
});

test('SimulationEngine supports 2FA challenge flow when email includes 2fa', () => {
  const sim = new SimulationEngine(createSeededRng(7));

  const step1 = sim.connect({
    email: 'trader+2fa@practice.local',
    password: 'secret',
    telegram_token: '',
    telegram_chat_id: '',
  });
  assert.equal(step1.connected, false);
  assert.equal(step1.requires_2fa, true);

  const step2 = sim.connect({
    email: 'trader+2fa@practice.local',
    password: 'secret',
    telegram_token: '',
    telegram_chat_id: '',
    two_fa_code: '482910',
  });
  assert.equal(step2.connected, true);
  assert.equal(step2.requires_2fa, false);
});

test('SimulationEngine validates Telegram test payload', () => {
  const sim = new SimulationEngine(createSeededRng(1));
  assert.throws(() => {
    sim.testTelegram({ telegram_token: '', telegram_chat_id: '' });
  });

  const ok = sim.testTelegram({ telegram_token: 'bot:token', telegram_chat_id: '-10012345' });
  assert.equal(ok.sent, true);
});

test('isSimulatedMarketOpen distinguishes 24/7 OTC & Crypto from Forex weekends and Stock trading hours', () => {
  const tuesdayMarketOpenMs = Date.UTC(2026, 11, 22, 15, 0, 0); // Tue 15:00 UTC
  const tuesdayAfterHoursMs = Date.UTC(2026, 11, 22, 22, 30, 0); // Tue 22:30 UTC
  const saturdayNoonMs = Date.UTC(2026, 11, 26, 12, 0, 0); // Sat 12:00 UTC

  // OTC & Crypto are 24/7
  assert.equal(isSimulatedMarketOpen('EURUSD-OTC', saturdayNoonMs), true);
  assert.equal(isSimulatedMarketOpen('BTCUSD', saturdayNoonMs), true);

  // Regular Forex open Tue, closed Saturday
  assert.equal(isSimulatedMarketOpen('EURUSD', tuesdayMarketOpenMs), true);
  assert.equal(isSimulatedMarketOpen('EURUSD', tuesdayAfterHoursMs), true);
  assert.equal(isSimulatedMarketOpen('EURUSD', saturdayNoonMs), false);

  // Regular Stocks open Tue 13:30-20:00 UTC, closed after-hours & Saturday
  assert.equal(isSimulatedMarketOpen('AAPL', tuesdayMarketOpenMs), true);
  assert.equal(isSimulatedMarketOpen('AAPL', tuesdayAfterHoursMs), false);
  assert.equal(isSimulatedMarketOpen('PETR4', saturdayNoonMs), false);
});

test('SimulationEngine freezes closed markets with zero candle updates and zero signals, and rejects empty monitor lists', () => {
  const sim = new SimulationEngine(createSeededRng(77));
  sim.connect({ email: '', password: '', telegram_token: '', telegram_chat_id: '' });

  // No hardcoded default asset fallback
  assert.throws(() => {
    sim.startMonitor({ monitors: [] }, ALIGNED_BASE_MS);
  });

  // Saturday noon UTC: AAPL and EURUSD are CLOSED, EURUSD-OTC is OPEN
  const saturdayMs = Date.UTC(2026, 11, 26, 12, 0, 0);
  sim.startMonitor(
    {
      monitors: [
        {
          id: 'closed-stock',
          asset: 'AAPL',
          timeframe: 60,
          strategy: 'consecutive_candles',
          params: { consecutive_candles: 2 },
        },
        {
          id: 'open-otc',
          asset: 'EURUSD-OTC',
          timeframe: 60,
          strategy: 'consecutive_candles',
          params: { consecutive_candles: 2 },
        },
      ],
      auto_trade: true,
      amount: 2.0,
    },
    saturdayMs,
  );

  const firstPoll = sim.pollStatus(saturdayMs + 1000);
  const closedInitial = firstPoll.status.monitors?.find((m) => m.id === 'closed-stock');
  const openInitial = firstPoll.status.monitors?.find((m) => m.id === 'open-otc');
  assert.equal(closedInitial?.market_open, false);
  assert.equal(closedInitial?.market_status, 'CLOSED');
  assert.equal(closedInitial?.seconds_to_close, undefined);
  assert.ok(closedInitial?.error && /fechado/i.test(closedInitial.error));
  assert.equal(openInitial?.market_open, true);
  assert.equal(openInitial?.market_status, 'OPEN');

  const frozenLastCandle = JSON.stringify(closedInitial?.last_candle);
  const frozenCandleCount = closedInitial?.candle_count;

  // Poll across 3 full minutes — closed AAPL must NEVER update candles or fire signals
  for (let sec = 2; sec <= 180; sec++) {
    const tick = sim.pollStatus(saturdayMs + sec * 1000);
    const closedNow = tick.status.monitors?.find((m) => m.id === 'closed-stock');
    assert.equal(closedNow?.market_open, false);
    assert.equal(closedNow?.seconds_to_close, undefined);
    assert.equal(JSON.stringify(closedNow?.last_candle), frozenLastCandle, 'Closed market candle must remain frozen');
    assert.equal(closedNow?.candle_count, frozenCandleCount);
    for (const sig of tick.newSignals) {
      assert.notEqual(sig.asset, 'AAPL', 'Closed market must never emit signals or orders');
    }
  }
});

test('SimulationEngine delivers PUT/CALL signals immediately on rollover for confirmed-close (offset=-1) QuadCode scripts and resolves WIN/LOSS', () => {
  const sim = new SimulationEngine(createSeededRng(515));
  sim.connect({
    email: 'demo@practice.local',
    password: 'secret',
    telegram_token: '123456:ABC',
    telegram_chat_id: '987654',
  });

  // Confirmed-close script modeled directly on Confluencia V3 (offset = -1 on closed bar [1])
  const confirmedCloseScript = `
instrument { name = "Confirmed Rollover", short_name = "ROLLOVER", overlay = true }
local call_s = make_series()
local put_s = make_series()
call_s:set(close > open)
put_s:set(close < open)
plot_shape(call_s[1] == true, "CALL CONF", shape_style.triangleup, shape_size.huge, "#00FF88", shape_location.belowbar, -1, "CALL", "#FFFFFF")
plot_shape(put_s[1] == true, "PUT CONF", shape_style.triangledown, shape_size.huge, "#FF3355", shape_location.abovebar, -1, "PUT", "#FFFFFF")
`;

  sim.startMonitor(
    {
      monitors: [
        {
          id: 'slot-confirmed',
          asset: 'EURUSD-OTC',
          timeframe: 60,
          strategy: 'quadcode_script',
          params: {},
          script_name: 'ROLLOVER',
          script_code: confirmedCloseScript,
        },
      ],
      auto_trade: false,
    },
    ALIGNED_BASE_MS,
  );

  // At sec=1, the candle that closed BEFORE Start Monitoring must NOT emit a stale historical signal
  const firstTick = sim.pollStatus(ALIGNED_BASE_MS + 1000);
  assert.equal(firstTick.newSignals.length, 0, 'Must not re-emit stale historical candle from before monitoring started');

  // At sec=60 (exact candle rollover), confirmed-close signal MUST fire immediately with trigger_seconds_left === 0
  const rolloverTick = sim.pollStatus(ALIGNED_BASE_MS + 60_000);
  assert.equal(rolloverTick.newSignals.length, 1, 'Confirmed-close script must fire immediately on candle close rollover');
  const firstSig = rolloverTick.newSignals[0];
  assert.ok(firstSig.direction === 'CALL' || firstSig.direction === 'PUT');
  assert.equal(firstSig.result, 'PENDING');
  assert.equal(firstSig.trigger_seconds_left, 0);

  // Advance across the next two candle rollovers — first signal must resolve WIN/LOSS/TIE and next bar signal must emit
  let resolvedCount = 0;
  let totalEmitted = rolloverTick.newSignals.length;
  for (let sec = 61; sec <= 185; sec++) {
    const tick = sim.pollStatus(ALIGNED_BASE_MS + sec * 1000);
    totalEmitted += tick.newSignals.length;
    resolvedCount += tick.resolvedSignals.length;
  }

  assert.ok(totalEmitted >= 2, `Expected >= 2 confirmed-close signals across 2 candles, got ${totalEmitted}`);
  assert.ok(resolvedCount >= 1, `Expected >= 1 resolved WIN/LOSS result, got ${resolvedCount}`);
});
