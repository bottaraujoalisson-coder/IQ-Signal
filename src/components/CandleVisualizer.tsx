import { useState } from 'react';
import { CheckCircle2, Clock, RefreshCw, XCircle } from 'lucide-react';
import type {
  Candle,
  ClosedCandleConditionsSummary,
  ScriptPlotLine,
  ScriptShapeEvent,
  SignalDirection,
  SignalItem,
  StrategyConditionItem,
  StrategyType,
} from '../types';
import {
  calculateConsecutiveStreak,
  formatCountdown,
  formatElapsedDuration,
  formatPrice,
  formatTime,
  formatTimeframeShort,
  getCandleDirection,
  parseSignalDate,
  splitClosedAndFormingCandles,
} from '../core/strategy';

interface CandleVisualizerProps {
  candles: Candle[];
  plots?: ScriptPlotLine[];
  shapes?: ScriptShapeEvent[];
  signals?: SignalItem[];
  conditionsSummary?: ClosedCandleConditionsSummary | null;
  closedCandleCount?: number;
  asset: string;
  timeframe: number;
  strategy: StrategyType;
  consecutiveThreshold: number;
  scriptName?: string;
  lastPattern?: string | null;
  totalLoadedCandles?: number;
  secondsToClose?: number;
  monitoringElapsedSec?: number;
  marketOpen?: boolean;
  assetError?: string | null;
  monitoring: boolean;
  canSyncAssetOnServer?: boolean;
  syncingAsset?: boolean;
  onSyncAssetOnServer?: () => void;
}

interface ChartMarker {
  key: string;
  barIndex: number;
  kind: 'signal' | 'pattern' | 'result';
  direction?: SignalDirection;
  label: string;
  tooltip: string;
  color: string;
  placement: 'above' | 'below';
  source: 'script' | 'live_signal';
}

function normalizeLabel(raw: string, maxLen = 9): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

function inferPlacement(shape: ScriptShapeEvent): 'above' | 'below' {
  if (shape.location === 'belowbar') return 'below';
  if (shape.location === 'abovebar') return 'above';
  if (shape.direction === 'CALL') return 'below';
  if (shape.direction === 'PUT') return 'above';
  if (shape.kind === 'result') return 'above';
  const upper = `${shape.name} ${shape.text}`.toUpperCase();
  if (upper.includes('ALTA') || upper.includes('BULL') || upper.includes('COMPRA') || upper.includes('CALL')) {
    return 'below';
  }
  return 'above';
}

function matchCandleIndexForTimestamp(
  recent: Candle[],
  timestampSec: number,
  timeframeSec: number,
): number {
  const safeTf = Math.max(60, timeframeSec);
  // First try exact enclosing candle [to - tf, to]
  for (let i = recent.length - 1; i >= 0; i--) {
    const c = recent[i];
    const fromSec = c.to - safeTf;
    if (timestampSec >= fromSec - 5 && timestampSec <= c.to + 5) {
      return i;
    }
  }
  return -1;
}

export function CandleVisualizer({
  candles,
  plots = [],
  shapes = [],
  signals = [],
  conditionsSummary = null,
  closedCandleCount,
  asset,
  timeframe,
  strategy,
  consecutiveThreshold,
  scriptName,
  lastPattern,
  totalLoadedCandles,
  secondsToClose,
  monitoringElapsedSec = 0,
  marketOpen = true,
  assetError = null,
  monitoring,
  canSyncAssetOnServer = false,
  syncingAsset = false,
  onSyncAssetOnServer,
}: CandleVisualizerProps) {
  const [visibleBars, setVisibleBars] = useState<36 | 60 | 100>(60);
  const recent = candles.slice(-visibleBars);
  const { closedCandles: closedRecent, formingCandle } = splitClosedAndFormingCandles(recent);
  const hasTrailingFormingBar =
    Boolean(formingCandle) ||
    (typeof closedCandleCount === 'number' && closedCandleCount < candles.length);
  const maxClosedVisibleIdx = hasTrailingFormingBar ? recent.length - 2 : recent.length - 1;
  const isMarketClosed = marketOpen === false;
  const streak = calculateConsecutiveStreak(closedRecent);
  const lastCandle = recent[recent.length - 1];

  const width = 760;
  const height = 264;
  const padLeft = 14;
  const padRight = 78;
  const padTop = 38;
  const padBottom = 42;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const c of recent) {
    if (c.low < minPrice) minPrice = c.low;
    if (c.high > maxPrice) maxPrice = c.high;
  }

  const alignedPlots = plots.map((pl) => ({
    ...pl,
    values: pl.values.slice(-recent.length),
  }));

  if (Number.isFinite(minPrice) && Number.isFinite(maxPrice)) {
    const candleMid = (minPrice + maxPrice) / 2;
    const candleSpan = Math.max(maxPrice - minPrice, Math.abs(candleMid) * 0.002);
    const softFloor = minPrice - candleSpan * 1.4;
    const softCeil = maxPrice + candleSpan * 1.4;

    for (const pl of alignedPlots) {
      for (const v of pl.values) {
        if (typeof v === 'number' && Number.isFinite(v) && v >= softFloor && v <= softCeil) {
          if (v < minPrice) minPrice = v;
          if (v > maxPrice) maxPrice = v;
        }
      }
    }
  }

  const hasData = recent.length > 0 && Number.isFinite(minPrice) && Number.isFinite(maxPrice);
  const rawRange = hasData ? maxPrice - minPrice : 1;
  const safeRange = rawRange > 1e-9 ? rawRange : Math.max(Math.abs(maxPrice) * 0.001, 0.0005);
  const yMin = hasData ? minPrice - safeRange * 0.12 : 0;
  const yMax = hasData ? maxPrice + safeRange * 0.12 : 1;
  const ySpan = yMax - yMin;

  const toY = (price: number) => padTop + ((yMax - price) / ySpan) * plotH;

  const slotCount = Math.max(recent.length, 16);
  const slotWidth = plotW / slotCount;
  const bodyWidth = Math.max(2.6, Math.min(14, slotWidth * 0.58));

  const gridLevels = [0, 0.33, 0.66, 1].map((t) => yMax - t * ySpan);

  // Build broker-style chart markers strictly on CLOSED candles from the active strategy/script.
  // Never mix legacy backend score_pro_v5 signals into QuadCode Lua / built-in strategy charts.
  const chartMarkers: ChartMarker[] = [];
  let hiddenOlderSignalsCount = 0;
  if (hasData) {
    const firstVisibleTo = recent[0]?.to ?? 0;
    const candleIndexByTo = new Map<number, number>();
    recent.forEach((c, idx) => {
      candleIndexByTo.set(c.to, idx);
    });

    const seenKeys = new Set<string>();
    const signalBarDirections = new Set<string>();
    const resultBars = new Set<number>();

    for (let i = 0; i < shapes.length; i++) {
      const sh = shapes[i];
      let barIdx = -1;
      if (typeof sh.candleTo === 'number') {
        const matchedIdx = candleIndexByTo.get(sh.candleTo);
        if (typeof matchedIdx === 'number') {
          barIdx = matchedIdx;
        } else if (sh.kind === 'signal' && sh.candleTo < firstVisibleTo) {
          hiddenOlderSignalsCount += 1;
        }
      } else if (sh.barIndex >= 0 && sh.barIndex < recent.length) {
        barIdx = sh.barIndex;
      }
      // Strictly exclude any marker targeting the open/forming candle
      if (barIdx < 0 || barIdx > maxClosedVisibleIdx) continue;

      const labelText =
        sh.kind === 'signal'
          ? normalizeLabel(sh.text || sh.direction || sh.name || 'SINAL', 8)
          : sh.kind === 'result'
            ? normalizeLabel(sh.text || sh.name || 'RES', 6).toUpperCase()
            : normalizeLabel(sh.text || sh.name || 'PAD', 7);

      const dedupeKey = `${barIdx}:${sh.kind}:${sh.direction ?? ''}:${labelText}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      if (sh.kind === 'signal' && sh.direction) {
        signalBarDirections.add(`${barIdx}:${sh.direction}`);
      }
      if (sh.kind === 'result') {
        resultBars.add(barIdx);
      }

      const candle = recent[barIdx];
      const placement = inferPlacement(sh);
      const color =
        sh.color ||
        (sh.direction === 'CALL'
          ? '#00FF88'
          : sh.direction === 'PUT'
            ? '#FF3355'
            : sh.kind === 'result'
              ? '#38BDF8'
              : '#FBBF24');

      chartMarkers.push({
        key: `script-${barIdx}-${i}-${labelText}`,
        barIndex: barIdx,
        kind: sh.kind,
        direction: sh.direction,
        label: labelText,
        tooltip: `${sh.name || labelText} (${formatTime(candle.to)})`,
        color,
        placement,
        source: 'script',
      });
    }

    // Only merge server signals directly onto the chart when using custom_backend strategy
    // (QuadCode Lua, SMA100+MACD+RSI, and Velas Consecutivas already emit exact closed-candle shapes)
    if (strategy === 'custom_backend') {
      const cleanAsset = asset.trim().toUpperCase();
      for (const sig of signals) {
        if (sig.asset.trim().toUpperCase() !== cleanAsset || sig.timeframe !== timeframe) {
          continue;
        }
        const sigSec =
          typeof sig.entry_candle_to === 'number'
            ? sig.entry_candle_to
            : Math.floor(parseSignalDate(sig.timestamp).getTime() / 1000);
        const barIdx = matchCandleIndexForTimestamp(recent, sigSec, timeframe);
        if (barIdx < 0 || barIdx > maxClosedVisibleIdx) continue;

        const candle = recent[barIdx];
        const sigDirKey = `${barIdx}:${sig.direction}`;
        if (!signalBarDirections.has(sigDirKey)) {
          signalBarDirections.add(sigDirKey);
          chartMarkers.push({
            key: `live-sig-${sig.id}`,
            barIndex: barIdx,
            kind: 'signal',
            direction: sig.direction,
            label: sig.direction,
            tooltip: `Sinal ${sig.direction} · ${sig.source || 'Estratégia'} (${formatTime(candle.to)})`,
            color: sig.direction === 'CALL' ? '#10B981' : '#F43F5E',
            placement: sig.direction === 'CALL' ? 'below' : 'above',
            source: 'live_signal',
          });
        }

        if (sig.result && sig.result !== 'PENDING' && !resultBars.has(barIdx)) {
          resultBars.add(barIdx);
          const resLabel = sig.result === 'TIE' ? 'EMP' : sig.result;
          chartMarkers.push({
            key: `live-res-${sig.id}`,
            barIndex: barIdx,
            kind: 'result',
            label: resLabel,
            tooltip: `Resultado ${resLabel} · ${sig.direction} (${formatTime(candle.to)})`,
            color:
              sig.result === 'WIN' ? '#10B981' : sig.result === 'LOSS' ? '#F43F5E' : '#94A3B8',
            placement: sig.direction === 'CALL' ? 'above' : 'below',
            source: 'live_signal',
          });
        }
      }
    }
  }

  // Sort markers so signals render closest to the candle wick, then patterns, then results
  const kindOrder: Record<ChartMarker['kind'], number> = {
    signal: 0,
    pattern: 1,
    result: 2,
  };
  chartMarkers.sort((a, b) => a.barIndex - b.barIndex || kindOrder[a.kind] - kindOrder[b.kind]);

  const callMarkerCount = chartMarkers.filter(
    (m) => m.kind === 'signal' && m.direction === 'CALL',
  ).length;
  const putMarkerCount = chartMarkers.filter(
    (m) => m.kind === 'signal' && m.direction === 'PUT',
  ).length;
  const patternMarkerCount = chartMarkers.filter((m) => m.kind === 'pattern').length;
  const resultMarkerCount = chartMarkers.filter((m) => m.kind === 'result').length;
  const latestMarker = chartMarkers.length > 0 ? chartMarkers[chartMarkers.length - 1] : null;

  // Compute per-bar vertical stacking offsets so markers never collide
  const aboveCountByBar = new Map<number, number>();
  const belowCountByBar = new Map<number, number>();
  const positionedMarkers = chartMarkers.map((marker) => {
    const stackMap = marker.placement === 'above' ? aboveCountByBar : belowCountByBar;
    const stackLevel = stackMap.get(marker.barIndex) ?? 0;
    stackMap.set(marker.barIndex, stackLevel + 1);
    return { ...marker, stackLevel };
  });

  const showAlertLegend = hasData;
  const xLabelStep = recent.length > 70 ? 16 : recent.length > 45 ? 10 : 8;

  return (
    <section
      aria-labelledby="candle-stream-title"
      className="bg-[#111722] border border-slate-800/90 rounded-xl p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div>
          <h2 id="candle-stream-title" className="text-sm font-semibold text-slate-100">
            Fluxo de Velas em Tempo Real (1s)
          </h2>
          <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
            {asset ? `${asset} · ${formatTimeframeShort(timeframe)} · ` : ''}
            {!asset
              ? 'Nenhum ativo selecionado'
              : recent.length > 0
                ? `${recent.length} velas no gráfico${
                    totalLoadedCandles && totalLoadedCandles > recent.length
                      ? ` (${totalLoadedCandles} em memória p/ EMA/SMA)`
                      : ''
                  }`
                : 'Sem velas recebidas'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {hasData && (
            <div
              role="group"
              aria-label="Quantidade de velas no gráfico"
              data-testid="chart-zoom-controls"
              className="inline-flex items-center rounded-md bg-[#0B1019] border border-slate-800 p-0.5 font-mono text-[10px]"
            >
              {([36, 60, 100] as const).map((count) => (
                <button
                  key={count}
                  type="button"
                  onClick={() => setVisibleBars(count)}
                  data-testid={`chart-zoom-${count}`}
                  className={`px-1.5 py-0.5 rounded transition-colors cursor-pointer ${
                    visibleBars === count
                      ? 'bg-blue-600 text-white font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {count}v
                </button>
              ))}
            </div>
          )}
          {monitoring && (
            <span
              data-testid="chart-monitoring-clock"
              title="Tempo ativo de monitoramento"
              className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold px-2.5 py-0.5 rounded border bg-cyan-950/45 text-cyan-200 border-cyan-500/40 tabular-nums"
            >
              <Clock className="w-3 h-3 text-cyan-400 shrink-0" aria-hidden="true" />
              <span>Ativo {formatElapsedDuration(monitoringElapsedSec)}</span>
            </span>
          )}

          {monitoring && isMarketClosed ? (
            <span
              data-testid="chart-market-closed-badge"
              className="font-mono text-[11px] font-bold px-2.5 py-0.5 rounded border bg-rose-500/20 text-rose-300 border-rose-500/45"
            >
              MERCADO FECHADO
            </span>
          ) : (
            monitoring &&
            typeof secondsToClose === 'number' && (
              <span
                data-testid="chart-countdown"
                className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded border tabular-nums bg-[#0B1019] text-slate-200 border-slate-700"
              >
                Fecha em {formatCountdown(secondsToClose)}
              </span>
            )
          )}

          {strategy === 'quadcode_script' ? (
            <>
              <span className="font-mono text-cyan-300 font-semibold">
                {scriptName || 'Script QuadCode'}
              </span>
              {lastPattern && (
                <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  Padrão: {lastPattern}
                </span>
              )}
            </>
          ) : strategy === 'sma100_macd_rsi' ? (
            <span className="font-mono text-amber-300 font-semibold">
              SMA 100 + MACD + RSI
            </span>
          ) : strategy === 'consecutive_candles' ? (
            <div className="flex items-center gap-1.5">
              <span className="text-slate-400">Sequência:</span>
              <span
                className={`font-mono font-semibold tabular-nums ${
                  streak.direction === 'BULL'
                    ? 'text-emerald-400'
                    : streak.direction === 'BEAR'
                      ? 'text-rose-400'
                      : 'text-slate-400'
                }`}
              >
                {streak.direction === 'BULL'
                  ? `${streak.count}/${consecutiveThreshold} Alta`
                  : streak.direction === 'BEAR'
                    ? `${streak.count}/${consecutiveThreshold} Baixa`
                    : `0/${consecutiveThreshold}`}
              </span>
            </div>
          ) : null}
        </div>
      </div>

      {alignedPlots.length > 0 && hasData && (
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 mb-2 text-[11px] font-mono text-slate-400">
          {alignedPlots.map((pl) => {
            const lastVal = [...pl.values].reverse().find((v) => typeof v === 'number');
            return (
              <span key={pl.name} className="inline-flex items-center gap-1.5 tabular-nums">
                <span
                  className="inline-block w-3 h-0.5 rounded-full"
                  style={{ backgroundColor: pl.color }}
                  aria-hidden="true"
                />
                <span>{pl.name}</span>
                {typeof lastVal === 'number' && (
                  <span className="text-slate-300">{formatPrice(lastVal, asset)}</span>
                )}
              </span>
            );
          })}
        </div>
      )}

      {showAlertLegend && (
        <div
          data-testid="chart-script-alerts-bar"
          className="flex flex-wrap items-center justify-between gap-2 mb-2.5 px-3 py-1.5 rounded-lg bg-[#0B1019] border border-slate-800/80 text-[11px] font-mono"
        >
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
            <span className="text-slate-400 font-sans font-medium">Alertas no gráfico:</span>
            <span className="inline-flex items-center gap-1 text-emerald-400 tabular-nums">
              <span aria-hidden="true">▲</span>
              <span>CALL ({callMarkerCount})</span>
            </span>
            <span className="inline-flex items-center gap-1 text-rose-400 tabular-nums">
              <span aria-hidden="true">▼</span>
              <span>PUT ({putMarkerCount})</span>
            </span>
            {patternMarkerCount > 0 && (
              <span className="inline-flex items-center gap-1 text-amber-300 tabular-nums">
                <span aria-hidden="true">◆</span>
                <span>Padrões ({patternMarkerCount})</span>
              </span>
            )}
            {resultMarkerCount > 0 && (
              <span className="inline-flex items-center gap-1 text-sky-300 tabular-nums">
                <span>WIN/LOSS/EMP ({resultMarkerCount})</span>
              </span>
            )}
          </div>

          <div className="text-slate-400 truncate">
            {latestMarker ? (
              <span>
                Último:{' '}
                <strong
                  style={{ color: latestMarker.color }}
                  className="font-semibold"
                >
                  {latestMarker.label}
                </strong>{' '}
                ({formatTime(recent[latestMarker.barIndex].to)})
              </span>
            ) : hiddenOlderSignalsCount > 0 ? (
              <button
                type="button"
                onClick={() => setVisibleBars(100)}
                className="text-cyan-300 hover:text-cyan-200 underline cursor-pointer"
              >
                +{hiddenOlderSignalsCount} alerta(s) no histórico (ver 100v)
              </button>
            ) : (
              <span>Aguardando gatilho nas velas visíveis</span>
            )}
          </div>
        </div>
      )}

      {monitoring && isMarketClosed && (
        <div
          role="alert"
          data-testid="chart-closed-banner"
          className="mb-3 rounded-lg bg-rose-500/15 border border-rose-500/40 px-3 py-2 text-xs text-rose-200 leading-relaxed"
        >
          <strong>Mercado fechado ou indisponível para {asset}:</strong>{' '}
          {assetError
            ? `${assetError} Os demais ativos monitorados continuam atualizando normalmente.`
            : 'o gráfico exibe apenas o último histórico congelado e não está atualizando ao vivo. Nenhum sinal ou ordem será disparado até a abertura oficial do mercado.'}
        </div>
      )}

      {!isMarketClosed && assetError && (
        <div
          role="alert"
          data-testid="chart-error-banner"
          className="mb-3 rounded-lg bg-amber-500/15 border border-amber-500/40 px-3 py-2 text-xs text-amber-200 leading-relaxed"
        >
          <strong>Alerta em {asset}:</strong> {assetError}
        </div>
      )}

      {!hasData ? (
        <div
          data-testid="chart-empty-state"
          className="h-[264px] rounded-lg bg-[#0B1019] border border-slate-800/70 flex flex-col items-center justify-center text-center px-4"
        >
          <p className="text-sm font-medium text-slate-300">
            {!asset
              ? 'Nenhum ativo adicionado'
              : assetError
                ? `Sem velas disponíveis para ${asset}`
                : canSyncAssetOnServer
                  ? `Sem fluxo individual de ${asset} no servidor externo`
                  : monitoring
                    ? `Aguardando velas de ${asset}...`
                    : 'Monitoramento pausado'}
          </p>
          <p className="text-xs text-slate-500 mt-1 max-w-md">
            {!asset
              ? 'Adicione um ou mais ativos no painel Monitor à esquerda para visualizar o gráfico de velas.'
              : assetError
                ? `${assetError} Selecione outro ativo na grade acima ou substitua este ativo no painel Monitor.`
                : canSyncAssetOnServer
                  ? `O servidor externo está transmitindo apenas um ativo por vez. Os dados foram isolados para não clonar outro ativo em ${asset}.`
                  : 'Conecte-se e clique em Iniciar para acompanhar as velas OHLC, indicadores e alertas em tempo real.'}
          </p>
          {canSyncAssetOnServer && onSyncAssetOnServer && asset && (
            <button
              type="button"
              disabled={syncingAsset}
              onClick={onSyncAssetOnServer}
              data-testid="sync-asset-on-server-btn"
              className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${syncingAsset ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {syncingAsset ? 'Sincronizando...' : `Sincronizar ${asset} no servidor`}
            </button>
          )}
        </div>
      ) : (
        <div className="rounded-lg bg-[#0B1019] border border-slate-800/70 overflow-hidden">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={`Gráfico de velas recentes de ${asset}`}
            className="w-full h-[264px] block"
          >
            {gridLevels.map((price, idx) => {
              const y = toY(price);
              return (
                <g key={idx}>
                  <line
                    x1={padLeft}
                    x2={width - padRight}
                    y1={y}
                    y2={y}
                    stroke="#1E293B"
                    strokeDasharray="3 4"
                    strokeWidth="1"
                  />
                  <text
                    x={width - padRight + 8}
                    y={y + 3.5}
                    fill="#64748B"
                    fontSize="10"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {formatPrice(price, asset)}
                  </text>
                </g>
              );
            })}

            {lastCandle && (
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={toY(lastCandle.close)}
                y2={toY(lastCandle.close)}
                stroke={getCandleDirection(lastCandle) === 'BEAR' ? '#F43F5E' : '#10B981'}
                strokeOpacity="0.35"
                strokeDasharray="2 3"
                strokeWidth="1"
              />
            )}

            {recent.map((candle, index) => {
              const dir = getCandleDirection(candle);
              const color =
                dir === 'BULL' ? '#10B981' : dir === 'BEAR' ? '#EF4444' : '#94A3B8';

              const xCenter = padLeft + (index + 0.5) * slotWidth;
              const yHigh = toY(candle.high);
              const yLow = toY(candle.low);
              const yOpen = toY(candle.open);
              const yClose = toY(candle.close);
              const rectY = Math.min(yOpen, yClose);
              const rectH = Math.max(2, Math.abs(yClose - yOpen));

              return (
                <g key={`${candle.to}-${index}`}>
                  <line
                    x1={xCenter}
                    x2={xCenter}
                    y1={yHigh}
                    y2={yLow}
                    stroke={color}
                    strokeWidth="1.4"
                    strokeOpacity="0.85"
                  />
                  <rect
                    x={xCenter - bodyWidth / 2}
                    y={rectY}
                    width={bodyWidth}
                    height={rectH}
                    rx="1.2"
                    fill={color}
                  />
                  {(index === 0 || index === recent.length - 1 || index % xLabelStep === 0) && (
                    <text
                      x={xCenter}
                      y={height - 6}
                      textAnchor="middle"
                      fill="#475569"
                      fontSize="9"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {formatTime(candle.to)}
                    </text>
                  )}
                </g>
              );
            })}

            {alignedPlots.map((pl) => {
              const offset = recent.length - pl.values.length;
              let pathD = '';
              let inSegment = false;

              for (let i = 0; i < pl.values.length; i++) {
                const v = pl.values[i];
                if (typeof v !== 'number' || !Number.isFinite(v)) {
                  inSegment = false;
                  continue;
                }
                const barIdx = offset + i;
                const x = padLeft + (barIdx + 0.5) * slotWidth;
                const y = Math.max(padTop, Math.min(height - padBottom, toY(v)));
                pathD += `${inSegment ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)} `;
                inSegment = true;
              }

              if (!pathD) return null;
              return (
                <path
                  key={pl.name}
                  d={pathD.trim()}
                  fill="none"
                  stroke={pl.color}
                  strokeWidth={Math.min(2.5, Math.max(1.1, pl.width * 0.85))}
                  strokeOpacity="0.9"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              );
            })}

            {/* Broker-style Script & Signal Alerts Overlay */}
            {positionedMarkers.map((marker) => {
              const candle = recent[marker.barIndex];
              if (!candle) return null;

              const xCenter = padLeft + (marker.barIndex + 0.5) * slotWidth;
              const clampedX = Math.max(padLeft + 18, Math.min(width - padRight - 18, xCenter));
              const yHigh = toY(candle.high);
              const yLow = toY(candle.low);
              const stackOffset = marker.stackLevel * 18;

              if (marker.kind === 'signal') {
                const isUp = marker.placement === 'below';
                const tipY = isUp
                  ? Math.min(height - 26, yLow + 5 + stackOffset)
                  : Math.max(14, yHigh - 5 - stackOffset);
                const arrowPoints = isUp
                  ? `${xCenter},${tipY} ${xCenter - 5.5},${tipY + 8} ${xCenter + 5.5},${tipY + 8}`
                  : `${xCenter},${tipY} ${xCenter - 5.5},${tipY - 8} ${xCenter + 5.5},${tipY - 8}`;
                const badgeW = Math.max(28, marker.label.length * 5.8 + 8);
                const badgeY = isUp
                  ? Math.min(height - 20, tipY + 9)
                  : Math.max(4, tipY - 21);

                return (
                  <g
                    key={marker.key}
                    data-testid={`chart-shape-${marker.direction?.toLowerCase() ?? 'signal'}`}
                  >
                    <title>{marker.tooltip}</title>
                    <polygon
                      points={arrowPoints}
                      fill={marker.color}
                      stroke="#090D14"
                      strokeWidth="1"
                    />
                    <rect
                      x={clampedX - badgeW / 2}
                      y={badgeY}
                      width={badgeW}
                      height={12}
                      rx="3"
                      fill="#090D14"
                      fillOpacity="0.92"
                      stroke={marker.color}
                      strokeWidth="0.9"
                    />
                    <text
                      x={clampedX}
                      y={badgeY + 8.7}
                      textAnchor="middle"
                      fill={marker.color}
                      fontSize="8"
                      fontWeight="700"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {marker.label}
                    </text>
                  </g>
                );
              }

              if (marker.kind === 'result') {
                const isWin = marker.label.includes('WIN');
                const isLoss = marker.label.includes('LOSS');
                const fillBg = isWin ? '#065F46' : isLoss ? '#9F1239' : '#334155';
                const strokeCol = isWin ? '#34D399' : isLoss ? '#FB7185' : '#94A3B8';
                const badgeW = Math.max(26, marker.label.length * 5.8 + 8);
                const badgeY =
                  marker.placement === 'below'
                    ? Math.min(height - 20, yLow + 6 + stackOffset)
                    : Math.max(4, yHigh - 18 - stackOffset);

                return (
                  <g key={marker.key} data-testid="chart-shape-result">
                    <title>{marker.tooltip}</title>
                    <rect
                      x={clampedX - badgeW / 2}
                      y={badgeY}
                      width={badgeW}
                      height={12}
                      rx="3"
                      fill={fillBg}
                      stroke={strokeCol}
                      strokeWidth="0.9"
                    />
                    <text
                      x={clampedX}
                      y={badgeY + 8.7}
                      textAnchor="middle"
                      fill="#F8FAFC"
                      fontSize="7.8"
                      fontWeight="700"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {marker.label}
                    </text>
                  </g>
                );
              }

              // Pattern marker (e.g., ENG, MRT, PIN, EST)
              const isBelow = marker.placement === 'below';
              const diamondY = isBelow
                ? Math.min(height - 26, yLow + 6 + stackOffset)
                : Math.max(12, yHigh - 6 - stackOffset);
              const diamondPoints = `${xCenter},${diamondY - 3.5} ${xCenter + 3.5},${diamondY} ${xCenter},${diamondY + 3.5} ${xCenter - 3.5},${diamondY}`;
              const tagW = Math.max(24, marker.label.length * 5.6 + 8);
              const tagY = isBelow
                ? Math.min(height - 20, diamondY + 5)
                : Math.max(3, diamondY - 16);

              return (
                <g key={marker.key} data-testid="chart-shape-pattern">
                  <title>{marker.tooltip}</title>
                  <polygon
                    points={diamondPoints}
                    fill={marker.color}
                    stroke="#090D14"
                    strokeWidth="0.8"
                  />
                  <rect
                    x={clampedX - tagW / 2}
                    y={tagY}
                    width={tagW}
                    height={11}
                    rx="2.5"
                    fill="#090D14"
                    fillOpacity="0.9"
                    stroke={marker.color}
                    strokeOpacity="0.85"
                    strokeWidth="0.8"
                  />
                  <text
                    x={clampedX}
                    y={tagY + 8}
                    textAnchor="middle"
                    fill={marker.color}
                    fontSize="7.5"
                    fontWeight="600"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {marker.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      {hasData && conditionsSummary && (
        <div
          data-testid="chart-conditions-summary"
          className="mt-4 rounded-lg bg-[#0B1019] border border-slate-800/90 p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-semibold text-slate-200">
                Critérios na Última Vela Fechada
              </h3>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                {formatTime(conditionsSummary.candleTo)} · Vela{' '}
                <strong
                  className={
                    conditionsSummary.candleDirection === 'BULL'
                      ? 'text-emerald-400'
                      : conditionsSummary.candleDirection === 'BEAR'
                        ? 'text-rose-400'
                        : 'text-slate-300'
                  }
                >
                  {conditionsSummary.candleDirection === 'BULL'
                    ? 'Alta'
                    : conditionsSummary.candleDirection === 'BEAR'
                      ? 'Baixa'
                      : 'Doji'}
                </strong>
              </span>
            </div>

            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px] text-slate-400">
                {conditionsSummary.strategyLabel}
              </span>
              {conditionsSummary.signalDirection === 'CALL' ? (
                <span
                  data-testid="conditions-verdict"
                  className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                >
                  CALL CONFIRMADO ({conditionsSummary.callMetCount}/{conditionsSummary.callTotalCount})
                </span>
              ) : conditionsSummary.signalDirection === 'PUT' ? (
                <span
                  data-testid="conditions-verdict"
                  className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40"
                >
                  PUT CONFIRMADO ({conditionsSummary.putMetCount}/{conditionsSummary.putTotalCount})
                </span>
              ) : (
                <span
                  data-testid="conditions-verdict"
                  className="font-mono text-[11px] font-medium px-2 py-0.5 rounded bg-slate-800/80 text-slate-300 border border-slate-700"
                >
                  Sem sinal · CALL {conditionsSummary.callMetCount}/{conditionsSummary.callTotalCount} · PUT{' '}
                  {conditionsSummary.putMetCount}/{conditionsSummary.putTotalCount}
                </span>
              )}
            </div>
          </div>

          {conditionsSummary.sharedConditions.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {conditionsSummary.sharedConditions.map((item: StrategyConditionItem) => (
                <span
                  key={item.id}
                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] ${
                    item.met
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                      : 'bg-slate-900/70 border-slate-800 text-slate-400'
                  }`}
                >
                  {item.met ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                  )}
                  <span>{item.label}</span>
                  {item.detail && (
                    <span className="font-mono text-[10px] opacity-80">({item.detail})</span>
                  )}
                </span>
              ))}
            </div>
          )}

          <div className="mt-2.5 grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* CALL checklist */}
            <div
              className={`rounded-lg border p-2.5 ${
                conditionsSummary.signalDirection === 'CALL'
                  ? 'bg-emerald-950/25 border-emerald-500/40'
                  : 'bg-[#111722]/70 border-slate-800/80'
              }`}
            >
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-emerald-400">
                  Condições CALL
                </span>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {conditionsSummary.callMetCount}/{conditionsSummary.callTotalCount} atendidas
                </span>
              </div>
              <ul className="space-y-1">
                {conditionsSummary.callConditions.map((item: StrategyConditionItem) => (
                  <li
                    key={item.id}
                    className={`flex items-start justify-between gap-2 text-[11px] ${
                      item.met ? 'text-slate-100' : 'text-slate-500'
                    }`}
                  >
                    <span className="inline-flex items-start gap-1.5 min-w-0">
                      {item.met ? (
                        <CheckCircle2
                          className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                      ) : (
                        <XCircle
                          className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.detail && (
                      <span className="font-mono text-[10px] text-slate-400 shrink-0 tabular-nums">
                        {item.detail}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>

            {/* PUT checklist */}
            <div
              className={`rounded-lg border p-2.5 ${
                conditionsSummary.signalDirection === 'PUT'
                  ? 'bg-rose-950/25 border-rose-500/40'
                  : 'bg-[#111722]/70 border-slate-800/80'
              }`}
            >
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-rose-400">
                  Condições PUT
                </span>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {conditionsSummary.putMetCount}/{conditionsSummary.putTotalCount} atendidas
                </span>
              </div>
              <ul className="space-y-1">
                {conditionsSummary.putConditions.map((item: StrategyConditionItem) => (
                  <li
                    key={item.id}
                    className={`flex items-start justify-between gap-2 text-[11px] ${
                      item.met ? 'text-slate-100' : 'text-slate-500'
                    }`}
                  >
                    <span className="inline-flex items-start gap-1.5 min-w-0">
                      {item.met ? (
                        <CheckCircle2
                          className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                      ) : (
                        <XCircle
                          className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.detail && (
                      <span className="font-mono text-[10px] text-slate-400 shrink-0 tabular-nums">
                        {item.detail}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
