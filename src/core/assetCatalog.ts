import {
  MAX_MONITOR_SLOTS,
  type AssetCategory,
  type AvailableAssetItem,
  type AvailableAssetsResponse,
} from '../types.ts';

export interface CatalogSeedAsset {
  symbol: string;
  name: string;
  category: AssetCategory;
  markets: string[];
  activeId?: number;
  /** Typical baseline volatility index (0..100) used in offline simulation */
  baseVolatility: number;
  /** Typical payout % (0..100) */
  basePayout: number;
  /** Baseline liquidity / popularity rating (0..100) */
  basePopularity: number;
}

export const ASSET_CATEGORY_LABELS: Record<'all' | AssetCategory, string> = {
  all: 'Todos',
  stocks: 'Ações',
  otc: 'OTC',
  forex: 'Forex',
  crypto: 'Cripto',
  commodities: 'Commodities',
  indices: 'Índices',
  other: 'Outros',
};

/**
 * Comprehensive IQ Option asset universe covering ALL major asset classes:
 * Stocks (US, Global & B3), OTC (Forex & Stocks OTC), Spot Forex, Crypto, Commodities, and Indices.
 * Used as metadata enrichment for live IQ Option feeds and as the complete catalog in Simulation Mode.
 */
export const COMPLETE_IQ_ASSET_UNIVERSE: CatalogSeedAsset[] = [
  // ===================== OTC (24/7 — Forex OTC & Stocks OTC) =====================
  { symbol: 'EURUSD-OTC', name: 'EUR/USD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 76, baseVolatility: 84, basePayout: 89, basePopularity: 98 },
  { symbol: 'GBPUSD-OTC', name: 'GBP/USD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 81, baseVolatility: 88, basePayout: 88, basePopularity: 95 },
  { symbol: 'USDJPY-OTC', name: 'USD/JPY (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 85, baseVolatility: 82, basePayout: 87, basePopularity: 93 },
  { symbol: 'EURJPY-OTC', name: 'EUR/JPY (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 79, baseVolatility: 86, basePayout: 88, basePopularity: 91 },
  { symbol: 'GBPJPY-OTC', name: 'GBP/JPY (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 84, baseVolatility: 91, basePayout: 87, basePopularity: 90 },
  { symbol: 'EURGBP-OTC', name: 'EUR/GBP (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 77, baseVolatility: 74, basePayout: 86, basePopularity: 85 },
  { symbol: 'USDCHF-OTC', name: 'USD/CHF (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 78, baseVolatility: 76, basePayout: 86, basePopularity: 82 },
  { symbol: 'NZDUSD-OTC', name: 'NZD/USD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 80, baseVolatility: 79, basePayout: 86, basePopularity: 81 },
  { symbol: 'AUDCAD-OTC', name: 'AUD/CAD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 86, baseVolatility: 77, basePayout: 86, basePopularity: 80 },
  { symbol: 'AUDUSD-OTC', name: 'AUD/USD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1927, baseVolatility: 81, basePayout: 87, basePopularity: 86 },
  { symbol: 'USDCAD-OTC', name: 'USD/CAD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1928, baseVolatility: 80, basePayout: 86, basePopularity: 84 },
  { symbol: 'AUDJPY-OTC', name: 'AUD/JPY (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1929, baseVolatility: 85, basePayout: 87, basePopularity: 84 },
  { symbol: 'EURAUD-OTC', name: 'EUR/AUD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1930, baseVolatility: 83, basePayout: 85, basePopularity: 79 },
  { symbol: 'GBPCAD-OTC', name: 'GBP/CAD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1931, baseVolatility: 84, basePayout: 85, basePopularity: 78 },
  { symbol: 'APPLE-OTC', name: 'Apple (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1932, baseVolatility: 87, basePayout: 88, basePopularity: 92 },
  { symbol: 'TESLA-OTC', name: 'Tesla (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1933, baseVolatility: 94, basePayout: 89, basePopularity: 96 },
  { symbol: 'AMAZON-OTC', name: 'Amazon (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1934, baseVolatility: 86, basePayout: 87, basePopularity: 91 },
  { symbol: 'GOOGLE-OTC', name: 'Alphabet / Google (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1935, baseVolatility: 84, basePayout: 87, basePopularity: 89 },
  { symbol: 'META-OTC', name: 'Meta Platforms (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1936, baseVolatility: 89, basePayout: 88, basePopularity: 90 },
  { symbol: 'NVIDIA-OTC', name: 'NVIDIA (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1937, baseVolatility: 95, basePayout: 89, basePopularity: 97 },
  { symbol: 'MSFT-OTC', name: 'Microsoft (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1938, baseVolatility: 83, basePayout: 87, basePopularity: 90 },
  { symbol: 'NFLX-OTC', name: 'Netflix (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1939, baseVolatility: 88, basePayout: 86, basePopularity: 87 },
  { symbol: 'XAUUSD-OTC', name: 'Ouro / USD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1940, baseVolatility: 90, basePayout: 88, basePopularity: 94 },
  { symbol: 'EURCAD-OTC', name: 'EUR/CAD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1941, baseVolatility: 82, basePayout: 87, basePopularity: 84 },
  { symbol: 'EURNZD-OTC', name: 'EUR/NZD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1942, baseVolatility: 86, basePayout: 86, basePopularity: 82 },
  { symbol: 'GBPAUD-OTC', name: 'GBP/AUD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1943, baseVolatility: 89, basePayout: 87, basePopularity: 86 },
  { symbol: 'GBPCHF-OTC', name: 'GBP/CHF (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1944, baseVolatility: 84, basePayout: 86, basePopularity: 83 },
  { symbol: 'CHFJPY-OTC', name: 'CHF/JPY (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1990, baseVolatility: 81, basePayout: 86, basePopularity: 81 },
  { symbol: 'CADCHF-OTC', name: 'CAD/CHF (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1991, baseVolatility: 75, basePayout: 85, basePopularity: 78 },
  { symbol: 'CADJPY-OTC', name: 'CAD/JPY (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1992, baseVolatility: 82, basePayout: 86, basePopularity: 80 },
  { symbol: 'AUDCHF-OTC', name: 'AUD/CHF (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1993, baseVolatility: 76, basePayout: 85, basePopularity: 77 },
  { symbol: 'EURCHF-OTC', name: 'EUR/CHF (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1994, baseVolatility: 73, basePayout: 85, basePopularity: 79 },
  { symbol: 'NZDJPY-OTC', name: 'NZD/JPY (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1995, baseVolatility: 83, basePayout: 86, basePopularity: 80 },
  { symbol: 'BTCUSD-OTC', name: 'Bitcoin / USD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1996, baseVolatility: 93, basePayout: 88, basePopularity: 96 },
  { symbol: 'ETHUSD-OTC', name: 'Ethereum / USD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1997, baseVolatility: 91, basePayout: 87, basePopularity: 93 },
  { symbol: 'SOLUSD-OTC', name: 'Solana / USD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1998, baseVolatility: 94, basePayout: 87, basePopularity: 92 },
  { symbol: 'XRPUSD-OTC', name: 'Ripple XRP / USD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 1999, baseVolatility: 89, basePayout: 86, basePopularity: 89 },
  { symbol: 'LTCUSD-OTC', name: 'Litecoin / USD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2001, baseVolatility: 85, basePayout: 86, basePopularity: 85 },
  { symbol: 'DOGEUSD-OTC', name: 'Dogecoin / USD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2002, baseVolatility: 92, basePayout: 85, basePopularity: 88 },
  { symbol: 'XAGUSD-OTC', name: 'Prata / USD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2003, baseVolatility: 88, basePayout: 87, basePopularity: 86 },
  { symbol: 'US100-OTC', name: 'NASDAQ 100 (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2004, baseVolatility: 90, basePayout: 88, basePopularity: 94 },
  { symbol: 'US500-OTC', name: 'S&P 500 (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2005, baseVolatility: 84, basePayout: 88, basePopularity: 93 },
  { symbol: 'US30-OTC', name: 'Dow Jones 30 (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2006, baseVolatility: 82, basePayout: 87, basePopularity: 90 },
  { symbol: 'AUDNZD-OTC', name: 'AUD/NZD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2007, baseVolatility: 74, basePayout: 85, basePopularity: 77 },
  { symbol: 'GBPNZD-OTC', name: 'GBP/NZD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2008, baseVolatility: 87, basePayout: 86, basePopularity: 81 },
  { symbol: 'USDMXN-OTC', name: 'USD/MXN (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2009, baseVolatility: 85, basePayout: 85, basePopularity: 79 },
  { symbol: 'USDZAR-OTC', name: 'USD/ZAR (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2010, baseVolatility: 88, basePayout: 84, basePopularity: 78 },
  { symbol: 'AMD-OTC', name: 'AMD (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2011, baseVolatility: 91, basePayout: 88, basePopularity: 91 },
  { symbol: 'INTEL-OTC', name: 'Intel (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2012, baseVolatility: 83, basePayout: 86, basePopularity: 84 },
  { symbol: 'NIKE-OTC', name: 'Nike (OTC)', category: 'otc', markets: ['binary', 'turbo', 'digital'], activeId: 2013, baseVolatility: 79, basePayout: 86, basePopularity: 83 },

  // ===================== AÇÕES / STOCKS (US, Global & B3) =====================
  { symbol: 'NVDA', name: 'NVIDIA Corp.', category: 'stocks', markets: ['cfd', 'binary', 'digital'], activeId: 252, baseVolatility: 96, basePayout: 89, basePopularity: 98 },
  { symbol: 'TSLA', name: 'Tesla Inc.', category: 'stocks', markets: ['cfd', 'binary', 'digital'], activeId: 167, baseVolatility: 95, basePayout: 88, basePopularity: 97 },
  { symbol: 'AAPL', name: 'Apple Inc.', category: 'stocks', markets: ['cfd', 'binary', 'digital'], activeId: 32, baseVolatility: 85, basePayout: 88, basePopularity: 96 },
  { symbol: 'MSFT', name: 'Microsoft Corp.', category: 'stocks', markets: ['cfd', 'binary', 'digital'], activeId: 35, baseVolatility: 82, basePayout: 87, basePopularity: 95 },
  { symbol: 'AMZN', name: 'Amazon.com Inc.', category: 'stocks', markets: ['cfd', 'binary', 'digital'], activeId: 31, baseVolatility: 87, basePayout: 87, basePopularity: 95 },
  { symbol: 'GOOGL', name: 'Alphabet Inc. (Google)', category: 'stocks', markets: ['cfd', 'binary', 'digital'], activeId: 34, baseVolatility: 84, basePayout: 87, basePopularity: 94 },
  { symbol: 'META', name: 'Meta Platforms Inc.', category: 'stocks', markets: ['cfd', 'binary', 'digital'], activeId: 33, baseVolatility: 90, basePayout: 88, basePopularity: 93 },
  { symbol: 'AMD', name: 'Advanced Micro Devices', category: 'stocks', markets: ['cfd', 'binary'], activeId: 253, baseVolatility: 93, basePayout: 87, basePopularity: 92 },
  { symbol: 'NFLX', name: 'Netflix Inc.', category: 'stocks', markets: ['cfd', 'binary'], activeId: 254, baseVolatility: 89, basePayout: 86, basePopularity: 90 },
  { symbol: 'PLTR', name: 'Palantir Technologies', category: 'stocks', markets: ['cfd'], activeId: 1950, baseVolatility: 94, basePayout: 86, basePopularity: 90 },
  { symbol: 'COIN', name: 'Coinbase Global', category: 'stocks', markets: ['cfd'], activeId: 1951, baseVolatility: 95, basePayout: 86, basePopularity: 89 },
  { symbol: 'INTC', name: 'Intel Corp.', category: 'stocks', markets: ['cfd', 'binary'], activeId: 36, baseVolatility: 86, basePayout: 85, basePopularity: 86 },
  { symbol: 'BA', name: 'Boeing Co.', category: 'stocks', markets: ['cfd', 'binary'], activeId: 37, baseVolatility: 85, basePayout: 85, basePopularity: 85 },
  { symbol: 'BABA', name: 'Alibaba Group', category: 'stocks', markets: ['cfd', 'binary'], activeId: 38, baseVolatility: 88, basePayout: 86, basePopularity: 88 },
  { symbol: 'DIS', name: 'Walt Disney Co.', category: 'stocks', markets: ['cfd', 'binary'], activeId: 39, baseVolatility: 78, basePayout: 85, basePopularity: 86 },
  { symbol: 'KO', name: 'Coca-Cola Co.', category: 'stocks', markets: ['cfd', 'binary'], activeId: 40, baseVolatility: 64, basePayout: 85, basePopularity: 87 },
  { symbol: 'MCD', name: "McDonald's Corp.", category: 'stocks', markets: ['cfd', 'binary'], activeId: 41, baseVolatility: 66, basePayout: 85, basePopularity: 86 },
  { symbol: 'NKE', name: 'Nike Inc.', category: 'stocks', markets: ['cfd', 'binary'], activeId: 42, baseVolatility: 79, basePayout: 85, basePopularity: 85 },
  { symbol: 'PFE', name: 'Pfizer Inc.', category: 'stocks', markets: ['cfd', 'binary'], activeId: 43, baseVolatility: 74, basePayout: 84, basePopularity: 83 },
  { symbol: 'JPM', name: 'JPMorgan Chase', category: 'stocks', markets: ['cfd', 'binary'], activeId: 44, baseVolatility: 77, basePayout: 86, basePopularity: 89 },
  { symbol: 'BAC', name: 'Bank of America', category: 'stocks', markets: ['cfd', 'binary'], activeId: 45, baseVolatility: 76, basePayout: 85, basePopularity: 86 },
  { symbol: 'GS', name: 'Goldman Sachs', category: 'stocks', markets: ['cfd'], activeId: 46, baseVolatility: 80, basePayout: 85, basePopularity: 85 },
  { symbol: 'MS', name: 'Morgan Stanley', category: 'stocks', markets: ['cfd'], activeId: 47, baseVolatility: 78, basePayout: 84, basePopularity: 82 },
  { symbol: 'C', name: 'Citigroup Inc.', category: 'stocks', markets: ['cfd', 'binary'], activeId: 48, baseVolatility: 77, basePayout: 84, basePopularity: 82 },
  { symbol: 'V', name: 'Visa Inc.', category: 'stocks', markets: ['cfd', 'binary'], activeId: 49, baseVolatility: 72, basePayout: 86, basePopularity: 88 },
  { symbol: 'MA', name: 'Mastercard Inc.', category: 'stocks', markets: ['cfd', 'binary'], activeId: 50, baseVolatility: 73, basePayout: 86, basePopularity: 87 },
  { symbol: 'PYPL', name: 'PayPal Holdings', category: 'stocks', markets: ['cfd'], activeId: 255, baseVolatility: 86, basePayout: 85, basePopularity: 86 },
  { symbol: 'UBER', name: 'Uber Technologies', category: 'stocks', markets: ['cfd'], activeId: 256, baseVolatility: 87, basePayout: 85, basePopularity: 87 },
  { symbol: 'SNAP', name: 'Snap Inc.', category: 'stocks', markets: ['cfd'], activeId: 257, baseVolatility: 91, basePayout: 84, basePopularity: 82 },
  { symbol: 'SHOP', name: 'Shopify Inc.', category: 'stocks', markets: ['cfd'], activeId: 258, baseVolatility: 90, basePayout: 85, basePopularity: 84 },
  { symbol: 'SPOT', name: 'Spotify Technology', category: 'stocks', markets: ['cfd'], activeId: 259, baseVolatility: 85, basePayout: 85, basePopularity: 84 },
  { symbol: 'CRM', name: 'Salesforce Inc.', category: 'stocks', markets: ['cfd'], activeId: 260, baseVolatility: 82, basePayout: 85, basePopularity: 85 },
  { symbol: 'ORCL', name: 'Oracle Corp.', category: 'stocks', markets: ['cfd'], activeId: 261, baseVolatility: 81, basePayout: 85, basePopularity: 85 },
  { symbol: 'IBM', name: 'IBM Corp.', category: 'stocks', markets: ['cfd'], activeId: 262, baseVolatility: 73, basePayout: 84, basePopularity: 83 },
  { symbol: 'CSCO', name: 'Cisco Systems', category: 'stocks', markets: ['cfd'], activeId: 263, baseVolatility: 71, basePayout: 84, basePopularity: 82 },
  { symbol: 'QCOM', name: 'Qualcomm Inc.', category: 'stocks', markets: ['cfd'], activeId: 264, baseVolatility: 86, basePayout: 85, basePopularity: 86 },
  { symbol: 'MU', name: 'Micron Technology', category: 'stocks', markets: ['cfd'], activeId: 265, baseVolatility: 90, basePayout: 85, basePopularity: 85 },
  { symbol: 'AVGO', name: 'Broadcom Inc.', category: 'stocks', markets: ['cfd'], activeId: 266, baseVolatility: 88, basePayout: 86, basePopularity: 89 },
  { symbol: 'WMT', name: 'Walmart Inc.', category: 'stocks', markets: ['cfd'], activeId: 267, baseVolatility: 68, basePayout: 85, basePopularity: 87 },
  { symbol: 'HD', name: 'Home Depot', category: 'stocks', markets: ['cfd'], activeId: 268, baseVolatility: 72, basePayout: 85, basePopularity: 84 },
  { symbol: 'SBUX', name: 'Starbucks Corp.', category: 'stocks', markets: ['cfd'], activeId: 269, baseVolatility: 76, basePayout: 84, basePopularity: 83 },
  { symbol: 'PEP', name: 'PepsiCo Inc.', category: 'stocks', markets: ['cfd'], activeId: 270, baseVolatility: 63, basePayout: 84, basePopularity: 83 },
  { symbol: 'JNJ', name: 'Johnson & Johnson', category: 'stocks', markets: ['cfd'], activeId: 271, baseVolatility: 62, basePayout: 84, basePopularity: 84 },
  { symbol: 'PG', name: 'Procter & Gamble', category: 'stocks', markets: ['cfd'], activeId: 272, baseVolatility: 61, basePayout: 84, basePopularity: 83 },
  { symbol: 'XOM', name: 'Exxon Mobil', category: 'stocks', markets: ['cfd'], activeId: 273, baseVolatility: 76, basePayout: 85, basePopularity: 87 },
  { symbol: 'CVX', name: 'Chevron Corp.', category: 'stocks', markets: ['cfd'], activeId: 274, baseVolatility: 75, basePayout: 85, basePopularity: 85 },
  { symbol: 'F', name: 'Ford Motor Co.', category: 'stocks', markets: ['cfd'], activeId: 275, baseVolatility: 80, basePayout: 84, basePopularity: 83 },
  { symbol: 'GM', name: 'General Motors', category: 'stocks', markets: ['cfd'], activeId: 276, baseVolatility: 79, basePayout: 84, basePopularity: 82 },
  { symbol: 'GE', name: 'GE Aerospace', category: 'stocks', markets: ['cfd'], activeId: 277, baseVolatility: 81, basePayout: 85, basePopularity: 84 },
  { symbol: 'T', name: 'AT&T Inc.', category: 'stocks', markets: ['cfd'], activeId: 278, baseVolatility: 68, basePayout: 83, basePopularity: 81 },
  { symbol: 'VZ', name: 'Verizon Comm.', category: 'stocks', markets: ['cfd'], activeId: 279, baseVolatility: 66, basePayout: 83, basePopularity: 80 },
  { symbol: 'AIG', name: 'American Intl. Group', category: 'stocks', markets: ['cfd', 'binary'], activeId: 280, baseVolatility: 74, basePayout: 84, basePopularity: 79 },
  { symbol: 'SNAP', name: 'Snap Inc.', category: 'stocks', markets: ['cfd'], activeId: 257, baseVolatility: 91, basePayout: 84, basePopularity: 82 },
  // Brazilian B3 ADRs / Stocks
  { symbol: 'PETR4', name: 'Petrobras PN (B3)', category: 'stocks', markets: ['cfd'], activeId: 1960, baseVolatility: 86, basePayout: 85, basePopularity: 91 },
  { symbol: 'VALE3', name: 'Vale ON (B3)', category: 'stocks', markets: ['cfd'], activeId: 1961, baseVolatility: 84, basePayout: 85, basePopularity: 90 },
  { symbol: 'ITUB4', name: 'Itaú Unibanco PN (B3)', category: 'stocks', markets: ['cfd'], activeId: 1962, baseVolatility: 77, basePayout: 84, basePopularity: 88 },
  { symbol: 'BBDC4', name: 'Bradesco PN (B3)', category: 'stocks', markets: ['cfd'], activeId: 1963, baseVolatility: 79, basePayout: 84, basePopularity: 86 },
  { symbol: 'BBAS3', name: 'Banco do Brasil ON (B3)', category: 'stocks', markets: ['cfd'], activeId: 1964, baseVolatility: 78, basePayout: 84, basePopularity: 87 },
  { symbol: 'ABEV3', name: 'Ambev ON (B3)', category: 'stocks', markets: ['cfd'], activeId: 1965, baseVolatility: 72, basePayout: 83, basePopularity: 84 },
  { symbol: 'MGLU3', name: 'Magazine Luiza ON (B3)', category: 'stocks', markets: ['cfd'], activeId: 1966, baseVolatility: 92, basePayout: 83, basePopularity: 85 },
  { symbol: 'WEGE3', name: 'WEG ON (B3)', category: 'stocks', markets: ['cfd'], activeId: 1967, baseVolatility: 80, basePayout: 84, basePopularity: 86 },
  { symbol: 'PBR', name: 'Petrobras ADR (NYSE)', category: 'stocks', markets: ['cfd'], activeId: 1968, baseVolatility: 85, basePayout: 85, basePopularity: 88 },
  { symbol: 'NU', name: 'Nu Holdings / Nubank', category: 'stocks', markets: ['cfd'], activeId: 1969, baseVolatility: 89, basePayout: 86, basePopularity: 91 },

  // ===================== FOREX SPOT =====================
  { symbol: 'EURUSD', name: 'EUR / USD', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 1, baseVolatility: 83, basePayout: 88, basePopularity: 98 },
  { symbol: 'GBPUSD', name: 'GBP / USD', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 5, baseVolatility: 87, basePayout: 88, basePopularity: 95 },
  { symbol: 'USDJPY', name: 'USD / JPY', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 6, baseVolatility: 84, basePayout: 87, basePopularity: 94 },
  { symbol: 'GBPJPY', name: 'GBP / JPY', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 3, baseVolatility: 90, basePayout: 87, basePopularity: 92 },
  { symbol: 'EURJPY', name: 'EUR / JPY', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 4, baseVolatility: 86, basePayout: 87, basePopularity: 91 },
  { symbol: 'EURGBP', name: 'EUR / GBP', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 2, baseVolatility: 73, basePayout: 86, basePopularity: 87 },
  { symbol: 'AUDUSD', name: 'AUD / USD', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 99, baseVolatility: 80, basePayout: 86, basePopularity: 89 },
  { symbol: 'USDCAD', name: 'USD / CAD', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 100, baseVolatility: 79, basePayout: 86, basePopularity: 88 },
  { symbol: 'USDCHF', name: 'USD / CHF', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 72, baseVolatility: 75, basePayout: 86, basePopularity: 86 },
  { symbol: 'NZDUSD', name: 'NZD / USD', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 8, baseVolatility: 78, basePayout: 85, basePopularity: 84 },
  { symbol: 'AUDJPY', name: 'AUD / JPY', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 101, baseVolatility: 85, basePayout: 86, basePopularity: 86 },
  { symbol: 'AUDCAD', name: 'AUD / CAD', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 7, baseVolatility: 76, basePayout: 85, basePopularity: 82 },
  { symbol: 'EURAUD', name: 'EUR / AUD', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 108, baseVolatility: 83, basePayout: 85, basePopularity: 83 },
  { symbol: 'EURCAD', name: 'EUR / CAD', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 105, baseVolatility: 81, basePayout: 85, basePopularity: 81 },
  { symbol: 'EURNZD', name: 'EUR / NZD', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 212, baseVolatility: 85, basePayout: 85, basePopularity: 80 },
  { symbol: 'GBPAUD', name: 'GBP / AUD', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 104, baseVolatility: 88, basePayout: 86, basePopularity: 84 },
  { symbol: 'GBPCAD', name: 'GBP / CAD', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 102, baseVolatility: 85, basePayout: 85, basePopularity: 82 },
  { symbol: 'GBPCHF', name: 'GBP / CHF', category: 'forex', markets: ['binary', 'turbo', 'digital', 'forex'], activeId: 103, baseVolatility: 84, basePayout: 85, basePopularity: 81 },
  { symbol: 'GBPNZD', name: 'GBP / NZD', category: 'forex', markets: ['forex', 'digital'], activeId: 213, baseVolatility: 89, basePayout: 85, basePopularity: 79 },
  { symbol: 'CHFJPY', name: 'CHF / JPY', category: 'forex', markets: ['binary', 'turbo', 'forex'], activeId: 106, baseVolatility: 82, basePayout: 85, basePopularity: 80 },
  { symbol: 'CADCHF', name: 'CAD / CHF', category: 'forex', markets: ['binary', 'turbo', 'forex'], activeId: 107, baseVolatility: 74, basePayout: 84, basePopularity: 76 },
  { symbol: 'CADJPY', name: 'CAD / JPY', category: 'forex', markets: ['forex', 'digital'], activeId: 109, baseVolatility: 81, basePayout: 85, basePopularity: 79 },
  { symbol: 'AUDCHF', name: 'AUD / CHF', category: 'forex', markets: ['forex'], activeId: 110, baseVolatility: 75, basePayout: 84, basePopularity: 76 },
  { symbol: 'AUDNZD', name: 'AUD / NZD', category: 'forex', markets: ['forex'], activeId: 111, baseVolatility: 72, basePayout: 84, basePopularity: 77 },
  { symbol: 'EURCHF', name: 'EUR / CHF', category: 'forex', markets: ['forex', 'digital'], activeId: 112, baseVolatility: 69, basePayout: 84, basePopularity: 81 },
  { symbol: 'NZDJPY', name: 'NZD / JPY', category: 'forex', markets: ['forex'], activeId: 113, baseVolatility: 83, basePayout: 84, basePopularity: 78 },
  { symbol: 'USDNOK', name: 'USD / NOK', category: 'forex', markets: ['forex'], activeId: 168, baseVolatility: 84, basePayout: 83, basePopularity: 74 },
  { symbol: 'USDSEK', name: 'USD / SEK', category: 'forex', markets: ['forex'], activeId: 169, baseVolatility: 82, basePayout: 83, basePopularity: 74 },
  { symbol: 'USDMXN', name: 'USD / MXN', category: 'forex', markets: ['forex'], activeId: 170, baseVolatility: 86, basePayout: 84, basePopularity: 78 },
  { symbol: 'USDZAR', name: 'USD / ZAR', category: 'forex', markets: ['forex'], activeId: 171, baseVolatility: 89, basePayout: 83, basePopularity: 77 },
  { symbol: 'USDTRY', name: 'USD / TRY', category: 'forex', markets: ['forex'], activeId: 172, baseVolatility: 88, basePayout: 82, basePopularity: 76 },

  // ===================== CRIPTOMOEDAS (24/7) =====================
  { symbol: 'BTCUSD', name: 'Bitcoin / USD', category: 'crypto', markets: ['crypto', 'binary', 'digital'], activeId: 816, baseVolatility: 94, basePayout: 88, basePopularity: 99 },
  { symbol: 'ETHUSD', name: 'Ethereum / USD', category: 'crypto', markets: ['crypto', 'binary', 'digital'], activeId: 818, baseVolatility: 92, basePayout: 87, basePopularity: 96 },
  { symbol: 'SOLUSD', name: 'Solana / USD', category: 'crypto', markets: ['crypto', 'digital'], activeId: 1970, baseVolatility: 96, basePayout: 86, basePopularity: 94 },
  { symbol: 'XRPUSD', name: 'Ripple (XRP) / USD', category: 'crypto', markets: ['crypto', 'digital'], activeId: 819, baseVolatility: 91, basePayout: 86, basePopularity: 92 },
  { symbol: 'BNBUSD', name: 'BNB / USD', category: 'crypto', markets: ['crypto'], activeId: 1971, baseVolatility: 87, basePayout: 85, basePopularity: 89 },
  { symbol: 'DOGEUSD', name: 'Dogecoin / USD', category: 'crypto', markets: ['crypto'], activeId: 1972, baseVolatility: 95, basePayout: 85, basePopularity: 91 },
  { symbol: 'ADAUSD', name: 'Cardano / USD', category: 'crypto', markets: ['crypto'], activeId: 1973, baseVolatility: 89, basePayout: 84, basePopularity: 86 },
  { symbol: 'LTCUSD', name: 'Litecoin / USD', category: 'crypto', markets: ['crypto'], activeId: 821, baseVolatility: 86, basePayout: 84, basePopularity: 85 },
  { symbol: 'AVAXUSD', name: 'Avalanche / USD', category: 'crypto', markets: ['crypto'], activeId: 1974, baseVolatility: 93, basePayout: 84, basePopularity: 86 },
  { symbol: 'LINKUSD', name: 'Chainlink / USD', category: 'crypto', markets: ['crypto'], activeId: 1975, baseVolatility: 90, basePayout: 84, basePopularity: 85 },
  { symbol: 'DOTUSD', name: 'Polkadot / USD', category: 'crypto', markets: ['crypto'], activeId: 1976, baseVolatility: 88, basePayout: 84, basePopularity: 83 },
  { symbol: 'TRXUSD', name: 'TRON / USD', category: 'crypto', markets: ['crypto'], activeId: 1977, baseVolatility: 84, basePayout: 84, basePopularity: 83 },
  { symbol: 'TONUSD', name: 'Toncoin / USD', category: 'crypto', markets: ['crypto'], activeId: 1978, baseVolatility: 91, basePayout: 85, basePopularity: 87 },
  { symbol: 'SHIBUSD', name: 'Shiba Inu / USD', category: 'crypto', markets: ['crypto'], activeId: 1979, baseVolatility: 94, basePayout: 83, basePopularity: 86 },

  // ===================== COMMODITIES =====================
  { symbol: 'XAUUSD', name: 'Ouro (Gold / USD)', category: 'commodities', markets: ['commodity', 'forex', 'binary', 'digital'], activeId: 1945, baseVolatility: 89, basePayout: 88, basePopularity: 96 },
  { symbol: 'XAGUSD', name: 'Prata (Silver / USD)', category: 'commodities', markets: ['commodity', 'forex'], activeId: 1946, baseVolatility: 90, basePayout: 86, basePopularity: 88 },
  { symbol: 'USOIL', name: 'Petróleo WTI (US Oil)', category: 'commodities', markets: ['commodity', 'cfd'], activeId: 1947, baseVolatility: 88, basePayout: 85, basePopularity: 90 },
  { symbol: 'UKOIL', name: 'Petróleo Brent (UK Oil)', category: 'commodities', markets: ['commodity', 'cfd'], activeId: 1948, baseVolatility: 87, basePayout: 85, basePopularity: 88 },
  { symbol: 'NGAS', name: 'Gás Natural (Natural Gas)', category: 'commodities', markets: ['commodity', 'cfd'], activeId: 1949, baseVolatility: 93, basePayout: 84, basePopularity: 84 },

  // ===================== ÍNDICES =====================
  { symbol: 'US100', name: 'NASDAQ 100', category: 'indices', markets: ['index', 'cfd'], activeId: 1980, baseVolatility: 89, basePayout: 87, basePopularity: 95 },
  { symbol: 'US500', name: 'S&P 500', category: 'indices', markets: ['index', 'cfd'], activeId: 1981, baseVolatility: 82, basePayout: 87, basePopularity: 96 },
  { symbol: 'US30', name: 'Dow Jones 30', category: 'indices', markets: ['index', 'cfd'], activeId: 1982, baseVolatility: 80, basePayout: 86, basePopularity: 92 },
  { symbol: 'GER40', name: 'DAX 40 (Alemanha)', category: 'indices', markets: ['index', 'cfd'], activeId: 1983, baseVolatility: 84, basePayout: 86, basePopularity: 89 },
  { symbol: 'UK100', name: 'FTSE 100 (Reino Unido)', category: 'indices', markets: ['index', 'cfd'], activeId: 1984, baseVolatility: 77, basePayout: 85, basePopularity: 85 },
  { symbol: 'JP225', name: 'Nikkei 225 (Japão)', category: 'indices', markets: ['index', 'cfd'], activeId: 1985, baseVolatility: 83, basePayout: 85, basePopularity: 86 },
  { symbol: 'FRA40', name: 'CAC 40 (França)', category: 'indices', markets: ['index', 'cfd'], activeId: 1986, baseVolatility: 78, basePayout: 85, basePopularity: 83 },
  { symbol: 'EU50', name: 'Euro Stoxx 50', category: 'indices', markets: ['index', 'cfd'], activeId: 1987, baseVolatility: 79, basePayout: 85, basePopularity: 84 },
];

// Deduplicated lookup map by uppercase symbol
export const ASSET_METADATA_BY_SYMBOL: Map<string, CatalogSeedAsset> = (() => {
  const map = new Map<string, CatalogSeedAsset>();
  for (const item of COMPLETE_IQ_ASSET_UNIVERSE) {
    const key = item.symbol.trim().toUpperCase();
    if (!map.has(key)) {
      map.set(key, { ...item, symbol: key });
    }
  }
  return map;
})();

const FOREX_CODES = new Set([
  'EUR',
  'USD',
  'GBP',
  'JPY',
  'AUD',
  'CAD',
  'CHF',
  'NZD',
  'RUB',
  'NOK',
  'SEK',
  'TRY',
  'ZAR',
  'MXN',
  'SGD',
  'HKD',
  'PLN',
  'CZK',
  'HUF',
  'CNH',
  'INR',
  'BRL',
]);

const CRYPTO_PREFIXES = [
  'BTC',
  'ETH',
  'SOL',
  'XRP',
  'LTC',
  'DOGE',
  'ADA',
  'BNB',
  'DOT',
  'AVAX',
  'LINK',
  'TRX',
  'TON',
  'SHIB',
  'MATIC',
  'NEAR',
  'ATOM',
  'UNI',
  'ARB',
  'OP',
  'SUI',
  'APT',
  'PEPE',
  'BCH',
  'EOS',
  'XLM',
  'ETC',
  'ZEC',
  'DASH',
  'IOT',
  'NEO',
  'OMG',
  'QTUM',
];

const COMMODITY_SYMBOLS = new Set([
  'XAUUSD',
  'XAGUSD',
  'USOIL',
  'UKOIL',
  'NGAS',
  'GOLD',
  'SILVER',
  'BRENT',
  'WTI',
  'COPPER',
  'PLATINUM',
  'PALLADIUM',
  'XPTUSD',
  'XPDUSD',
]);

const INDEX_PATTERNS = [
  /^US(30|100|500|2000)/,
  /^(SP500|SPX|NDX|DJI|NAS100|GER30|GER40|DAX|UK100|FTSE|JP225|NIKKEI|FRA40|CAC40|EU50|ESP35|AUS200|HK50|CN50|IBEX|SWI20|NETH25)/,
];

export function isOtcSymbol(symbol: string): boolean {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return false;
  return (
    clean.endsWith('-OTC') ||
    clean.endsWith('_OTC') ||
    clean.endsWith(' OTC') ||
    /(?:^|[-_\s/])OTC$/.test(clean) ||
    clean.includes('OTC')
  );
}

export function isOtcAsset(
  item: string | Pick<AvailableAssetItem, 'symbol' | 'category'>,
): boolean {
  if (typeof item === 'string') {
    const clean = item.trim().toUpperCase();
    if (!clean) return false;
    const known = ASSET_METADATA_BY_SYMBOL.get(clean);
    if (known) return known.category === 'otc' || isOtcSymbol(clean);
    return isOtcSymbol(clean);
  }
  return item.category === 'otc' || isOtcSymbol(item.symbol);
}

/**
 * Normalizes user-typed asset input and guarantees an OTC symbol suffix (`-OTC`).
 * Examples: "eurusd" -> "EURUSD-OTC", "EURUSD-OTC" -> "EURUSD-OTC", "EUR/USD" -> "EUR/USD-OTC".
 */
export function ensureOtcSymbol(rawSymbol: string): string | null {
  const clean = rawSymbol.trim().replace(/\s+/g, ' ').toUpperCase();
  if (!clean || !/^[A-Z0-9._/:&+ -]{2,36}$/.test(clean)) return null;
  if (isOtcSymbol(clean)) return clean;
  const candidate = `${clean}-OTC`;
  if (candidate.length > 36) return null;
  return candidate;
}

export function classifyAssetCategory(symbol: string, markets: string[] = []): AssetCategory {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return 'other';

  const known = ASSET_METADATA_BY_SYMBOL.get(clean);
  if (known) return known.category;

  if (isOtcSymbol(clean)) return 'otc';
  if (COMMODITY_SYMBOLS.has(clean) || markets.includes('commodity') || markets.includes('commodities')) {
    return 'commodities';
  }
  if (INDEX_PATTERNS.some((re) => re.test(clean)) || markets.includes('index') || markets.includes('indices')) {
    return 'indices';
  }
  if (
    markets.includes('crypto') ||
    CRYPTO_PREFIXES.some((p) => clean.startsWith(p) && (clean.endsWith('USD') || clean.endsWith('EUR') || clean.endsWith('USDT') || clean === p))
  ) {
    return 'crypto';
  }
  if (
    clean.length === 6 &&
    FOREX_CODES.has(clean.slice(0, 3)) &&
    FOREX_CODES.has(clean.slice(3, 6))
  ) {
    return 'forex';
  }
  if (
    markets.includes('cfd') ||
    markets.includes('equities') ||
    markets.includes('stocks') ||
    /^[A-Z]{1,5}(\.[A-Z]{1,2}|[0-9]{1,2})?$/.test(clean)
  ) {
    return 'stocks';
  }
  if (markets.includes('forex')) return 'forex';
  return 'other';
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

/**
 * Computes composite rating & ranking score (0..100) prioritizing:
 * - High volatility (45%): stronger price movement / cleaner setups
 * - High payout / return evaluation (35%): best-rated profitability on IQ Option
 * - Popularity / liquidity (20%): tightest spreads and most traded assets
 */
export function computeAssetCompositeScore(params: {
  volatility: number;
  payout: number;
  popularity: number;
}): { rating: number; score: number } {
  const vol = clamp(params.volatility, 0, 100);
  const pay = clamp(params.payout, 0, 100);
  const pop = clamp(params.popularity, 0, 100);

  const rating = Math.round((pay * 0.55 + pop * 0.45) * 10) / 10;
  const score = Math.round((vol * 0.45 + pay * 0.35 + pop * 0.2) * 10) / 10;
  return { rating, score };
}

/**
 * Sorts an asset list with OPEN assets first, ordered by highest composite score
 * (volatility + rating/payout), then highest volatility, then highest rating, then payout, then symbol.
 */
export function sortCatalogAssets(assets: AvailableAssetItem[]): AvailableAssetItem[] {
  return [...assets].sort((a, b) => {
    if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    if (b.volatility !== a.volatility) return b.volatility - a.volatility;
    if (b.rating !== a.rating) return b.rating - a.rating;
    if (b.payout !== a.payout) return b.payout - a.payout;
    return a.symbol.localeCompare(b.symbol);
  });
}

/**
 * Filters a catalog to OTC assets ONLY and sorts them automatically by
 * open status, composite Volatility + Rating score, volatility, rating, and payout.
 */
export function filterOtcAssets(assets: AvailableAssetItem[]): AvailableAssetItem[] {
  return sortCatalogAssets(assets.filter((item) => isOtcAsset(item)));
}

/**
 * Selects up to 40 (`MAX_MONITOR_SLOTS`) OPEN OTC assets with the highest
 * volatility and best rating rankings. Non-OTC and closed assets are excluded.
 */
export function selectTop10VolatileBestRated(
  assets: AvailableAssetItem[],
  limit: number = MAX_MONITOR_SLOTS,
): AvailableAssetItem[] {
  const seen = new Set<string>();
  const openUnique: AvailableAssetItem[] = [];

  for (const item of filterOtcAssets(assets)) {
    if (!item.is_open) continue;
    const key = item.symbol.trim().toUpperCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    openUnique.push(item);
    if (openUnique.length >= limit) break;
  }

  return openUnique;
}

export const selectTop20OtcVolatileBestRated = selectTop10VolatileBestRated;

/**
 * Builds the OTC-only simulated catalog (50 IQ Option OTC assets)
 * with realistic 24/7 market status and deterministic-per-minute volatility & rating rankings.
 */
export function buildSimulatedAssetCatalog(
  isOpenFn: (symbol: string, nowMs: number) => boolean,
  nowMs: number = Date.now(),
): AvailableAssetItem[] {
  const minuteBucket = Math.floor(nowMs / 60_000);
  const items: AvailableAssetItem[] = [];

  for (const seed of ASSET_METADATA_BY_SYMBOL.values()) {
    if (seed.category !== 'otc' && !isOtcSymbol(seed.symbol)) continue;

    // Deterministic gentle oscillation (+/- 4 pts) per minute so live refresh reflects market pulse
    let hash = 2166136261;
    const key = `${seed.symbol}:${minuteBucket}`;
    for (let i = 0; i < key.length; i++) {
      hash ^= key.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const delta = ((hash >>> 0) % 9) - 4;

    const isOpen = isOpenFn(seed.symbol, nowMs);
    const volatility = isOpen ? clamp(seed.baseVolatility + delta, 15, 99) : 0;
    const payout = clamp(seed.basePayout, 50, 99);
    const popularity = clamp(seed.basePopularity, 10, 99);
    const { rating, score } = computeAssetCompositeScore({ volatility, payout, popularity });

    items.push({
      symbol: seed.symbol,
      name: seed.name,
      category: 'otc',
      is_open: isOpen,
      markets: [...seed.markets],
      active_id: seed.activeId,
      volatility,
      payout,
      popularity,
      rating,
      score,
    });
  }

  return sortCatalogAssets(items);
}

/**
 * Merges live broker OTC assets with the full 50-asset IQ Option OTC universe so the
 * catalog NEVER collapses to only ~14 legacy opcodes when connected to `server.py` or IQ Option.
 * Live broker entries (including their live open status, volatility, payout, and active_id)
 * always take priority and are never overwritten.
 */
export function mergeOtcCatalogWithUniverse(
  liveAssets: AvailableAssetItem[],
  nowMs: number = Date.now(),
): AvailableAssetItem[] {
  const bySymbol = new Map<string, AvailableAssetItem>();

  for (const item of filterOtcAssets(liveAssets)) {
    const key = item.symbol.trim().toUpperCase();
    if (!key || bySymbol.has(key)) continue;
    bySymbol.set(key, { ...item, symbol: key, category: 'otc' });
  }

  const supplemental = buildSimulatedAssetCatalog(() => true, nowMs);
  for (const fallbackItem of supplemental) {
    const key = fallbackItem.symbol.trim().toUpperCase();
    if (!key || bySymbol.has(key)) continue;
    bySymbol.set(key, fallbackItem);
  }

  return sortCatalogAssets(Array.from(bySymbol.values()));
}

/**
 * Normalizes `GET /api/assets` responses from both Flask `server.py` (`{ assets: ["EURUSD-OTC", ...] }`)
 * and full catalog endpoints (`{ ok: true, assets: AvailableAssetItem[] }`) into `AvailableAssetsResponse`.
 */
export function normalizeBackendAssetsPayload(raw: unknown): AvailableAssetsResponse {
  const rawObj =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  const rawList = Array.isArray(raw)
    ? raw
    : Array.isArray(rawObj?.assets)
      ? rawObj.assets
      : [];

  const seen = new Set<string>();
  const normalized: AvailableAssetItem[] = [];

  for (const entry of rawList) {
    if (typeof entry === 'string') {
      const cleanSymbol = entry.trim().toUpperCase();
      if (!cleanSymbol || seen.has(cleanSymbol)) continue;
      seen.add(cleanSymbol);

      const seed = ASSET_METADATA_BY_SYMBOL.get(cleanSymbol);
      const category = seed?.category ?? classifyAssetCategory(cleanSymbol);
      const volatility =
        seed?.baseVolatility ??
        (category === 'otc' ? 84 : category === 'crypto' ? 90 : category === 'stocks' ? 83 : 80);
      const payout = seed?.basePayout ?? (category === 'otc' ? 87 : 85);
      const popularity = seed?.basePopularity ?? 82;
      const { rating, score } = computeAssetCompositeScore({ volatility, payout, popularity });

      normalized.push({
        symbol: cleanSymbol,
        name: seed?.name ?? cleanSymbol,
        category,
        is_open: true,
        markets: seed ? [...seed.markets] : ['binary', 'digital'],
        active_id: seed?.activeId,
        volatility,
        payout,
        popularity,
        rating,
        score,
      });
      continue;
    }

    if (entry && typeof entry === 'object') {
      const obj = entry as Partial<AvailableAssetItem> & { asset?: string };
      const rawSymbol = typeof obj.symbol === 'string' ? obj.symbol : obj.asset;
      const cleanSymbol = typeof rawSymbol === 'string' ? rawSymbol.trim().toUpperCase() : '';
      if (!cleanSymbol || seen.has(cleanSymbol)) continue;
      seen.add(cleanSymbol);

      const seed = ASSET_METADATA_BY_SYMBOL.get(cleanSymbol);
      const markets = Array.isArray(obj.markets)
        ? obj.markets.filter((m): m is string => typeof m === 'string')
        : seed
          ? [...seed.markets]
          : ['binary', 'digital'];
      const category = obj.category ?? seed?.category ?? classifyAssetCategory(cleanSymbol, markets);
      const isOpen = typeof obj.is_open === 'boolean' ? obj.is_open : true;
      const volatility =
        typeof obj.volatility === 'number' && Number.isFinite(obj.volatility)
          ? obj.volatility
          : isOpen
            ? seed?.baseVolatility ?? 82
            : 0;
      const payout =
        typeof obj.payout === 'number' && Number.isFinite(obj.payout)
          ? obj.payout
          : seed?.basePayout ?? 86;
      const popularity =
        typeof obj.popularity === 'number' && Number.isFinite(obj.popularity)
          ? obj.popularity
          : seed?.basePopularity ?? 82;
      const computed = computeAssetCompositeScore({ volatility, payout, popularity });

      normalized.push({
        symbol: cleanSymbol,
        name: typeof obj.name === 'string' && obj.name.trim() ? obj.name : seed?.name ?? cleanSymbol,
        category,
        is_open: isOpen,
        markets,
        active_id: typeof obj.active_id === 'number' ? obj.active_id : seed?.activeId,
        volatility,
        payout,
        popularity,
        rating:
          typeof obj.rating === 'number' && Number.isFinite(obj.rating)
            ? obj.rating
            : computed.rating,
        score:
          typeof obj.score === 'number' && Number.isFinite(obj.score)
            ? obj.score
            : computed.score,
      });
    }
  }

  const sorted =
    rawList.length > 0 ? mergeOtcCatalogWithUniverse(normalized) : filterOtcAssets(normalized);
  const openCount = sorted.filter((a) => a.is_open).length;
  const okFlag = typeof rawObj?.ok === 'boolean' ? rawObj.ok : sorted.length > 0 || Array.isArray(rawObj?.assets);

  return {
    ok: okFlag,
    assets: sorted,
    top10: selectTop10VolatileBestRated(sorted, MAX_MONITOR_SLOTS),
    total_count: sorted.length,
    open_count: openCount,
    message: typeof rawObj?.message === 'string' ? rawObj.message : undefined,
  };
}

