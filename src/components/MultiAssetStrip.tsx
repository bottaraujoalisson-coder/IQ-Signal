import { useMemo } from 'react';
import { ArrowDownRight, ArrowUpRight, Clock, Code2, Layers, Minus } from 'lucide-react';
import {
  computeLast100CandlesWinLoss,
  getActiveRunningOrdersByAsset,
  getStandardStrategyDisplayName,
} from '../core/chartNavigation';
import {
  formatCountdown,
  formatPrice,
  formatTimeframeShort,
  getCandleDirection,
} from '../core/strategy';
import {
  MAX_MONITOR_SLOTS,
  type AvailableAssetItem,
  type MonitorSlotConfig,
  type MonitorSlotStatus,
  type QuadCodeScriptDefinition,
  type SignalItem,
  type StrategyType,
} from '../types';

interface MultiAssetStripProps {
  slots: MonitorSlotConfig[];
  slotStatuses: Record<string, MonitorSlotStatus>;
  availableAssets?: AvailableAssetItem[];
  scripts: QuadCodeScriptDefinition[];
  signals?: SignalItem[];
  selectedSlotId: string;
  monitoring: boolean;
  maxSlots?: number;
  globalTimeframe?: number;
  globalStrategy?: StrategyType;
  globalScriptId?: string;
  globalConsecutiveCandles?: number;
  onSelectSlot: (slotId: string) => void;
}

export function MultiAssetStrip({
  slots,
  slotStatuses,
  availableAssets = [],
  scripts,
  signals = [],
  selectedSlotId,
  monitoring,
  maxSlots = MAX_MONITOR_SLOTS,
  globalTimeframe,
  globalStrategy,
  globalScriptId,
  globalConsecutiveCandles,
  onSelectSlot,
}: MultiAssetStripProps) {
  const enabledCount = slots.filter((s) => s.enabled).length;

  const rankBySymbol = useMemo(() => {
    const map = new Map<string, number>();
    availableAssets.forEach((item, idx) => {
      map.set(item.symbol.trim().toUpperCase(), idx + 1);
    });
    return map;
  }, [availableAssets]);

  const effectiveTimeframe = globalTimeframe ?? slots[0]?.timeframe ?? 60;
  const effectiveStrategy: StrategyType = globalStrategy ?? slots[0]?.strategy ?? 'quadcode_script';
  const effectiveScriptId = globalScriptId ?? slots[0]?.scriptId ?? scripts[0]?.id ?? '';
  const effectiveConsecutive = globalConsecutiveCandles ?? slots[0]?.consecutiveCandles ?? 3;

  const activeStrategyName = useMemo(
    () =>
      getStandardStrategyDisplayName({
        strategy: effectiveStrategy,
        scriptId: effectiveScriptId,
        scripts,
        consecutiveCandles: effectiveConsecutive,
      }),
    [effectiveStrategy, effectiveScriptId, scripts, effectiveConsecutive],
  );

  const last100Stats = useMemo(
    () =>
      computeLast100CandlesWinLoss({
        slots,
        slotStatuses,
        signals,
        windowSize: 100,
      }),
    [slots, slotStatuses, signals],
  );

  const runningByAsset = useMemo(() => getActiveRunningOrdersByAsset(signals), [signals]);

  const { runningCallCount, runningPutCount } = useMemo(() => {
    let calls = 0;
    let puts = 0;
    for (const sig of signals) {
      if ((sig.result ?? 'PENDING') !== 'PENDING') continue;
      if (sig.direction === 'CALL') calls += 1;
      else if (sig.direction === 'PUT') puts += 1;
    }
    return { runningCallCount: calls, runningPutCount: puts };
  }, [signals]);

  const winRateToneClass =
    last100Stats.winRate === null
      ? 'text-slate-400'
      : last100Stats.winRate >= 55
        ? 'text-emerald-400'
        : last100Stats.winRate >= 45
          ? 'text-amber-300'
          : 'text-rose-400';

  return (
    <section
      aria-labelledby="multi-asset-strip-title"
      className="bg-[#101520] border border-slate-800/80 rounded-2xl p-3.5 sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex flex-wrap items-center gap-2">
          <Layers className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
          <h2 id="multi-asset-strip-title" className="text-sm font-bold text-slate-100">
            Ativos OTC Monitorados
          </h2>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {enabledCount}/{slots.length} (Top {maxSlots})
          </span>
          <span
            data-testid="otc-only-badge"
            className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300"
          >
            OTC · Ranking Auto
          </span>
          {runningCallCount > 0 && (
            <span
              data-testid="running-calls-summary"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/40 text-[10px] font-mono font-bold text-emerald-300"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
              ▲ {runningCallCount} CALL
            </span>
          )}
          {runningPutCount > 0 && (
            <span
              data-testid="running-puts-summary"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/40 text-[10px] font-mono font-bold text-rose-300"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse" aria-hidden="true" />
              ▼ {runningPutCount} PUT
            </span>
          )}
        </div>
        <span className="text-[11px] text-slate-500">
          Toque para abrir o gráfico
        </span>
      </div>

      {/* Real-time aggregate WIN/LOSS/Win-Rate over the last 100 candles + global standardized Script & Timeframe */}
      <div
        data-testid="assets-100v-summary"
        className="mb-3 rounded-xl border border-slate-800/90 bg-[#070A10] p-2.5 sm:p-3 space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/70">
          <div className="flex items-center gap-1.5 min-w-0">
            <Code2 className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
            <span className="text-[10px] uppercase tracking-wider text-slate-500 shrink-0">
              Script:
            </span>
            <span
              data-testid="assets-summary-script"
              className="font-mono text-xs font-bold text-slate-100 truncate"
            >
              {activeStrategyName}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span
              data-testid="assets-summary-timeframe"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-500/15 border border-blue-500/35 font-mono text-[11px] font-bold text-blue-300"
            >
              <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
              Vela {formatTimeframeShort(effectiveTimeframe)}
            </span>
            <span className="text-[10px] font-mono text-slate-500">
              Últ. 100v
            </span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-lg bg-[#0D1320] border border-emerald-500/20 px-2.5 py-1.5 flex flex-col">
            <span className="text-[10px] uppercase tracking-wider text-slate-400">
              Total WIN
            </span>
            <span
              data-testid="assets-summary-wins"
              className="font-mono text-sm sm:text-base font-bold tabular-nums text-emerald-400 mt-0.5"
            >
              {last100Stats.totalWins}
            </span>
          </div>

          <div className="rounded-lg bg-[#0D1320] border border-rose-500/20 px-2.5 py-1.5 flex flex-col">
            <span className="text-[10px] uppercase tracking-wider text-slate-400">
              Total LOSS
            </span>
            <span
              data-testid="assets-summary-losses"
              className="font-mono text-sm sm:text-base font-bold tabular-nums text-rose-400 mt-0.5"
            >
              {last100Stats.totalLosses}
            </span>
          </div>

          <div className="rounded-lg bg-[#0D1320] border border-slate-800 px-2.5 py-1.5 flex flex-col">
            <span className="text-[10px] uppercase tracking-wider text-slate-400">
              Acerto
            </span>
            <span
              data-testid="assets-summary-winrate"
              className={`font-mono text-sm sm:text-base font-bold tabular-nums mt-0.5 ${winRateToneClass}`}
            >
              {last100Stats.winRate !== null ? `${last100Stats.winRate.toFixed(1)}%` : '—'}
            </span>
          </div>
        </div>
      </div>

      {slots.length === 0 ? (
        <div
          data-testid="multi-asset-empty"
          className="rounded-xl border border-dashed border-slate-800 bg-[#070A10] px-4 py-6 text-center"
        >
          <p className="text-sm font-semibold text-slate-300">Nenhum ativo na grade</p>
          <p className="text-xs text-slate-500 mt-1">
            Adicione até {maxSlots} ativos na aba Estratégia para monitorar simultaneamente.
          </p>
        </div>
      ) : (
        <div
          className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-2 max-h-[460px] lg:max-h-[380px] overflow-y-auto pr-0.5"
          data-testid="multi-asset-grid"
        >
          {slots.map((slot, index) => {
            const cleanAsset = slot.asset.trim().toUpperCase();
            const rawLive = slotStatuses[slot.id];
            const live =
              rawLive && rawLive.asset.trim().toUpperCase() === cleanAsset ? rawLive : undefined;
            const isSelected = slot.id === selectedSlotId;
            const isClosed = live?.market_open === false || live?.market_status === 'CLOSED';
            const hasIsolatedError = Boolean(live?.error) && !isClosed;
            const lastCandle = live?.last_candle;
            const hasLiveFeed = Boolean(
              monitoring && slot.enabled && lastCandle && !isClosed && !hasIsolatedError,
            );
            const dir = lastCandle ? getCandleDirection(lastCandle) : null;
            const runningOrder = !isClosed ? runningByAsset.get(cleanAsset) : undefined;
            const runningDir = runningOrder?.direction ?? null;

            // Distinct visual styling when a CALL or PUT order is currently running on this asset
            const cardToneClass =
              runningDir === 'CALL'
                ? isSelected
                  ? 'bg-emerald-950/50 border-emerald-400 ring-1 ring-emerald-400/50'
                  : 'bg-emerald-950/35 border-emerald-500/75 hover:border-emerald-400'
                : runningDir === 'PUT'
                  ? isSelected
                    ? 'bg-rose-950/50 border-rose-400 ring-1 ring-rose-400/50'
                    : 'bg-rose-950/35 border-rose-500/75 hover:border-rose-400'
                  : isSelected
                    ? 'bg-[#141E33] border-blue-500/80'
                    : isClosed || hasIsolatedError
                      ? 'bg-[#070A10] border-rose-500/35 hover:border-rose-500/55'
                      : 'bg-[#070A10] border-slate-800/90 hover:border-slate-700';

            return (
              <button
                key={slot.id}
                type="button"
                onClick={() => onSelectSlot(slot.id)}
                title={
                  live?.error
                    ? `${slot.asset}: ${live.error}`
                    : runningOrder
                      ? `${slot.asset}: ${runningOrder.count} ordem(ns) ${runningOrder.direction} em andamento`
                      : undefined
                }
                data-testid={`asset-card-${index + 1}`}
                data-running-direction={runningDir ?? 'none'}
                aria-pressed={isSelected}
                className={`min-h-[60px] text-left rounded-xl border px-2.5 py-2 transition-colors cursor-pointer flex flex-col justify-between gap-1 ${cardToneClass} ${!slot.enabled ? 'opacity-50' : ''}`}
              >
                {/* Line 1: Status dot + Asset symbol + Running CALL/PUT badge or status/countdown */}
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        runningDir === 'CALL'
                          ? 'bg-emerald-400 animate-pulse'
                          : runningDir === 'PUT'
                            ? 'bg-rose-400 animate-pulse'
                            : isClosed || hasIsolatedError
                              ? 'bg-rose-500'
                              : hasLiveFeed
                                ? 'bg-emerald-400'
                                : monitoring && slot.enabled
                                  ? 'bg-amber-400'
                                  : slot.enabled
                                    ? 'bg-blue-400'
                                    : 'bg-slate-600'
                      }`}
                      aria-hidden="true"
                    />
                    <span
                      className={`font-mono text-[10px] font-bold tabular-nums shrink-0 ${
                        (rankBySymbol.get(cleanAsset) ?? index + 1) <= 3
                          ? 'text-amber-300'
                          : 'text-slate-500'
                      }`}
                    >
                      #{rankBySymbol.get(cleanAsset) ?? index + 1}
                    </span>
                    <span className="font-mono text-xs font-bold text-slate-100 truncate">
                      {slot.asset || `ATIVO ${index + 1}`}
                    </span>
                  </div>

                  {isClosed ? (
                    <span
                      data-testid={`asset-closed-badge-${index + 1}`}
                      className="font-mono text-[9px] font-bold px-1 py-0.5 rounded bg-rose-500/20 text-rose-300 shrink-0"
                    >
                      FECH
                    </span>
                  ) : hasIsolatedError ? (
                    <span
                      data-testid={`asset-error-badge-${index + 1}`}
                      className="font-mono text-[9px] font-bold px-1 py-0.5 rounded bg-amber-500/20 text-amber-300 shrink-0"
                    >
                      ERRO
                    </span>
                  ) : runningOrder ? (
                    <span
                      data-testid={`asset-running-badge-${index + 1}`}
                      className={`inline-flex items-center gap-0.5 font-mono text-[9px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                        runningOrder.direction === 'CALL'
                          ? 'bg-emerald-500 text-slate-950'
                          : 'bg-rose-500 text-white'
                      }`}
                    >
                      {runningOrder.direction === 'CALL' ? '▲' : '▼'} {runningOrder.direction}
                      {runningOrder.count > 1 ? ` ×${runningOrder.count}` : ''}
                    </span>
                  ) : monitoring && typeof live?.seconds_to_close === 'number' ? (
                    <span
                      data-testid={`asset-card-countdown-${index + 1}`}
                      className="font-mono text-[10px] text-blue-300 shrink-0 tabular-nums"
                    >
                      {formatCountdown(live.seconds_to_close)}
                    </span>
                  ) : null}
                </div>

                {/* Line 2: Live price + Candle direction / status / last signal */}
                <div className="flex items-center justify-between gap-1.5">
                  <span
                    data-testid={`asset-card-price-${index + 1}`}
                    className="font-mono text-xs font-semibold tabular-nums text-slate-200 truncate"
                  >
                    {lastCandle ? formatPrice(lastCandle.close, slot.asset) : '—'}
                  </span>

                  <div className="flex items-center gap-1 shrink-0">
                    {isClosed ? (
                      <span className="text-[10px] font-medium text-rose-400">Sem pregão</span>
                    ) : hasIsolatedError ? (
                      <span className="text-[10px] font-medium text-amber-400">Indisp.</span>
                    ) : dir === 'BULL' ? (
                      <span className="inline-flex items-center text-[10px] font-semibold text-emerald-400">
                        <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                        Alta
                      </span>
                    ) : dir === 'BEAR' ? (
                      <span className="inline-flex items-center text-[10px] font-semibold text-rose-400">
                        <ArrowDownRight className="w-3 h-3" aria-hidden="true" />
                        Baixa
                      </span>
                    ) : dir === 'DOJI' ? (
                      <span className="inline-flex items-center text-[10px] text-slate-400">
                        <Minus className="w-3 h-3" aria-hidden="true" />
                      </span>
                    ) : (
                      <span className="text-[10px] text-slate-500">
                        {monitoring && slot.enabled ? 'Aguard.' : 'Pronto'}
                      </span>
                    )}

                    {!runningOrder && live?.last_signal && !isClosed && !hasIsolatedError && (
                      <span
                        className={`font-mono text-[9px] font-bold px-1 py-0.5 rounded ${
                          live.last_signal === 'CALL'
                            ? 'bg-emerald-500/20 text-emerald-400'
                            : 'bg-rose-500/20 text-rose-400'
                        }`}
                      >
                        {live.last_signal}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

