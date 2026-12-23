import { ArrowDownRight, ArrowUpRight, Code2, Layers, Minus } from 'lucide-react';
import {
  formatCountdown,
  formatPrice,
  formatTimeframeShort,
  getCandleDirection,
} from '../core/strategy';
import {
  MAX_MONITOR_SLOTS,
  type MonitorSlotConfig,
  type MonitorSlotStatus,
  type QuadCodeScriptDefinition,
} from '../types';

interface MultiAssetStripProps {
  slots: MonitorSlotConfig[];
  slotStatuses: Record<string, MonitorSlotStatus>;
  scripts: QuadCodeScriptDefinition[];
  selectedSlotId: string;
  monitoring: boolean;
  onSelectSlot: (slotId: string) => void;
}

export function MultiAssetStrip({
  slots,
  slotStatuses,
  scripts,
  selectedSlotId,
  monitoring,
  onSelectSlot,
}: MultiAssetStripProps) {
  const enabledCount = slots.filter((s) => s.enabled).length;
  const scriptMap = new Map(scripts.map((sc) => [sc.id, sc]));

  return (
    <section
      aria-labelledby="multi-asset-strip-title"
      className="bg-[#111722] border border-slate-800/90 rounded-xl p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <Layers className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
          <h2 id="multi-asset-strip-title" className="text-sm font-semibold text-slate-100">
            Grade Multi-Ativos
          </h2>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {enabledCount} ativo{enabledCount === 1 ? '' : 's'} habilitado{enabledCount === 1 ? '' : 's'} · {slots.length}/{MAX_MONITOR_SLOTS} slots
          </span>
        </div>
        <span className="text-[11px] text-slate-500">
          Clique em um ativo para focar o gráfico e os indicadores
        </span>
      </div>

      {slots.length === 0 ? (
        <div
          data-testid="multi-asset-empty"
          className="rounded-lg border border-dashed border-slate-800 bg-[#0B1019] px-4 py-6 text-center"
        >
          <p className="text-sm font-medium text-slate-300">Nenhum ativo na grade</p>
          <p className="text-xs text-slate-500 mt-1">
            Adicione no painel <strong className="text-slate-400">Monitor</strong> à esquerda os
            ativos que você deseja acompanhar (até {MAX_MONITOR_SLOTS} ativos simultâneos).
          </p>
        </div>
      ) : (
        <div
          className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5 gap-2.5"
          data-testid="multi-asset-grid"
        >
          {slots.map((slot, index) => {
            const rawLive = slotStatuses[slot.id];
            const live =
              rawLive &&
              rawLive.asset.trim().toUpperCase() === slot.asset.trim().toUpperCase()
                ? rawLive
                : undefined;
            const isSelected = slot.id === selectedSlotId;
            const isClosed = live?.market_open === false || live?.market_status === 'CLOSED';
            const hasIsolatedError = Boolean(live?.error) && !isClosed;
            const lastCandle = live?.last_candle;
            const hasLiveFeed = Boolean(
              monitoring && slot.enabled && lastCandle && !isClosed && !hasIsolatedError,
            );
            const dir = lastCandle ? getCandleDirection(lastCandle) : null;
            const scriptDef = scriptMap.get(slot.scriptId);
            const strategyLabel =
              slot.strategy === 'quadcode_script'
                ? live?.script_name || scriptDef?.shortName || 'Script Lua'
                : slot.strategy === 'sma100_macd_rsi'
                  ? 'SMA100+MACD+RSI'
                  : slot.strategy === 'consecutive_candles'
                    ? `Velas ${slot.consecutiveCandles}x`
                    : 'Backend';

            return (
              <button
                key={slot.id}
                type="button"
                onClick={() => onSelectSlot(slot.id)}
                title={live?.error ? `${slot.asset}: ${live.error}` : undefined}
                data-testid={`asset-card-${index + 1}`}
                aria-pressed={isSelected}
                className={`text-left rounded-lg border p-2.5 transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-[#162033] border-blue-500/80 ring-1 ring-blue-500/30'
                    : isClosed || hasIsolatedError
                      ? 'bg-[#0B1019] border-rose-500/35 hover:border-rose-500/55'
                      : 'bg-[#0B1019] border-slate-800/90 hover:border-slate-700'
                } ${!slot.enabled ? 'opacity-55' : ''}`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        isClosed || hasIsolatedError
                          ? 'bg-rose-500'
                          : hasLiveFeed
                            ? 'bg-emerald-400 animate-pulse'
                            : monitoring && slot.enabled
                              ? 'bg-amber-400/80'
                              : slot.enabled
                                ? 'bg-blue-400/70'
                                : 'bg-slate-600'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="font-mono text-xs font-bold text-slate-100 truncate">
                      {slot.asset || `ATIVO ${index + 1}`}
                    </span>
                  </div>
                  {isClosed ? (
                    <span
                      data-testid={`asset-closed-badge-${index + 1}`}
                      className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 shrink-0"
                    >
                      FECHADO
                    </span>
                  ) : hasIsolatedError ? (
                    <span
                      data-testid={`asset-error-badge-${index + 1}`}
                      className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 shrink-0"
                    >
                      ERRO
                    </span>
                  ) : (
                    <span className="font-mono text-[10px] text-slate-400 shrink-0 tabular-nums">
                      {formatTimeframeShort(slot.timeframe)}
                      {monitoring && typeof live?.seconds_to_close === 'number'
                        ? ` · ${formatCountdown(live.seconds_to_close)}`
                        : ''}
                    </span>
                  )}
                </div>

                <div className="mt-1.5 flex items-baseline justify-between gap-2">
                  <span
                    data-testid={`asset-card-price-${index + 1}`}
                    className="font-mono text-xs font-semibold tabular-nums text-slate-200"
                  >
                    {lastCandle ? formatPrice(lastCandle.close, slot.asset) : '—'}
                  </span>
                  {isClosed ? (
                    <span className="text-[11px] font-medium text-rose-400 truncate">
                      {live?.error ? live.error : 'Sem pregão'}
                    </span>
                  ) : hasIsolatedError ? (
                    <span className="text-[11px] font-medium text-amber-400 truncate">
                      {live?.error}
                    </span>
                  ) : dir === 'BULL' ? (
                    <span className="inline-flex items-center text-[11px] font-medium text-emerald-400">
                      <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                      Alta
                    </span>
                  ) : dir === 'BEAR' ? (
                    <span className="inline-flex items-center text-[11px] font-medium text-rose-400">
                      <ArrowDownRight className="w-3.5 h-3.5" aria-hidden="true" />
                      Baixa
                    </span>
                  ) : dir === 'DOJI' ? (
                    <span className="inline-flex items-center text-[11px] text-slate-400">
                      <Minus className="w-3 h-3" aria-hidden="true" />
                      Doji
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-500">
                      {monitoring && slot.enabled
                        ? 'Aguardando'
                        : slot.enabled
                          ? 'Pronto'
                          : 'Inativo'}
                    </span>
                  )}
                </div>

                <div className="mt-1.5 pt-1.5 border-t border-slate-800/70 flex items-center justify-between gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[10px] text-slate-400 truncate">
                    {slot.strategy === 'quadcode_script' && (
                      <Code2 className="w-3 h-3 text-cyan-400 shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate font-mono">{strategyLabel}</span>
                  </span>
                  {live?.last_signal && !isClosed && (
                    <span
                      className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                        live.last_signal === 'CALL'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-rose-500/15 text-rose-400'
                      }`}
                    >
                      {live.last_signal}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
