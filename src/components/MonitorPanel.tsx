import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Bot,
  Code2,
  Flame,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  MAX_MONITOR_SLOTS,
  TIMEFRAME_OPTIONS,
  type AccountMode,
  type AssetCategory,
  type AutoTradeConfig,
  type AvailableAssetItem,
  type MarketType,
  type MonitorSlotConfig,
  type MonitorSlotStatus,
  type OperationMode,
  type QuadCodeScriptDefinition,
  type StrategyType,
} from '../types';
import { ASSET_CATEGORY_LABELS } from '../core/assetCatalog';
import { formatTimeframeShort, getExpirationMinutesForTimeframe } from '../core/strategy';

interface MonitorPanelProps {
  slots: MonitorSlotConfig[];
  slotStatuses: Record<string, MonitorSlotStatus>;
  availableAssets: AvailableAssetItem[];
  catalogSource: 'live_iq' | 'catalog';
  loadingAssets: boolean;
  autoTop10Enabled: boolean;
  selectedSlotId: string;
  scripts: QuadCodeScriptDefinition[];
  connected: boolean;
  monitoring: boolean;
  actionPending: boolean;
  accountMode: AccountMode;
  autoTradeConfig: AutoTradeConfig;
  stopReason: string | null;
  onUpdateAutoTrade: (patch: Partial<AutoTradeConfig>) => void;
  onToggleAutoTop10: (enabled: boolean) => void;
  onApplyTop10Now: () => void;
  onSelectSlot: (slotId: string) => void;
  onAddSlot: (symbol: string) => void;
  onReplaceSlotAsset: (slotId: string, symbol: string) => void;
  onRemoveSlot: (slotId: string) => void;
  onUpdateSlot: (slotId: string, patch: Partial<MonitorSlotConfig>) => void;
  onRefreshAssets: () => void;
  onOpenScripts: (scriptId?: string) => void;
  onStart: () => void;
  onStop: () => void;
}

const CATALOG_CATEGORY_ORDER: Array<'all' | AssetCategory> = [
  'all',
  'stocks',
  'otc',
  'forex',
  'crypto',
  'commodities',
  'indices',
];

export function MonitorPanel({
  slots,
  slotStatuses,
  availableAssets,
  catalogSource,
  loadingAssets,
  autoTop10Enabled,
  selectedSlotId,
  scripts,
  connected,
  monitoring,
  actionPending,
  accountMode,
  autoTradeConfig,
  stopReason,
  onUpdateAutoTrade,
  onToggleAutoTop10,
  onApplyTop10Now,
  onSelectSlot,
  onAddSlot,
  onReplaceSlotAsset,
  onRemoveSlot,
  onUpdateSlot,
  onRefreshAssets,
  onOpenScripts,
  onStart,
  onStop,
}: MonitorPanelProps) {
  const [newAssetInput, setNewAssetInput] = useState('');
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogCategory, setCatalogCategory] = useState<'all' | AssetCategory>('all');
  const [onlyOpenCatalog, setOnlyOpenCatalog] = useState(false);
  const [swapTargetSlotId, setSwapTargetSlotId] = useState<string | null>(null);

  const selectedSlot = slots.find((s) => s.id === selectedSlotId) ?? slots[0];
  const selectedIndex = Math.max(
    0,
    slots.findIndex((s) => s.id === selectedSlot?.id),
  );
  const swapTargetSlot = swapTargetSlotId
    ? slots.find((s) => s.id === swapTargetSlotId) ?? null
    : null;
  const swapTargetIndex = swapTargetSlot
    ? slots.findIndex((s) => s.id === swapTargetSlot.id)
    : -1;

  const enabledSlots = slots.filter((s) => s.enabled && s.asset.trim().length > 0);
  const scriptMap = new Map(scripts.map((sc) => [sc.id, sc]));
  const isAutoTrade = autoTradeConfig.operationMode === 'auto_trade';

  const catalogBySymbol = useMemo(() => {
    const map = new Map<string, AvailableAssetItem>();
    for (const item of availableAssets) {
      map.set(item.symbol.toUpperCase(), item);
    }
    return map;
  }, [availableAssets]);

  const activeSymbolsSet = useMemo(
    () => new Set(slots.map((s) => s.asset.trim().toUpperCase())),
    [slots],
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<'all' | AssetCategory, number> = {
      all: 0,
      stocks: 0,
      otc: 0,
      forex: 0,
      crypto: 0,
      commodities: 0,
      indices: 0,
      other: 0,
    };
    for (const item of availableAssets) {
      if (onlyOpenCatalog && !item.is_open) continue;
      counts.all += 1;
      counts[item.category] = (counts[item.category] ?? 0) + 1;
    }
    return counts;
  }, [availableAssets, onlyOpenCatalog]);

  // Complete list — ZERO truncation so every single stock/asset is selectable!
  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toUpperCase();
    return availableAssets.filter((item) => {
      if (onlyOpenCatalog && !item.is_open) return false;
      if (catalogCategory !== 'all' && item.category !== catalogCategory) return false;
      if (q) {
        const matchSymbol = item.symbol.toUpperCase().includes(q);
        const matchName = (item.name ?? '').toUpperCase().includes(q);
        if (!matchSymbol && !matchName) return false;
      }
      return true;
    });
  }, [availableAssets, catalogSearch, catalogCategory, onlyOpenCatalog]);

  const openAssetsCount = useMemo(
    () => availableAssets.filter((a) => a.is_open).length,
    [availableAssets],
  );

  const handleAddTypedAsset = () => {
    const clean = newAssetInput.trim().toUpperCase();
    if (!clean || monitoring) return;
    if (swapTargetSlot) {
      onReplaceSlotAsset(swapTargetSlot.id, clean);
      setSwapTargetSlotId(null);
      setNewAssetInput('');
      return;
    }
    if (slots.length >= MAX_MONITOR_SLOTS && selectedSlot) {
      onReplaceSlotAsset(selectedSlot.id, clean);
      setNewAssetInput('');
      return;
    }
    onAddSlot(clean);
    setNewAssetInput('');
  };

  const handlePickCatalogAsset = (symbol: string) => {
    if (monitoring) return;
    if (swapTargetSlot) {
      onReplaceSlotAsset(swapTargetSlot.id, symbol);
      setSwapTargetSlotId(null);
      return;
    }
    if (slots.length >= MAX_MONITOR_SLOTS && selectedSlot) {
      onReplaceSlotAsset(selectedSlot.id, symbol);
      return;
    }
    onAddSlot(symbol);
  };

  return (
    <section
      aria-labelledby="monitor-panel-title"
      className="bg-[#111722] border border-slate-800/90 rounded-xl p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
        <div>
          <h2 id="monitor-panel-title" className="text-base font-semibold text-slate-100">
            Monitor, Estratégias e Auto-Trade ({slots.length}/{MAX_MONITOR_SLOTS})
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Escolha livremente seus ativos · Leitura em tempo real · Disparo no fechamento da vela.
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onOpenScripts(selectedSlot?.scriptId)}
            data-testid="open-scripts-btn"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 text-xs font-semibold text-cyan-300 transition-colors cursor-pointer"
          >
            <Code2 className="w-3.5 h-3.5" aria-hidden="true" />
            Scripts
          </button>
        </div>
      </div>

      {/* Operation Mode & Risk Management */}
      <div className="mb-4 pb-4 border-b border-slate-800/80 space-y-3">
        <div>
          <span className="block text-xs font-medium text-slate-300 mb-1.5">
            Modo de Operação
          </span>
          <div
            role="group"
            aria-label="Selecionar modo de operação"
            className="grid grid-cols-1 sm:grid-cols-2 gap-2"
          >
            {(
              [
                {
                  id: 'signals_only' as OperationMode,
                  label: 'Apenas Sinais (Telegram)',
                  icon: Send,
                },
                {
                  id: 'auto_trade' as OperationMode,
                  label: 'Sinais + Auto-Trade',
                  icon: Bot,
                },
              ] as const
            ).map((opt) => {
              const active = autoTradeConfig.operationMode === opt.id;
              const Icon = opt.icon;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  disabled={monitoring}
                  data-testid={`op-mode-${opt.id}`}
                  onClick={() => onUpdateAutoTrade({ operationMode: opt.id })}
                  className={`inline-flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed ${
                    active
                      ? opt.id === 'auto_trade'
                        ? accountMode === 'REAL'
                          ? 'bg-rose-600/20 border-rose-500 text-rose-200'
                          : 'bg-amber-500/15 border-amber-500/70 text-amber-200'
                        : 'bg-blue-600/20 border-blue-500 text-blue-200'
                      : 'bg-[#0B1019] border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {isAutoTrade && (
          <div
            data-testid="auto-trade-risk-panel"
            className={`rounded-lg border p-3 space-y-3 ${
              accountMode === 'REAL'
                ? 'bg-rose-950/25 border-rose-500/40'
                : 'bg-[#0B1019] border-amber-500/30'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                Gerenciamento de Risco &amp; Ordem
              </span>
              <span
                className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded ${
                  accountMode === 'REAL'
                    ? 'bg-rose-500/25 text-rose-200'
                    : 'bg-blue-500/20 text-blue-300'
                }`}
              >
                {accountMode}
              </span>
            </div>

            {accountMode === 'REAL' && (
              <div className="rounded-md bg-rose-500/15 border border-rose-500/35 px-2.5 py-2 flex items-start gap-2 text-[11px] text-rose-200 leading-snug">
                <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  Auto-Trade em <strong>Conta REAL</strong>: ordens serão abertas automaticamente com dinheiro real.
                </span>
              </div>
            )}

            <div>
              <span className="block text-[11px] font-medium text-slate-400 mb-1">
                Modalidade
              </span>
              <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Modalidade da ordem">
                {(
                  [
                    { value: 'binary' as MarketType, label: 'Binária / Turbo' },
                    { value: 'digital' as MarketType, label: 'Digital' },
                  ] as const
                ).map((m) => {
                  const active = autoTradeConfig.marketType === m.value;
                  return (
                    <button
                      key={m.value}
                      type="button"
                      aria-pressed={active}
                      disabled={monitoring}
                      data-testid={`market-type-${m.value}`}
                      onClick={() => onUpdateAutoTrade({ marketType: m.value })}
                      className={`py-1.5 px-2 rounded-md border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-55 ${
                        active
                          ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                          : 'bg-[#111722] border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor="trade-amount"
                  className="block text-[11px] font-medium text-slate-400 mb-1"
                >
                  Valor da entrada ($)
                </label>
                <input
                  id="trade-amount"
                  data-testid="trade-amount-input"
                  type="number"
                  min={1}
                  step={0.5}
                  disabled={monitoring}
                  value={autoTradeConfig.amount}
                  onChange={(e) => {
                    const val = Number.parseFloat(e.target.value);
                    if (Number.isFinite(val) && val > 0) {
                      onUpdateAutoTrade({ amount: val });
                    }
                  }}
                  className="w-full rounded-md bg-[#111722] border border-slate-700 px-2.5 py-1.5 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-blue-500 disabled:opacity-60"
                />
              </div>

              <div>
                <span className="block text-[11px] font-medium text-slate-400 mb-1">
                  Expiração da ação
                </span>
                <div
                  data-testid="synced-expiration-display"
                  className="w-full rounded-md bg-[#111722] border border-blue-500/45 px-2.5 py-1.5 text-xs font-mono font-semibold text-blue-200 tabular-nums"
                >
                  {getExpirationMinutesForTimeframe(selectedSlot?.timeframe ?? 60)} min{' '}
                  <span className="text-[10px] font-normal text-slate-400">
                    (igual à vela {formatTimeframeShort(selectedSlot?.timeframe ?? 60)})
                  </span>
                </div>
              </div>
            </div>

            <p className="text-[10px] text-slate-400 font-mono leading-snug">
              Expiração sincronizada 1:1 com a vela de cada ativo: M1 → 1 min · M5 → 5 min · M15 → 15 min.
            </p>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor="stop-win"
                  className="block text-[11px] font-medium text-emerald-400/90 mb-1"
                >
                  Stop Win diário ($)
                </label>
                <input
                  id="stop-win"
                  data-testid="stop-win-input"
                  type="number"
                  min={1}
                  step={1}
                  disabled={monitoring}
                  value={autoTradeConfig.stopWin}
                  onChange={(e) => {
                    const val = Number.parseFloat(e.target.value);
                    if (Number.isFinite(val) && val > 0) {
                      onUpdateAutoTrade({ stopWin: val });
                    }
                  }}
                  className="w-full rounded-md bg-[#111722] border border-emerald-500/35 px-2.5 py-1.5 text-xs font-mono tabular-nums text-emerald-300 focus:outline-none focus:border-emerald-400 disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="stop-loss"
                  className="block text-[11px] font-medium text-rose-400/90 mb-1"
                >
                  Stop Loss diário ($)
                </label>
                <input
                  id="stop-loss"
                  data-testid="stop-loss-input"
                  type="number"
                  min={1}
                  step={1}
                  disabled={monitoring}
                  value={autoTradeConfig.stopLoss}
                  onChange={(e) => {
                    const val = Number.parseFloat(e.target.value);
                    if (Number.isFinite(val) && val > 0) {
                      onUpdateAutoTrade({ stopLoss: val });
                    }
                  }}
                  className="w-full rounded-md bg-[#111722] border border-rose-500/35 px-2.5 py-1.5 text-xs font-mono tabular-nums text-rose-300 focus:outline-none focus:border-rose-400 disabled:opacity-60"
                />
              </div>
            </div>
          </div>
        )}

        {stopReason && (
          <div
            role="alert"
            data-testid="stop-limit-alert"
            className="rounded-lg bg-amber-500/15 border border-amber-500/40 px-3 py-2 text-xs text-amber-200 leading-relaxed"
          >
            <strong>Pausa automática por risco:</strong> {stopReason}
          </div>
        )}
      </div>

      {/* Automatic Top 10 (Highest Volatility & Best Rated) + Full Catalog Browser */}
      <div className="mb-3 space-y-2.5">
        <div className="rounded-lg bg-gradient-to-r from-amber-500/10 via-blue-500/10 to-cyan-500/10 border border-amber-500/30 p-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Flame className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
              <span className="text-xs font-semibold text-amber-200 truncate">
                Top {MAX_MONITOR_SLOTS} Volatilidade + Avaliação
              </span>
            </div>
            <button
              type="button"
              disabled={monitoring || loadingAssets}
              onClick={onApplyTop10Now}
              data-testid="auto-top10-btn"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/45 text-[11px] font-semibold text-amber-200 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {loadingAssets ? (
                <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
              ) : (
                <Flame className="w-3 h-3" aria-hidden="true" />
              )}
              Carregar Top {MAX_MONITOR_SLOTS}
            </button>
          </div>

          <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoTop10Enabled}
              onChange={(e) => onToggleAutoTop10(e.target.checked)}
              data-testid="auto-top10-toggle"
              className="w-3.5 h-3.5 rounded accent-amber-500 cursor-pointer"
            />
            <span>
              Selecionar automaticamente os {MAX_MONITOR_SLOTS} ativos abertos mais voláteis e bem avaliados ao conectar
            </span>
          </label>
        </div>

        {/* Manual Ticker Input */}
        <div>
          <label
            htmlFor="new-asset-input"
            className="block text-xs font-medium text-slate-300 mb-1.5"
          >
            {swapTargetSlot
              ? `Trocar Opção #${swapTargetIndex + 1} (${swapTargetSlot.asset})`
              : slots.length >= MAX_MONITOR_SLOTS && selectedSlot
                ? `Trocar selecionado #${selectedIndex + 1} (${selectedSlot.asset}) ou digite`
                : `Adicionar ativo (${slots.length}/${MAX_MONITOR_SLOTS})`}
          </label>
          <div className="flex items-center gap-2">
            <input
              id="new-asset-input"
              data-testid="new-asset-input"
              type="text"
              value={newAssetInput}
              disabled={monitoring}
              onChange={(e) => setNewAssetInput(e.target.value.toUpperCase())}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddTypedAsset();
                }
              }}
              placeholder="Digite qualquer ativo (ex.: NVDA, PETR4, EURUSD-OTC)"
              className="flex-1 min-w-0 rounded-lg bg-[#0B1019] border border-slate-800 px-3 py-2 text-xs font-mono uppercase text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 disabled:opacity-55"
            />
            <button
              type="button"
              onClick={handleAddTypedAsset}
              disabled={monitoring || !newAssetInput.trim()}
              data-testid="add-slot-btn"
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-blue-500/50 bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {swapTargetSlot || slots.length >= MAX_MONITOR_SLOTS ? (
                <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              )}
              {swapTargetSlot || slots.length >= MAX_MONITOR_SLOTS ? 'Trocar' : 'Adicionar'}
            </button>
          </div>
        </div>

        {/* Full Asset Catalog (ALL Stocks, OTC, Forex, Crypto, Commodities, Indices — ZERO truncation) */}
        <div className="rounded-lg bg-[#0B1019] border border-slate-800/90 p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setCatalogOpen((prev) => !prev)}
              data-testid="toggle-iq-catalog-btn"
              className="text-xs font-semibold text-sky-300 hover:text-sky-200 cursor-pointer flex items-center gap-1.5 text-left"
            >
              <Search className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                {catalogOpen
                  ? 'Ocultar catálogo completo de ativos'
                  : catalogSource === 'live_iq'
                    ? `Catálogo IQ Option ao vivo (${availableAssets.length} ativos · ${openAssetsCount} abertos)`
                    : `Ver todos os ativos e ações (${availableAssets.length} ativos · ${openAssetsCount} abertos)`}
              </span>
            </button>
            <button
              type="button"
              onClick={onRefreshAssets}
              disabled={loadingAssets}
              aria-label="Atualizar lista completa de ativos"
              className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-slate-800 cursor-pointer disabled:opacity-40"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingAssets ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>

          {catalogOpen && (
            <div className="space-y-2 pt-2 border-t border-slate-800/80" data-testid="full-asset-catalog">
              {(swapTargetSlot || (slots.length >= MAX_MONITOR_SLOTS && selectedSlot)) && (
                <div
                  data-testid="catalog-swap-banner"
                  className="flex items-center justify-between gap-2 rounded-md bg-sky-500/15 border border-sky-500/35 px-2.5 py-1.5 text-[11px] text-sky-200"
                >
                  <span>
                    Clique em qualquer ativo para substituir{' '}
                    <strong>
                      #{swapTargetSlot ? swapTargetIndex + 1 : selectedIndex + 1} (
                      {swapTargetSlot ? swapTargetSlot.asset : selectedSlot?.asset})
                    </strong>
                  </span>
                  {swapTargetSlot && (
                    <button
                      type="button"
                      onClick={() => setSwapTargetSlotId(null)}
                      aria-label="Cancelar modo de troca"
                      className="text-sky-300 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}

              {/* Category Filter Tabs */}
              <div
                className="flex flex-wrap gap-1"
                role="tablist"
                aria-label="Filtrar catálogo por categoria"
              >
                {CATALOG_CATEGORY_ORDER.map((cat) => {
                  const active = catalogCategory === cat;
                  const count = categoryCounts[cat] ?? 0;
                  return (
                    <button
                      key={cat}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-testid={`catalog-tab-${cat}`}
                      onClick={() => setCatalogCategory(cat)}
                      className={`px-2 py-1 rounded-md text-[10px] font-semibold transition-colors cursor-pointer ${
                        active
                          ? 'bg-sky-500/25 border border-sky-400/60 text-sky-200'
                          : 'bg-[#111722] border border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                      }`}
                    >
                      {ASSET_CATEGORY_LABELS[cat]}{' '}
                      <span className="font-mono text-[9px] opacity-80">({count})</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  data-testid="catalog-search-input"
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  placeholder="Buscar ação, par, cripto ou nome..."
                  aria-label="Buscar ativo no catálogo completo"
                  className="flex-1 min-w-[140px] rounded-md bg-[#111722] border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                />
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    data-testid="catalog-only-open"
                    checked={onlyOpenCatalog}
                    onChange={(e) => setOnlyOpenCatalog(e.target.checked)}
                    className="w-3.5 h-3.5 rounded accent-emerald-500 cursor-pointer"
                  />
                  Apenas abertos
                </label>
              </div>

              <div className="flex items-center justify-between text-[10px] font-mono text-slate-500">
                <span data-testid="catalog-result-count">
                  Exibindo todos os {filteredCatalog.length} ativos encontrados
                </span>
                <span>Ordenado por Volatilidade + Avaliação</span>
              </div>

              {filteredCatalog.length === 0 ? (
                <p className="text-[11px] text-slate-500 py-3 text-center">
                  Nenhum ativo encontrado com esse filtro. Desmarque &ldquo;Apenas abertos&rdquo; ou limpe a busca.
                </p>
              ) : (
                <div
                  className="max-h-72 overflow-y-auto space-y-1 pr-0.5"
                  data-testid="catalog-items-list"
                >
                  {filteredCatalog.map((item) => {
                    const alreadyActive = activeSymbolsSet.has(item.symbol.toUpperCase());
                    return (
                      <button
                        key={item.symbol}
                        type="button"
                        disabled={monitoring}
                        data-testid={`catalog-item-${item.symbol}`}
                        onClick={() => handlePickCatalogAsset(item.symbol)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border text-left transition-colors cursor-pointer disabled:opacity-45 ${
                          alreadyActive
                            ? 'border-blue-500/45 bg-blue-500/10 hover:border-blue-400'
                            : 'border-slate-800 bg-[#111722] hover:border-sky-500/60'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[11px] font-semibold text-slate-100 truncate">
                              {item.symbol}
                            </span>
                            {alreadyActive && (
                              <span className="text-[9px] font-bold px-1 py-0.2 rounded bg-blue-500/25 text-blue-200 shrink-0">
                                NA GRADE
                              </span>
                            )}
                          </div>
                          {item.name && (
                            <p className="text-[10px] text-slate-400 truncate">{item.name}</p>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10px] tabular-nums">
                          {item.is_open && (
                            <>
                              <span
                                title="Volatilidade"
                                className="inline-flex items-center gap-0.5 text-amber-300"
                              >
                                <Flame className="w-2.5 h-2.5" aria-hidden="true" />
                                {Math.round(item.volatility)}
                              </span>
                              <span
                                title="Avaliação / Payout"
                                className="inline-flex items-center gap-0.5 text-cyan-300"
                              >
                                <Star className="w-2.5 h-2.5" aria-hidden="true" />
                                {Math.round(item.rating)}
                              </span>
                            </>
                          )}
                          <span
                            className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${
                              item.is_open
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {item.is_open ? 'ABERTO' : 'FECHADO'}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Multi-Asset Slots List */}
      <div className="space-y-1.5 max-h-64 overflow-y-auto pr-0.5 mb-4" data-testid="monitor-slots-list">
        {slots.length === 0 ? (
          <div
            data-testid="empty-slots-notice"
            className="rounded-lg border border-dashed border-slate-800 bg-[#0B1019] px-3 py-5 text-center"
          >
            <p className="text-xs font-medium text-slate-300">Nenhum ativo configurado</p>
            <p className="text-[11px] text-slate-500 mt-1">
              Clique em <strong>Carregar Top {MAX_MONITOR_SLOTS}</strong> ou escolha qualquer ação no catálogo acima.
            </p>
          </div>
        ) : (
          slots.map((slot, idx) => {
            const isSelected = slot.id === selectedSlot?.id;
            const isSwapTarget = slot.id === swapTargetSlotId;
            const live = slotStatuses[slot.id];
            const catalogEntry = catalogBySymbol.get(slot.asset.trim().toUpperCase());
            const isClosed =
              live?.market_open === false ||
              live?.market_status === 'CLOSED' ||
              (!live && catalogEntry !== undefined && !catalogEntry.is_open);
            const scriptDef = scriptMap.get(slot.scriptId);
            const stratTag =
              slot.strategy === 'quadcode_script'
                ? scriptDef?.shortName || 'Script Lua'
                : slot.strategy === 'sma100_macd_rsi'
                  ? 'SMA100+MACD+RSI'
                  : slot.strategy === 'consecutive_candles'
                    ? `Velas ${slot.consecutiveCandles}x`
                    : 'Backend';

            return (
              <div
                key={slot.id}
                data-testid={`slot-row-${idx + 1}`}
                className={`flex items-center gap-1.5 rounded-lg border px-2 py-2 transition-colors ${
                  isSwapTarget
                    ? 'bg-sky-950/40 border-sky-400'
                    : isSelected
                      ? 'bg-[#162033] border-blue-500/70'
                      : isClosed
                        ? 'bg-[#0B1019] border-rose-500/30 hover:border-rose-500/50'
                        : 'bg-[#0B1019] border-slate-800/90 hover:border-slate-700'
                }`}
              >
                <input
                  type="checkbox"
                  aria-label={`Habilitar monitoramento do ativo ${slot.asset}`}
                  checked={slot.enabled}
                  disabled={monitoring}
                  onChange={(e) => onUpdateSlot(slot.id, { enabled: e.target.checked })}
                  className="w-3.5 h-3.5 rounded accent-emerald-500 cursor-pointer disabled:opacity-50"
                />

                <button
                  type="button"
                  onClick={() => onSelectSlot(slot.id)}
                  className="flex-1 min-w-0 flex items-center justify-between gap-1.5 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-mono text-[10px] text-slate-500 shrink-0">#{idx + 1}</span>
                    <span
                      className={`font-mono text-xs font-semibold truncate ${
                        slot.enabled ? 'text-slate-100' : 'text-slate-500 line-through'
                      }`}
                    >
                      {slot.asset || 'SEM ATIVO'}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400 shrink-0">
                      {formatTimeframeShort(slot.timeframe)}
                    </span>
                    {isClosed ? (
                      <span className="font-mono text-[9px] font-bold px-1 py-0.5 rounded bg-rose-500/20 text-rose-300 shrink-0">
                        FECHADO
                      </span>
                    ) : catalogEntry ? (
                      <span
                        title={`Volatilidade ${Math.round(catalogEntry.volatility)} · Avaliação ${Math.round(catalogEntry.rating)} · Payout ${Math.round(catalogEntry.payout)}%`}
                        className="hidden sm:inline-flex items-center gap-1 font-mono text-[9px] px-1 py-0.5 rounded bg-amber-500/10 text-amber-300/90 shrink-0 tabular-nums"
                      >
                        V{Math.round(catalogEntry.volatility)}·★{Math.round(catalogEntry.rating)}
                      </span>
                    ) : null}
                  </div>
                  <span className="font-mono text-[10px] text-cyan-300/90 truncate max-w-[96px]">
                    {stratTag}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={monitoring}
                  onClick={() => {
                    onSelectSlot(slot.id);
                    setSwapTargetSlotId(slot.id);
                    setCatalogOpen(true);
                  }}
                  data-testid={`swap-slot-${idx + 1}`}
                  aria-label={`Trocar ativo ${slot.asset || idx + 1}`}
                  title="Trocar este ativo pelo catálogo completo"
                  className="p-1 rounded text-slate-400 hover:text-sky-300 hover:bg-sky-500/15 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  disabled={monitoring}
                  onClick={() => {
                    if (swapTargetSlotId === slot.id) setSwapTargetSlotId(null);
                    onRemoveSlot(slot.id);
                  }}
                  data-testid={`remove-slot-${idx + 1}`}
                  aria-label={`Remover ativo ${slot.asset || idx + 1}`}
                  className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* Selected Slot Editor */}
      {selectedSlot && (
        <div className="space-y-4 pt-4 border-t border-slate-800/80">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-200">
              Editando Opção #{selectedIndex + 1}
            </span>
            <span className="text-[11px] font-mono text-slate-400">
              {selectedSlot.enabled ? 'Habilitado' : 'Desativado'}
            </span>
          </div>

          <div>
            <label htmlFor="monitor-asset" className="block text-xs font-medium text-slate-300 mb-1.5">
              Código do Ativo
            </label>
            <input
              id="monitor-asset"
              type="text"
              value={selectedSlot.asset}
              onChange={(e) =>
                onUpdateSlot(selectedSlot.id, { asset: e.target.value.toUpperCase() })
              }
              disabled={monitoring}
              placeholder="Digite o símbolo exato na IQ Option"
              className="w-full rounded-lg bg-[#0B1019] border border-slate-800 px-3 py-2 text-sm font-mono uppercase text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 disabled:opacity-60"
            />
          </div>

          <div>
            <span className="block text-xs font-medium text-slate-300 mb-1.5">Timeframe</span>
            <div
              role="group"
              aria-label="Selecionar Timeframe"
              className="grid grid-cols-3 gap-2"
            >
              {TIMEFRAME_OPTIONS.map((tf) => {
                const active = selectedSlot.timeframe === tf.value;
                return (
                  <button
                    key={tf.value}
                    type="button"
                    aria-pressed={active}
                    disabled={monitoring}
                    onClick={() => onUpdateSlot(selectedSlot.id, { timeframe: tf.value })}
                    className={`py-2 px-2.5 rounded-lg border text-xs font-mono font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed ${
                      active
                        ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                        : 'bg-[#0B1019] border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                    }`}
                  >
                    {tf.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-3">
            <label
              htmlFor="monitor-strategy"
              className="block text-xs font-medium text-slate-300"
            >
              Estratégia de Sinal
            </label>
            <select
              id="monitor-strategy"
              value={selectedSlot.strategy}
              disabled={monitoring}
              onChange={(e) =>
                onUpdateSlot(selectedSlot.id, { strategy: e.target.value as StrategyType })
              }
              className="w-full rounded-lg bg-[#0B1019] border border-slate-800 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 disabled:opacity-60"
            >
              <option value="quadcode_script">Script QuadCode Lua (Automático CALL / PUT)</option>
              <option value="sma100_macd_rsi">SMA 100 + MACD + RSI (Tendência &amp; Momento)</option>
              <option value="consecutive_candles">Velas Consecutivas</option>
              <option value="custom_backend">Personalizada (Backend)</option>
            </select>

            {selectedSlot.strategy === 'quadcode_script' ? (
              <div className="rounded-lg bg-[#0B1019] border border-slate-800 p-3 space-y-2.5">
                <label htmlFor="monitor-script-select" className="block text-xs font-medium text-slate-300">
                  Script QuadCode ativo nesta opção
                </label>
                <select
                  id="monitor-script-select"
                  value={selectedSlot.scriptId}
                  disabled={monitoring}
                  onChange={(e) => onUpdateSlot(selectedSlot.id, { scriptId: e.target.value })}
                  className="w-full rounded-lg bg-[#111722] border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500 disabled:opacity-60"
                >
                  {scripts.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      {sc.name}
                    </option>
                  ))}
                </select>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-400">
                    Avaliação estrita em velas fechadas · dispara no fechamento da vela via{' '}
                    <span className="font-mono text-cyan-300">plot_shape</span>.
                  </span>
                  <button
                    type="button"
                    onClick={() => onOpenScripts(selectedSlot.scriptId)}
                    className="font-semibold text-cyan-400 hover:text-cyan-300 whitespace-nowrap cursor-pointer"
                  >
                    Editar / Testar
                  </button>
                </div>
              </div>
            ) : selectedSlot.strategy === 'sma100_macd_rsi' ? (
              <p className="text-[11px] text-slate-400 rounded-lg bg-[#0B1019] border border-slate-800 p-3 leading-relaxed">
                <strong className="text-amber-300">SMA 100 + MACD (12,26,9) + RSI (14):</strong>{' '}
                filtro anti-sinal falso: exige vela na direção da operação, inclinação favorável da SMA 100, impulso novo no histograma MACD e RSI entre 52–68 (<span className="text-emerald-400 font-semibold">CALL</span>) ou 32–48 (<span className="text-rose-400 font-semibold">PUT</span>), no fechamento completo da vela.
              </p>
            ) : selectedSlot.strategy === 'consecutive_candles' ? (
              <div className="rounded-lg bg-[#0B1019] border border-slate-800 p-3 space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <label
                    htmlFor="consecutive-count"
                    className="text-xs font-medium text-slate-300"
                  >
                    Número de velas consecutivas
                  </label>
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Diminuir número de velas consecutivas"
                      disabled={monitoring || selectedSlot.consecutiveCandles <= 2}
                      onClick={() =>
                        onUpdateSlot(selectedSlot.id, {
                          consecutiveCandles: Math.max(2, selectedSlot.consecutiveCandles - 1),
                        })
                      }
                      className="w-7 h-7 rounded-md bg-[#111722] border border-slate-700 text-slate-200 hover:bg-slate-800 text-sm font-mono cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      −
                    </button>
                    <input
                      id="consecutive-count"
                      type="number"
                      min={2}
                      max={10}
                      step={1}
                      disabled={monitoring}
                      value={selectedSlot.consecutiveCandles}
                      onChange={(e) => {
                        const parsed = Number.parseInt(e.target.value, 10);
                        if (!Number.isNaN(parsed)) {
                          onUpdateSlot(selectedSlot.id, {
                            consecutiveCandles: Math.max(2, Math.min(10, parsed)),
                          });
                        }
                      }}
                      className="w-12 h-7 rounded-md bg-[#111722] border border-slate-700 px-1.5 text-center text-sm font-mono tabular-nums text-slate-100 focus:outline-none focus:border-blue-500 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      aria-label="Aumentar número de velas consecutivas"
                      disabled={monitoring || selectedSlot.consecutiveCandles >= 10}
                      onClick={() =>
                        onUpdateSlot(selectedSlot.id, {
                          consecutiveCandles: Math.min(10, selectedSlot.consecutiveCandles + 1),
                        })
                      }
                      className="w-7 h-7 rounded-md bg-[#111722] border border-slate-700 text-slate-200 hover:bg-slate-800 text-sm font-mono cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      +
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Gatilho de reversão (no fechamento da vela): {selectedSlot.consecutiveCandles} velas fechadas de alta seguidas geram{' '}
                  <span className="text-rose-400 font-semibold">PUT</span>;{' '}
                  {selectedSlot.consecutiveCandles} velas fechadas de baixa seguidas geram{' '}
                  <span className="text-emerald-400 font-semibold">CALL</span>.
                </p>
              </div>
            ) : (
              <p className="text-[11px] text-slate-400 rounded-lg bg-[#0B1019] border border-slate-800 p-3 leading-relaxed">
                A lógica de geração de sinais será controlada pelas regras configuradas no backend em{' '}
                <span className="font-mono text-slate-300">/api/monitor/start</span>.
              </p>
            )}
          </div>
        </div>
      )}

      <div className="pt-4 mt-4 border-t border-slate-800/80 grid grid-cols-1 sm:grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onStart}
          disabled={!connected || monitoring || actionPending || enabledSlots.length === 0}
          data-testid="start-monitor-btn"
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-2.5 text-xs sm:text-[13px] font-semibold text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {actionPending && !monitoring ? (
            <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
          ) : (
            <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>
            Iniciar ({enabledSlots.length} {enabledSlots.length === 1 ? 'ativo' : 'ativos'})
          </span>
        </button>

        <button
          type="button"
          onClick={onStop}
          disabled={!monitoring || actionPending}
          data-testid="stop-monitor-btn"
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 px-3 py-2.5 text-xs sm:text-[13px] font-semibold text-amber-300 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
        >
          {actionPending && monitoring ? (
            <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
          ) : (
            <Pause className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>Pausar Monitoramento</span>
        </button>
      </div>

      {!connected && (
        <p className="text-[11px] text-slate-500 mt-2.5">
          Conecte-se primeiro no painel acima para liberar o monitoramento em tempo real.
        </p>
      )}
    </section>
  );
}
