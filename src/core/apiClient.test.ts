import test from 'node:test';
import assert from 'node:assert/strict';
import { backendApi } from './apiClient.ts';

test('backendApi GET polling requests omit Content-Type header to avoid CORS OPTIONS preflight', async () => {
  const originalFetch = globalThis.fetch;
  const captured: Array<{ url: string; method: string; headers: Record<string, string> }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    if (init?.headers && typeof init.headers === 'object') {
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
        headers[k.toLowerCase()] = String(v);
      }
    }
    captured.push({
      url: String(input),
      method: (init?.method ?? 'GET').toUpperCase(),
      headers,
    });
    const urlStr = String(input);
    const body = urlStr.includes('/api/signals')
      ? { signals: [] }
      : urlStr.includes('/api/assets')
        ? { assets: ['EURUSD-OTC'] }
        : { connected: true, monitoring: true, asset: 'EURUSD-OTC', candles: [] };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    await backendApi.getStatus('https://tunnel.example.com');
    await backendApi.getSignals('https://tunnel.example.com');
    await backendApi.getAssets('https://tunnel.example.com');

    assert.equal(captured.length, 3);
    for (const req of captured) {
      assert.equal(req.method, 'GET');
      assert.equal(
        'content-type' in req.headers,
        false,
        `GET ${req.url} must NOT send Content-Type header (triggers CORS OPTIONS preflight)`,
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('backendApi.executeTrade sends POST /api/trade/execute with Content-Type application/json and order payload', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedMethod = '';
  let capturedContentType = '';
  let capturedBody: Record<string, unknown> = {};

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedMethod = (init?.method ?? 'GET').toUpperCase();
    const hdrs = (init?.headers ?? {}) as Record<string, string>;
    capturedContentType = hdrs['Content-Type'] ?? hdrs['content-type'] ?? '';
    capturedBody = init?.body ? JSON.parse(String(init.body)) : {};
    return new Response(
      JSON.stringify({
        ok: true,
        order_executed: true,
        order_id: 'DIG-12345',
        market_type: 'digital',
        account_mode: 'PRACTICE',
        telegram_sent: true,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const res = await backendApi.executeTrade('https://tunnel.example.com', {
      asset: 'EURUSD-OTC',
      direction: 'CALL',
      timeframe: 300,
      expiration: 5,
      price: 1.08425,
      entry_candle_to: 1_700_001_300,
      source: 'CONFLUENCIA V3',
      auto_trade: true,
      market_type: 'digital',
      amount: 10,
      stop_win: 50,
      stop_loss: 25,
      conditions_summary: ['EMA 21 > EMA 50', 'RSI OK'],
    });

    assert.equal(capturedUrl, 'https://tunnel.example.com/api/trade/execute');
    assert.equal(capturedMethod, 'POST');
    assert.equal(capturedContentType, 'application/json');
    assert.equal(capturedBody.asset, 'EURUSD-OTC');
    assert.equal(capturedBody.direction, 'CALL');
    assert.equal(capturedBody.auto_trade, true);
    assert.equal(res.order_executed, true);
    assert.equal(res.order_id, 'DIG-12345');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
