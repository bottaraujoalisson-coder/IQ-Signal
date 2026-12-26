import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Bot,
  Code2,
  Flame,
  Layers,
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
  type AutoTradeConfig,
  type AvailableAssetItem,
  type MarketType,
  type MonitorSlotConfig,
  type MonitorSlotStatus,
  type OperationMode,
  type QuadCodeScriptDefinition,
  type StrategyType,
} from '../types';
import { ensureOtcSymbol, isOtcAsset } from '../core/assetCatalog';
import { formatTimeframeShort, getExpirationMinutesForTimeframe } from '../core/strategy';

interface MonitorPanelProps {
  slots: MonitorSlotConfig[];
  maxSlots?: number;
  slotStatuses: Record<string, MonitorSlotStatus>;
  availableAssets: AvailableAssetItem[];
  catalogSource: 'live_iq' | 'catalog';
  loadingAssets: boolean;
  autoTop10Enabled: boolean;
  selectedSlotId: string;
  scripts: QuadCodeScriptDefinition[];
  globalTimeframe: number;
  globalStrategy: StrategyType;
  globalScriptId: string;
  globalConsecutiveCandles: number;
  connected: boolean;
  monitoring: boolean;
  actionPending: boolean;
  accountMode: AccountMode;
  autoTradeConfig: AutoTradeConfig;
  stopReason: string | null;
  onUpdateGlobalSettings: (patch: {
    timeframe?: number;
    strategy?: StrategyType;
    scriptId?: string;
    consecutiveCandles?: number;
  }) => void;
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

export function MonitorPanel({
  slots,
  maxSlots = MAX_MONITOR_SLOTS,
  slotStatuses,
  availableAssets,
  catalogSource,
  loadingAssets,
  autoTop10Enabled,
  selectedSlotId,
  scripts,
  globalTimeframe,
  globalStrategy,
  globalScriptId,
  globalConsecutiveCandles,
  connected,
  monitoring,
  actionPending,
  accountMode,
  autoTradeConfig,
  stopReason,
  onUpdateGlobalSettings,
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
  const [onlyOpenCatalog, setOnlyOpenCatalog] = useState(false);
  const [swapTargetSlotId, setSwapTargetSlotId] = useState<string | null>(null);
  const [slotFeedback, setSlotFeedback] = useState<{
    type: 'success' | 'warning';
    message: string;
  } | null>(null);
  const slotsListRef = useRef<HTMLDivElement | null>(null);
  const prevSlotsCountRef = useRef<number>(slots.length);
  const effectiveMaxSlots = Math.max(MAX_MONITOR_SLOTS, maxSlots);

  // Auto-scroll the active slots list whenever a new asset is appended so #16..#20 are immediately visible
  useEffect(() => {
    if (slots.length > prevSlotsCountRef.current && slotsListRef.current) {
      slotsListRef.current.scrollTop = slotsListRef.current.scrollHeight;
    }
    prevSlotsCountRef.current = slots.length;
  }, [slots.length]);

  // Clear swapTargetSlotId automatically if the target slot is deleted
  useEffect(() => {
    if (swapTargetSlotId && !slots.some((s) => s.id === swapTargetSlotId)) {
      setSwapTargetSlotId(null);
    }
  }, [swapTargetSlotId, slots]);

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
  const isAutoTrade = autoTradeConfig.operationMode === 'auto_trade';

  const otcAvailableAssets = useMemo(
    () => availableAssets.filter((item) => isOtcAsset(item)),
    [availableAssets],
  );

  const catalogBySymbol = useMemo(() => {
    const map = new Map<string, AvailableAssetItem>();
    for (const item of otcAvailableAssets) {
      map.set(item.symbol.toUpperCase(), item);
    }
    return map;
  }, [otcAvailableAssets]);

  const rankBySymbol = useMemo(() => {
    const map = new Map<string, { rank: number; item: AvailableAssetItem }>();
    otcAvailableAssets.forEach((item, index) => {
      map.set(item.symbol.toUpperCase(), { rank: index + 1, item });
    });
    return map;
  }, [otcAvailableAssets]);

  const activeSymbolsSet = useMemo(
    () => new Set(slots.map((s) => s.asset.trim().toUpperCase())),
    [slots],
  );

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toUpperCase();
    return otcAvailableAssets.filter((item) => {
      if (onlyOpenCatalog && !item.is_open) return false;
      if (q) {
        const matchSymbol = item.symbol.toUpperCase().includes(q);
        const matchName = (item.name ?? '').toUpperCase().includes(q);
        if (!matchSymbol && !matchName) return false;
      }
      return true;
    });
  }, [otcAvailableAssets, catalogSearch, onlyOpenCatalog]);

  const openAssetsCount = useMemo(
    () => otcAvailableAssets.filter((a) => a.is_open).length,
    [otcAvailableAssets],
  );

  const handleAddTypedAsset = () => {
    if (!newAssetInput.trim() || monitoring) return;
    const clean = ensureOtcSymbol(newAssetInput);
    if (!clean) {
      setSlotFeedback({
        type: 'warning',
        message: 'Código inválido. Informe um ativo OTC (ex.: EURUSD-OTC).',
      });
      return;
    }
    if (swapTargetSlot) {
      onReplaceSlotAsset(swapTargetSlot.id, clean);
      setSlotFeedback({
        type: 'success',
        message: `Slot #${swapTargetIndex + 1} trocado para ${clean}.`,
      });
      setSwapTargetSlotId(null);
      setNewAssetInput('');
      return;
    }
    if (slots.length >= effectiveMaxSlots && selectedSlot) {
      onReplaceSlotAsset(selectedSlot.id, clean);
      setSlotFeedback({
        type: 'success',
        message: `Limite (${effectiveMaxSlots}) atingido — #${selectedIndex + 1} trocado para ${clean}.`,
      });
      setNewAssetInput('');
      return;
    }
    if (activeSymbolsSet.has(clean)) {
      const existing = slots.find((s) => s.asset.trim().toUpperCase() === clean);
      if (existing) onSelectSlot(existing.id);
      setSlotFeedback({
        type: 'warning',
        message: `${clean} já está na grade (${slots.length}/${effectiveMaxSlots}).`,
      });
      setNewAssetInput('');
      return;
    }
    onAddSlot(clean);
    setSlotFeedback({
      type: 'success',
      message: `${clean} adicionado (${Math.min(effectiveMaxSlots, slots.length + 1)}/${effectiveMaxSlots}).`,
    });
    setNewAssetInput('');
  };

  const handlePickCatalogAsset = (symbol: string) => {
    if (monitoring) return;
    const clean = symbol.trim().replace(/\s+/g, ' ').toUpperCase();
    if (swapTargetSlot) {
      onReplaceSlotAsset(swapTargetSlot.id, clean);
      setSlotFeedback({
        type: 'success',
        message: `Slot #${swapTargetIndex + 1} trocado para ${clean}.`,
      });
      setSwapTargetSlotId(null);
      return;
    }
    if (slots.length >= effectiveMaxSlots && selectedSlot) {
      onReplaceSlotAsset(selectedSlot.id, clean);
      setSlotFeedback({
        type: 'success',
        message: `Limite (${effectiveMaxSlots}) atingido — #${selectedIndex + 1} trocado para ${clean}.`,
      });
      return;
    }
    if (activeSymbolsSet.has(clean)) {
      const existing = slots.find((s) => s.asset.trim().toUpperCase() === clean);
      if (existing) onSelectSlot(existing.id);
      setSlotFeedback({
        type: 'warning',
        message: `${clean} já está na grade (${slots.length}/${effectiveMaxSlots}).`,
      });
      return;
    }
    onAddSlot(clean);
    setSlotFeedback({
      type: 'success',
      message: `${clean} adicionado (${Math.min(effectiveMaxSlots, slots.length + 1)}/${effectiveMaxSlots}).`,
    });
  };

  return (
    <section
      aria-labelledby="monitor-panel-title"
      className="bg-[#101520] border border-slate-800/80 rounded-2xl p-4 sm:p-5 space-y-4"
    >
      {/* Header + Primary Start/Stop CTA */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <h2 id="monitor-panel-title" className="text-base font-bold text-slate-100">
            Estratégia &amp; Ativos ({slots.length}/{effectiveMaxSlots})
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Script e tempo padronizados em todos os ativos simultaneamente.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onOpenScripts(globalScriptId)}
          data-testid="open-scripts-btn"
          className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-blue-500/40 bg-blue-500/15 hover:bg-blue-500/25 text-xs font-semibold text-blue-300 transition-colors cursor-pointer"
        >
          <Code2 className="w-4 h-4" aria-hidden="true" />
          Editor JS
        </button>
      </div>

      {/* Primary Start / Stop Action (thumb-accessible) */}
      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={onStart}
          disabled={!connected || monitoring || actionPending || enabledSlots.length === 0}
          data-testid="start-monitor-btn"
          className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2.5 text-sm font-bold text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {actionPending && !monitoring ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <Play className="w-4 h-4 fill-current" aria-hidden="true" />
          )}
          <span>Iniciar ({enabledSlots.length})</span>
        </button>

        <button
          type="button"
          onClick={onStop}
          disabled={!monitoring || actionPending}
          data-testid="stop-monitor-btn"
          className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-rose-500/45 bg-rose-500/15 hover:bg-rose-500/25 px-4 py-2.5 text-sm font-bold text-rose-200 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {actionPending && monitoring ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <Pause className="w-4 h-4" aria-hidden="true" />
          )}
          <span>Parar</span>
        </button>
      </div>

      {/* GLOBAL STANDARDIZED TIMEFRAME & SCRIPT (Applies to ALL slots simultaneously) */}
      <div
        data-testid="global-standard-panel"
        className="rounded-2xl bg-[#070A10] border border-blue-500/30 p-3.5 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-300">
            <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Padrão Global (Todos os {slots.length} Ativos)
          </span>
          <span className="font-mono text-[10px] text-slate-400 whitespace-nowrap shrink-0">
            Aplicação imediata
          </span>
        </div>

        {/* Global Timeframe */}
        <div>
          <span className="block text-[11px] font-medium text-slate-400 mb-1.5">
            Tempo Gráfico (Timeframe)
          </span>
          <div
            role="group"
            aria-label="Selecionar Timeframe Global"
            className="grid grid-cols-3 gap-2"
          >
            {TIMEFRAME_OPTIONS.map((tf) => {
              const active = globalTimeframe === tf.value;
              return (
                <button
                  key={tf.value}
                  type="button"
                  aria-pressed={active}
                  disabled={monitoring}
                  data-testid={`global-tf-${tf.value}`}
                  onClick={() => onUpdateGlobalSettings({ timeframe: tf.value })}
                  className={`min-h-[44px] py-2 px-2 rounded-xl border text-xs font-mono font-bold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    active
                      ? 'bg-blue-600 border-blue-500 text-white'
                      : 'bg-[#101520] border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  {tf.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Global Strategy */}
        <div className="space-y-2.5">
          <div>
            <label
              htmlFor="monitor-strategy"
              className="block text-[11px] font-medium text-slate-400 mb-1"
            >
              Estratégia Global
            </label>
            <select
              id="monitor-strategy"
              data-testid="global-strategy-select"
              value={globalStrategy}
              disabled={monitoring}
              onChange={(e) =>
                onUpdateGlobalSettings({ strategy: e.target.value as StrategyType })
              }
              className="w-full min-h-[44px] rounded-xl bg-[#101520] border border-slate-800 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-blue-500 disabled:opacity-60"
            >
              <option value="quadcode_script">Script JavaScript (Personalizável · Client-side)</option>
              <option value="sma100_macd_rsi">SMA 100 + MACD + RSI (Client-side)</option>
              <option value="consecutive_candles">Velas Consecutivas (Client-side)</option>
              <option value="custom_backend">Score Pro V5 (Backend Python)</option>
              <option value="consecutive_3">Velas Consecutivas 3x (Backend Python)</option>
            </select>
          </div>

          {globalStrategy === 'quadcode_script' ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="monitor-script-select" className="text-[11px] font-medium text-slate-400">
                  Script JavaScript aplicado em todas as ações
                </label>
                <button
                  type="button"
                  onClick={() => onOpenScripts(globalScriptId)}
                  className="text-[11px] font-semibold text-blue-400 hover:text-blue-300 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Editar / Novo JS
                </button>
              </div>
              <select
                id="monitor-script-select"
                data-testid="global-script-select"
                value={globalScriptId}
                disabled={monitoring}
                onChange={(e) => onUpdateGlobalSettings({ scriptId: e.target.value })}
                className="w-full min-h-[44px] rounded-xl bg-[#101520] border border-slate-700 px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-blue-500 disabled:opacity-60"
              >
                {scripts.map((sc) => (
                  <option key={sc.id} value={sc.id}>
                    {sc.name}
                  </option>
                ))}
              </select>
            </div>
          ) : globalStrategy === 'consecutive_candles' ? (
            <div className="flex items-center justify-between gap-3 rounded-xl bg-[#101520] border border-slate-800 p-2.5">
              <label htmlFor="consecutive-count" className="text-xs font-medium text-slate-300">
                Velas consecutivas
              </label>
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Diminuir número de velas consecutivas"
                  disabled={monitoring || globalConsecutiveCandles <= 2}
                  onClick={() =>
                    onUpdateGlobalSettings({
                      consecutiveCandles: Math.max(2, globalConsecutiveCandles - 1),
                    })
                  }
                  className="min-w-[40px] min-h-[40px] rounded-lg bg-[#070A10] border border-slate-700 text-slate-200 hover:bg-slate-800 text-sm font-mono cursor-pointer disabled:opacity-40"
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
                  value={globalConsecutiveCandles}
                  onChange={(e) => {
                    const parsed = Number.parseInt(e.target.value, 10);
                    if (!Number.isNaN(parsed)) {
                      onUpdateGlobalSettings({
                        consecutiveCandles: Math.max(2, Math.min(10, parsed)),
                      });
                    }
                  }}
                  className="w-12 h-[40px] rounded-lg bg-[#070A10] border border-slate-700 px-1.5 text-center text-sm font-mono tabular-nums text-slate-100 focus:outline-none focus:border-blue-500 disabled:opacity-60"
                />
                <button
                  type="button"
                  aria-label="Aumentar número de velas consecutivas"
                  disabled={monitoring || globalConsecutiveCandles >= 10}
                  onClick={() =>
                    onUpdateGlobalSettings({
                      consecutiveCandles: Math.min(10, globalConsecutiveCandles + 1),
                    })
                  }
                  className="min-w-[40px] min-h-[40px] rounded-lg bg-[#070A10] border border-slate-700 text-slate-200 hover:bg-slate-800 text-sm font-mono cursor-pointer disabled:opacity-40"
                >
                  +
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Operation Mode & Risk Management */}
      <div className="space-y-3">
        <div
          role="group"
          aria-label="Selecionar modo de operação"
          className="grid grid-cols-2 gap-2"
        >
          {(
            [
              {
                id: 'signals_only' as OperationMode,
                label: 'Apenas Sinais',
                icon: Send,
              },
              {
                id: 'auto_trade' as OperationMode,
                label: 'Auto-Trade',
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
                className={`min-h-[44px] inline-flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl border text-xs font-bold transition-colors cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed ${
                  active
                    ? opt.id === 'auto_trade'
                      ? accountMode === 'REAL'
                        ? 'bg-rose-600/20 border-rose-500 text-rose-200'
                        : 'bg-amber-500/15 border-amber-500/70 text-amber-200'
                      : 'bg-blue-600/20 border-blue-500 text-blue-200'
                    : 'bg-[#070A10] border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{opt.label}</span>
              </button>
            );
          })}
        </div>

        {isAutoTrade && (
          <div
            data-testid="auto-trade-risk-panel"
            className={`rounded-2xl border p-3.5 space-y-3 ${
              accountMode === 'REAL'
                ? 'bg-rose-950/25 border-rose-500/40'
                : 'bg-[#070A10] border-amber-500/30'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-300">
                <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                Risco &amp; Ordem
              </span>
              <span
                className={`font-mono text-[10px] font-bold px-2 py-0.5 rounded-md ${
                  accountMode === 'REAL'
                    ? 'bg-rose-500/25 text-rose-200'
                    : 'bg-blue-500/20 text-blue-300'
                }`}
              >
                {accountMode}
              </span>
            </div>

            {accountMode === 'REAL' && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-500/35 px-2.5 py-2 flex items-start gap-2 text-[11px] text-rose-200 leading-snug">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
                <span>Ordens automáticas em <strong>Conta REAL</strong> (dinheiro real).</span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Modalidade da ordem">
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
                    className={`min-h-[40px] py-1.5 px-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-55 ${
                      active
                        ? 'bg-blue-600/20 border-blue-500 text-blue-200'
                        : 'bg-[#101520] border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="trade-amount" className="block text-[11px] font-medium text-slate-400 mb-1">
                  Entrada ($)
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
                  className="w-full min-h-[44px] rounded-xl bg-[#101520] border border-slate-700 px-3 py-2 text-sm font-mono tabular-nums text-slate-100 focus:outline-none focus:border-blue-500 disabled:opacity-60"
                />
              </div>

              <div>
                <span className="block text-[11px] font-medium text-slate-400 mb-1">
                  Expiração (1:1)
                </span>
                <div
                  data-testid="synced-expiration-display"
                  className="w-full min-h-[44px] flex items-center rounded-xl bg-[#101520] border border-blue-500/40 px-3 py-2 text-xs font-mono font-semibold text-blue-200 tabular-nums"
                >
                  {getExpirationMinutesForTimeframe(globalTimeframe)} min ({formatTimeframeShort(globalTimeframe)})
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="stop-win" className="block text-[11px] font-medium text-emerald-400/90 mb-1">
                  Stop Win ($)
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
                  className="w-full min-h-[44px] rounded-xl bg-[#101520] border border-emerald-500/35 px-3 py-2 text-sm font-mono tabular-nums text-emerald-300 focus:outline-none focus:border-emerald-400 disabled:opacity-60"
                />
              </div>

              <div>
                <label htmlFor="stop-loss" className="block text-[11px] font-medium text-rose-400/90 mb-1">
                  Stop Loss ($)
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
                  className="w-full min-h-[44px] rounded-xl bg-[#101520] border border-rose-500/35 px-3 py-2 text-sm font-mono tabular-nums text-rose-300 focus:outline-none focus:border-rose-400 disabled:opacity-60"
                />
              </div>
            </div>
          </div>
        )}

        {stopReason && (
          <div
            role="alert"
            data-testid="stop-limit-alert"
            className="rounded-xl bg-amber-500/15 border border-amber-500/40 px-3 py-2 text-xs text-amber-200 leading-relaxed"
          >
            <strong>Pausa por risco:</strong> {stopReason}
          </div>
        )}
      </div>

      {/* Top 20 OTC Auto-Selection & Asset Picker */}
      <div className="space-y-2.5 pt-3 border-t border-slate-800/80">
        <div className="rounded-xl bg-[#070A10] border border-amber-500/30 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Flame className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
              <span className="text-xs font-bold text-amber-200 truncate">
                Top {effectiveMaxSlots} OTC · Ranking Automático
              </span>
            </div>
            <button
              type="button"
              disabled={monitoring || loadingAssets}
              onClick={onApplyTop10Now}
              data-testid="auto-top10-btn"
              className="min-h-[38px] inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/45 text-xs font-bold text-amber-200 transition-colors cursor-pointer disabled:opacity-45 shrink-0"
            >
              {loadingAssets ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Flame className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              Top {effectiveMaxSlots} OTC
            </button>
          </div>

          <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoTop10Enabled}
              onChange={(e) => onToggleAutoTop10(e.target.checked)}
              data-testid="auto-top10-toggle"
              className="w-4 h-4 rounded accent-amber-500 cursor-pointer shrink-0"
            />
            <span>
              Selecionar automaticamente os {effectiveMaxSlots} melhores OTC por volatilidade e avaliação
            </span>
          </label>
        </div>

        {/* Manual Asset Input */}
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
            placeholder={
              swapTargetSlot
                ? `Trocar #${swapTargetIndex + 1} (${swapTargetSlot.asset})`
                : 'Digitar ativo OTC (ex.: EURUSD-OTC)'
            }
            aria-label="Adicionar ou trocar ativo OTC pelo código"
            className="flex-1 min-w-0 min-h-[44px] rounded-xl bg-[#070A10] border border-slate-800 px-3 py-2 text-xs font-mono uppercase text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500 disabled:opacity-55"
          />
          <button
            type="button"
            onClick={handleAddTypedAsset}
            disabled={monitoring || !newAssetInput.trim()}
            data-testid="add-slot-btn"
            className="min-h-[44px] inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-bold text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
          >
            {swapTargetSlot || slots.length >= effectiveMaxSlots ? (
              <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
            {swapTargetSlot || slots.length >= effectiveMaxSlots ? 'Trocar' : 'Adicionar'}
          </button>
        </div>

        {slotFeedback && (
          <div
            data-testid="slot-action-feedback"
            className={`rounded-xl border px-3 py-1.5 text-[11px] flex items-center justify-between gap-2 ${
              slotFeedback.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                : 'bg-amber-500/10 border-amber-500/35 text-amber-200'
            }`}
          >
            <span className="truncate">{slotFeedback.message}</span>
            <button
              type="button"
              onClick={() => setSlotFeedback(null)}
              aria-label="Fechar aviso"
              className="opacity-70 hover:opacity-100 cursor-pointer shrink-0 p-0.5"
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Full Catalog Drawer */}
        <div className="rounded-xl bg-[#070A10] border border-slate-800/90 p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() =>
                setCatalogOpen((prev) => {
                  const next = !prev;
                  if (!next) setSwapTargetSlotId(null);
                  return next;
                })
              }
              data-testid="toggle-iq-catalog-btn"
              className="min-h-[38px] text-xs font-semibold text-blue-400 hover:text-blue-300 cursor-pointer flex items-center gap-1.5 text-left"
            >
              <Search className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                {catalogOpen
                  ? 'Ocultar catálogo OTC'
                  : `${catalogSource === 'live_iq' ? 'Catálogo OTC IQ' : 'Catálogo OTC'} (${otcAvailableAssets.length} · ${openAssetsCount} abertos)`}
              </span>
            </button>
            <button
              type="button"
              onClick={onRefreshAssets}
              disabled={loadingAssets}
              aria-label="Atualizar ranking automático de ativos OTC"
              className="min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-800 cursor-pointer disabled:opacity-40"
            >
              <RefreshCw
                className={`w-4 h-4 ${loadingAssets ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>

          {catalogOpen && (
            <div className="space-y-2 pt-2 border-t border-slate-800/80" data-testid="full-asset-catalog">
              {swapTargetSlot || (slots.length >= effectiveMaxSlots && selectedSlot) ? (
                <div
                  data-testid="catalog-swap-banner"
                  className="flex items-center justify-between gap-2 rounded-lg bg-blue-500/15 border border-blue-500/35 px-2.5 py-1.5 text-[11px] text-blue-200"
                >
                  <span>
                    Substituindo{' '}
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
                      className="text-blue-300 hover:text-white cursor-pointer p-1"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              ) : (
                <div
                  data-testid="catalog-add-banner"
                  className="flex items-center justify-between gap-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1.5 text-[11px] text-emerald-200"
                >
                  <span>
                    Toque em qualquer ativo OTC para <strong>adicionar</strong> à grade
                  </span>
                  <span className="font-mono font-bold tabular-nums shrink-0">
                    {slots.length}/{effectiveMaxSlots}
                  </span>
                </div>
              )}

              <div
                data-testid="otc-ranking-header"
                className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg bg-[#101520] border border-slate-800/90 px-2.5 py-1.5 text-[10px] text-slate-300"
              >
                <span className="font-semibold text-amber-300">
                  Somente OTC · Ranking Automático
                </span>
                <span className="font-mono text-slate-400">
                  Volatilidade + Avaliação
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  data-testid="catalog-search-input"
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  placeholder="Buscar ativo OTC..."
                  aria-label="Buscar ativo OTC no catálogo"
                  className="flex-1 min-w-[140px] min-h-[40px] rounded-lg bg-[#101520] border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer select-none min-h-[40px]">
                  <input
                    type="checkbox"
                    data-testid="catalog-only-open"
                    checked={onlyOpenCatalog}
                    onChange={(e) => setOnlyOpenCatalog(e.target.checked)}
                    className="w-4 h-4 rounded accent-emerald-500 cursor-pointer"
                  />
                  Abertos
                </label>
              </div>

              <div className="max-h-64 overflow-y-auto space-y-1.5 pr-0.5" data-testid="catalog-items-list">
                {filteredCatalog.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4 text-center">Nenhum ativo OTC encontrado.</p>
                ) : (
                  filteredCatalog.map((item) => {
                    const cleanSym = item.symbol.toUpperCase();
                    const alreadyActive = activeSymbolsSet.has(cleanSym);
                    const rank = rankBySymbol.get(cleanSym)?.rank ?? 0;
                    const rankTone =
                      rank >= 1 && rank <= 3
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                        : rank >= 4 && rank <= effectiveMaxSlots
                          ? 'bg-blue-500/15 text-blue-300 border-blue-500/35'
                          : 'bg-slate-800/80 text-slate-400 border-slate-700';

                    return (
                      <button
                        key={item.symbol}
                        type="button"
                        disabled={monitoring}
                        data-testid={`catalog-item-${item.symbol}`}
                        data-rank={rank}
                        onClick={() => handlePickCatalogAsset(item.symbol)}
                        className={`w-full min-h-[44px] flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border text-left transition-colors cursor-pointer disabled:opacity-45 ${
                          alreadyActive
                            ? 'border-blue-500/50 bg-blue-500/10'
                            : 'border-slate-800 bg-[#101520] hover:border-blue-500/50'
                        }`}
                      >
                        <div className="min-w-0 flex-1 flex items-center gap-2">
                          {rank > 0 && (
                            <span
                              className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded border tabular-nums shrink-0 ${rankTone}`}
                            >
                              #{rank}
                            </span>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-xs font-bold text-slate-100 truncate">
                                {item.symbol}
                              </span>
                              {alreadyActive && (
                                <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-blue-500/25 text-blue-200 shrink-0">
                                  ATIVO
                                </span>
                              )}
                            </div>
                            {item.name && <p className="text-[10px] text-slate-400 truncate">{item.name}</p>}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10px] tabular-nums">
                          {item.is_open && (
                            <>
                              <span
                                title={`Volatilidade: ${Math.round(item.volatility)}`}
                                className="inline-flex items-center gap-0.5 text-amber-300"
                              >
                                <Flame className="w-3 h-3" aria-hidden="true" />
                                {Math.round(item.volatility)}
                              </span>
                              <span
                                title={`Avaliação: ${item.rating.toFixed(1)}`}
                                className="inline-flex items-center gap-0.5 text-sky-300"
                              >
                                <Star className="w-3 h-3" aria-hidden="true" />
                                {Math.round(item.rating)}
                              </span>
                            </>
                          )}
                          <span
                            className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${
                              item.is_open ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {item.is_open ? 'ABERTO' : 'FECHADO'}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {/* Active Slots Compact List */}
        <div
          ref={slotsListRef}
          className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5"
          data-testid="monitor-slots-list"
        >
          {slots.length === 0 ? (
            <div
              data-testid="empty-slots-notice"
              className="rounded-xl border border-dashed border-slate-800 bg-[#070A10] px-3 py-5 text-center"
            >
              <p className="text-xs font-semibold text-slate-300">Nenhum ativo OTC na grade</p>
              <p className="text-[11px] text-slate-500 mt-1">
                Toque em <strong>Top {effectiveMaxSlots} OTC</strong> ou escolha no catálogo OTC.
              </p>
            </div>
          ) : (
            slots.map((slot, idx) => {
              const isSelected = slot.id === selectedSlot?.id;
              const isSwapTarget = slot.id === swapTargetSlotId;
              const live = slotStatuses[slot.id];
              const cleanSym = slot.asset.trim().toUpperCase();
              const catalogEntry = catalogBySymbol.get(cleanSym);
              const rankEntry = rankBySymbol.get(cleanSym);
              const isClosed =
                live?.market_open === false ||
                live?.market_status === 'CLOSED' ||
                (!live && catalogEntry !== undefined && !catalogEntry.is_open);

              return (
                <div
                  key={slot.id}
                  data-testid={`slot-row-${idx + 1}`}
                  className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 transition-colors ${
                    isSwapTarget
                      ? 'bg-blue-950/40 border-blue-400'
                      : isSelected
                        ? 'bg-[#141E33] border-blue-500/70'
                        : isClosed
                          ? 'bg-[#070A10] border-rose-500/30'
                          : 'bg-[#070A10] border-slate-800/90'
                  }`}
                >
                  <input
                    type="checkbox"
                    aria-label={`Habilitar monitoramento do ativo ${slot.asset}`}
                    checked={slot.enabled}
                    disabled={monitoring}
                    onChange={(e) => onUpdateSlot(slot.id, { enabled: e.target.checked })}
                    className="w-4 h-4 rounded accent-emerald-500 cursor-pointer disabled:opacity-50 shrink-0"
                  />

                  <button
                    type="button"
                    onClick={() => onSelectSlot(slot.id)}
                    className="flex-1 min-w-0 min-h-[38px] flex items-center justify-between gap-2 text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`font-mono text-[10px] font-bold tabular-nums shrink-0 ${
                          rankEntry && rankEntry.rank <= 3 ? 'text-amber-300' : 'text-slate-500'
                        }`}
                      >
                        #{rankEntry ? rankEntry.rank : idx + 1}
                      </span>
                      <span
                        className={`font-mono text-xs font-bold truncate ${
                          slot.enabled ? 'text-slate-100' : 'text-slate-500 line-through'
                        }`}
                      >
                        {slot.asset || 'SEM ATIVO'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10px] tabular-nums">
                      {catalogEntry && catalogEntry.is_open && (
                        <>
                          <span className="inline-flex items-center gap-0.5 text-amber-300">
                            <Flame className="w-2.5 h-2.5" aria-hidden="true" />
                            {Math.round(catalogEntry.volatility)}
                          </span>
                          <span className="inline-flex items-center gap-0.5 text-sky-300">
                            <Star className="w-2.5 h-2.5" aria-hidden="true" />
                            {Math.round(catalogEntry.rating)}
                          </span>
                        </>
                      )}
                      <span className="text-blue-300">
                        {formatTimeframeShort(slot.timeframe)}
                      </span>
                      {isClosed && (
                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300">
                          FECHADO
                        </span>
                      )}
                    </div>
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
                    className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-blue-300 hover:bg-blue-500/15 cursor-pointer disabled:opacity-35"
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
                    className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer disabled:opacity-35"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
