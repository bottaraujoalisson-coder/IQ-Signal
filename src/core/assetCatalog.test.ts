import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASSET_METADATA_BY_SYMBOL,
  buildSimulatedAssetCatalog,
  classifyAssetCategory,
  computeAssetCompositeScore,
  ensureOtcSymbol,
  filterOtcAssets,
  isOtcAsset,
  isOtcSymbol,
  normalizeBackendAssetsPayload,
  selectTop10VolatileBestRated,
} from './assetCatalog.ts';
import { backendApi, normalizeTelegramDetectPayload } from './apiClient.ts';
import { isSimulatedMarketOpen } from './simulator.ts';

test('ASSET_METADATA_BY_SYMBOL provides complete multi-category catalog including 55+ stocks', () => {
  assert.ok(ASSET_METADATA_BY_SYMBOL.size >= 120, `Expected >= 120 unique assets, got ${ASSET_METADATA_BY_SYMBOL.size}`);

  let stockCount = 0;
  let otcCount = 0;
  let forexCount = 0;
  let cryptoCount = 0;
  let commodityCount = 0;
  let indexCount = 0;

  for (const item of ASSET_METADATA_BY_SYMBOL.values()) {
    if (item.category === 'stocks') stockCount += 1;
    else if (item.category === 'otc') otcCount += 1;
    else if (item.category === 'forex') forexCount += 1;
    else if (item.category === 'crypto') cryptoCount += 1;
    else if (item.category === 'commodities') commodityCount += 1;
    else if (item.category === 'indices') indexCount += 1;
  }

  assert.ok(stockCount >= 55, `Expected >= 55 stocks, got ${stockCount}`);
  assert.ok(otcCount >= 50, `Expected >= 50 OTC assets, got ${otcCount}`);
  assert.ok(forexCount >= 25, `Expected >= 25 Forex pairs, got ${forexCount}`);
  assert.ok(cryptoCount >= 12, `Expected >= 12 Crypto assets, got ${cryptoCount}`);
  assert.ok(commodityCount >= 4, `Expected >= 4 Commodities, got ${commodityCount}`);
  assert.ok(indexCount >= 6, `Expected >= 6 Indices, got ${indexCount}`);
});

test('classifyAssetCategory classifies stocks, OTC, forex, crypto, commodities, and indices', () => {
  assert.equal(classifyAssetCategory('NVDA', ['cfd']), 'stocks');
  assert.equal(classifyAssetCategory('PETR4', ['cfd']), 'stocks');
  assert.equal(classifyAssetCategory('CUSTOMSTK', ['cfd']), 'stocks');
  assert.equal(classifyAssetCategory('EURUSD-OTC', ['binary']), 'otc');
  assert.equal(classifyAssetCategory('GBPUSD', ['forex']), 'forex');
  assert.equal(classifyAssetCategory('SOLUSD', ['crypto']), 'crypto');
  assert.equal(classifyAssetCategory('XAUUSD', ['commodity']), 'commodities');
  assert.equal(classifyAssetCategory('US100', ['index']), 'indices');
});

test('isOtcSymbol, isOtcAsset, and ensureOtcSymbol strictly enforce OTC assets', () => {
  assert.equal(isOtcSymbol('EURUSD-OTC'), true);
  assert.equal(isOtcSymbol('eurusd_otc'), true);
  assert.equal(isOtcSymbol('EURUSD'), false);
  assert.equal(isOtcSymbol('BTCUSD'), false);
  assert.equal(isOtcAsset('NVIDIA-OTC'), true);
  assert.equal(isOtcAsset('NVDA'), false);

  assert.equal(ensureOtcSymbol('eurusd'), 'EURUSD-OTC');
  assert.equal(ensureOtcSymbol('EURUSD-OTC'), 'EURUSD-OTC');
  assert.equal(ensureOtcSymbol('  eur/usd  '), 'EUR/USD-OTC');
  assert.equal(ensureOtcSymbol(''), null);
  assert.equal(ensureOtcSymbol('A'), null);
});

test('buildSimulatedAssetCatalog and selectTop10VolatileBestRated return strictly OTC top 40 ordered by volatility and rating', () => {
  const highVolOpen = computeAssetCompositeScore({ volatility: 96, payout: 90, popularity: 95 });
  const lowVolOpen = computeAssetCompositeScore({ volatility: 40, payout: 78, popularity: 60 });
  assert.ok(highVolOpen.score > lowVolOpen.score);

  // Even during Tuesday NYSE hours, ONLY OTC assets appear and top 40 are ranked descending by volatility + rating
  const tuesdayNyseOpenMs = Date.UTC(2026, 11, 22, 15, 0, 0);
  const tueCatalog = buildSimulatedAssetCatalog(isSimulatedMarketOpen, tuesdayNyseOpenMs);
  assert.ok(tueCatalog.length >= 50, `Expected >= 50 OTC assets in catalog, got ${tueCatalog.length}`);
  assert.ok(tueCatalog.every((a) => isOtcAsset(a) && a.category === 'otc'));

  const tueTop40 = selectTop10VolatileBestRated(tueCatalog);
  assert.equal(tueTop40.length, 40);
  for (let i = 0; i < tueTop40.length; i++) {
    assert.equal(tueTop40[i].is_open, true, `Top 40 OTC asset ${tueTop40[i].symbol} must be OPEN`);
    assert.equal(tueTop40[i].category, 'otc', `Top 40 asset ${tueTop40[i].symbol} must be OTC`);
    assert.equal(isOtcSymbol(tueTop40[i].symbol), true);
    if (i > 0) {
      assert.ok(
        tueTop40[i - 1].score >= tueTop40[i].score,
        'Top 40 OTC must be sorted descending by volatility + rating composite score',
      );
    }
  }

  // Mixed catalog with high-score non-OTC assets must still exclude all non-OTC assets
  const mixed = [
    ...tueCatalog,
    {
      symbol: 'NVDA',
      name: 'NVIDIA',
      category: 'stocks' as const,
      is_open: true,
      markets: ['cfd'],
      volatility: 99,
      payout: 99,
      popularity: 99,
      rating: 99,
      score: 99,
    },
    {
      symbol: 'BTCUSD',
      name: 'Bitcoin',
      category: 'crypto' as const,
      is_open: true,
      markets: ['crypto'],
      volatility: 99,
      payout: 99,
      popularity: 99,
      rating: 99,
      score: 99,
    },
  ];
  const filteredMixed = filterOtcAssets(mixed);
  assert.ok(filteredMixed.every((a) => isOtcAsset(a)));
  const top40Mixed = selectTop10VolatileBestRated(mixed);
  assert.equal(top40Mixed.length, 40);
  assert.ok(top40Mixed.every((a) => isOtcAsset(a)));
});

test('normalizeBackendAssetsPayload filters to OTC-only and merges with full 50+ OTC universe so Top 40 OTC always fills even if server returns only 14 OTC pairs', () => {
  const res = normalizeBackendAssetsPayload({
    assets: [
      { symbol: 'EURUSD-OTC', is_open: false, volatility: 0, payout: 87 },
      'GBPUSD-OTC',
      'BTCUSD',
      'NVDA',
      'NEWPAIR-OTC',
      'eurusd-otc',
    ],
  });
  assert.equal(res.ok, true);
  assert.ok(res.assets.length >= 51, `Expected >= 51 merged OTC assets (50 catalog + NEWPAIR-OTC), got ${res.assets.length}`);
  assert.equal(res.top10?.length, 40, 'Top 40 OTC must always fill 40 open OTC slots');
  assert.ok(res.assets.every((a) => isOtcAsset(a) && a.category === 'otc'));

  const bySymbol = new Map(res.assets.map((a) => [a.symbol, a]));
  assert.equal(bySymbol.get('EURUSD-OTC')?.category, 'otc');
  assert.equal(bySymbol.get('EURUSD-OTC')?.is_open, false, 'Live broker closed status must NOT be overwritten');
  assert.equal(bySymbol.get('GBPUSD-OTC')?.category, 'otc');
  assert.equal(bySymbol.get('NEWPAIR-OTC')?.category, 'otc');
  assert.equal(bySymbol.get('NEWPAIR-OTC')?.is_open, true);
  assert.equal(bySymbol.has('BTCUSD'), false, 'Non-OTC BTCUSD must be excluded');
  assert.equal(bySymbol.has('NVDA'), false, 'Non-OTC NVDA must be excluded');
});

test('normalizeTelegramDetectPayload handles Flask server.py { ok, chat_id, chats } format', () => {
  const parsed = normalizeTelegramDetectPayload({
    ok: true,
    chat_id: '987654321',
    chats: [{ id: 987654321, first_name: 'Alisson', type: 'private' }],
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.chat_id, '987654321');
  assert.equal(parsed.chats?.[0]?.chat_id, '987654321');
  assert.equal(parsed.chats?.[0]?.title, 'Alisson');
});

test('backendApi calls Flask server.py /health, /api/monitor/focus, /api/assets, and /api/telegram/test with exact contract payloads', async () => {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });

    let payload: unknown = { ok: true };
    if (url.endsWith('/health')) {
      payload = { ok: true, service: 'IQ Signal Monitor Backend', max_assets: 20 };
    } else if (url.endsWith('/api/monitor/focus')) {
      payload = { ok: true, asset: 'GBPUSD-OTC' };
    } else if (url.endsWith('/api/assets')) {
      payload = { assets: ['EURUSD-OTC', 'GBPUSD-OTC'] };
    } else if (url.endsWith('/api/telegram/test')) {
      payload = { ok: true, message: 'Mensagem de teste enviada ao Telegram!' };
    }

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const base = 'https://demo-tunnel.trycloudflare.com/';
    const health = await backendApi.getHealth(base);
    assert.equal(health.ok, true);
    assert.equal(health.service, 'IQ Signal Monitor Backend');
    assert.equal(health.max_assets, 20);

    const focus = await backendApi.focusMonitor(base, 'gbpusd-otc');
    assert.deepEqual(focus, { ok: true, asset: 'GBPUSD-OTC' });

    const assets = await backendApi.getAssets(base);
    assert.equal(assets.ok, true);
    assert.ok(assets.assets.length >= 50, `Expected merged OTC catalog >= 50, got ${assets.assets.length}`);
    assert.equal(assets.top10?.length, 40);

    const tg = await backendApi.testTelegram(base, {
      telegram_token: '123:ABC',
      telegram_chat_id: '555666',
    });
    assert.equal(tg.ok, true);

    assert.equal(calls[0].url, 'https://demo-tunnel.trycloudflare.com/health');
    assert.equal(calls[1].url, 'https://demo-tunnel.trycloudflare.com/api/monitor/focus');
    assert.deepEqual(calls[1].body, { asset: 'GBPUSD-OTC' });
    assert.equal(calls[2].url, 'https://demo-tunnel.trycloudflare.com/api/assets');
    assert.deepEqual(calls[3].body, {
      bot_token: '123:ABC',
      chat_id: '555666',
      telegram_token: '123:ABC',
      telegram_chat_id: '555666',
    });
  } finally {
    globalThis.fetch = origFetch;
  }
});

