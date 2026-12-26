import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type TouchEvent,
  type WheelEvent,
} from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Radio,
  RefreshCw,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  DEFAULT_CHART_BARS,
  MAX_CHART_BARS,
  MIN_CHART_BARS,
  type Candle,
  type ClosedCandleConditionsSummary,
  type ScriptPlotLine,
  type ScriptShapeEvent,
  type SignalDirection,
  type SignalItem,
  type StrategyConditionItem,
  type StrategyType,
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
import { computeChartPanWindow } from '../core/chartNavigation';

interface CandleVisualizerProps {
  candles: Candle[];
  plots?: ScriptPlotLine[];
  shapes?: ScriptShapeEvent[];
  signals?: SignalItem[];
  conditionsSummary?: ClosedCandleConditionsSummary | null;
  closedCandleCount?: number;
  visibleBars?: number;
  onChangeVisibleBars?: (bars: number) => void;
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

function clampBars(val: number): number {
  if (!Number.isFinite(val)) return DEFAULT_CHART_BARS;
  return Math.max(MIN_CHART_BARS, Math.min(MAX_CHART_BARS, Math.round(val)));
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
  visibleBars = DEFAULT_CHART_BARS,
  onChangeVisibleBars,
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
  const clampedBars = clampBars(visibleBars);
  const [panOffset, setPanOffset] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const pinchStartRef = useRef<{ dist: number; startBars: number } | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startOffset: number;
    width: number;
    lockedAxis: 'x' | 'y' | null;
  } | null>(null);

  useEffect(() => {
    setPanOffset(0);
  }, [asset, timeframe]);

  const panWindow = computeChartPanWindow(candles.length, clampedBars, panOffset);
  const canPanLeft = panWindow.clampedPanOffset < panWindow.maxPanOffset;
  const canPanRight = panWindow.clampedPanOffset > 0;
  const panStep = Math.max(2, Math.round(clampedBars * 0.25));

  const updatePanOffset = (nextOffset: number) => {
    const computed = computeChartPanWindow(candles.length, clampedBars, nextOffset);
    setPanOffset(computed.clampedPanOffset);
  };

  const stepPan = (delta: number) => {
    setPanOffset(
      (prev) => computeChartPanWindow(candles.length, clampedBars, prev + delta).clampedPanOffset,
    );
  };

  const setBars = (next: number) => {
    const clamped = clampBars(next);
    if (onChangeVisibleBars && clamped !== clampedBars) {
      onChangeVisibleBars(clamped);
    }
  };

  const handleWheelZoom = (e: WheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) >= 4) {
      if (panWindow.maxPanOffset > 0) {
        e.preventDefault();
        stepPan(e.deltaX > 0 ? -3 : 3);
      }
      return;
    }
    if (!onChangeVisibleBars) return;
    if (Math.abs(e.deltaY) < 4) return;
    e.preventDefault();
    const step = e.deltaY > 0 ? 4 : -4;
    setBars(clampedBars + step);
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (pinchStartRef.current || panWindow.maxPanOffset <= 0) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startOffset: panWindow.clampedPanOffset,
      width: e.currentTarget.clientWidth || 320,
      lockedAxis: null,
    };
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (pinchStartRef.current) {
      dragRef.current = null;
      setIsDragging(false);
      return;
    }

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (drag.lockedAxis === null) {
      if (Math.hypot(dx, dy) < 6) return;
      if (Math.abs(dx) >= Math.abs(dy)) {
        drag.lockedAxis = 'x';
        setIsDragging(true);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointer events without active capture
        }
      } else {
        drag.lockedAxis = 'y';
        return;
      }
    }

    if (drag.lockedAxis !== 'x') return;
    const effectivePlotPx = Math.max(120, drag.width * 0.85);
    const barsPerPx = clampedBars / effectivePlotPx;
    const deltaBars = Math.round(dx * barsPerPx);
    updatePanOffset(drag.startOffset + deltaBars);
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      dragRef.current = null;
      setIsDragging(false);
    }
  };

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      dragRef.current = null;
      setIsDragging(false);
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartRef.current = {
        dist: Math.hypot(dx, dy),
        startBars: clampedBars,
      };
    }
  };

  const handleTouchMove = (e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchStartRef.current && onChangeVisibleBars) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      if (dist > 10 && pinchStartRef.current.dist > 10) {
        const scale = pinchStartRef.current.dist / dist;
        setBars(pinchStartRef.current.startBars * scale);
      }
    }
  };

  const handleTouchEnd = () => {
    pinchStartRef.current = null;
  };

  const recent = candles.slice(panWindow.startIndex, panWindow.endIndex);
  const { closedCandles: closedRecent, formingCandle } = splitClosedAndFormingCandles(recent);
  const hasTrailingFormingBar =
    panWindow.isLive &&
    (Boolean(formingCandle) ||
      (typeof closedCandleCount === 'number' && closedCandleCount < candles.length));
  const maxClosedVisibleIdx = hasTrailingFormingBar ? recent.length - 2 : recent.length - 1;
  const isMarketClosed = marketOpen === false;
  const streak = calculateConsecutiveStreak(closedRecent);
  const lastCandle = recent[recent.length - 1];

  const width = 760;
  const height = 280;
  const padLeft = 12;
  const padRight = 76;
  const padTop = 36;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const c of recent) {
    if (c.low < minPrice) minPrice = c.low;
    if (c.high > maxPrice) maxPrice = c.high;
  }

  const alignedPlots = plots.map((pl) => {
    const baseStart = candles.length - pl.values.length;
    return {
      ...pl,
      values: recent.map((_, vIdx) => {
        const pIdx = panWindow.startIndex + vIdx - baseStart;
        return pIdx >= 0 && pIdx < pl.values.length ? pl.values[pIdx] : null;
      }),
    };
  });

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

  const slotCount = Math.max(recent.length, MIN_CHART_BARS);
  const slotWidth = plotW / slotCount;
  const bodyWidth = Math.max(2.4, Math.min(28, slotWidth * 0.62));

  const gridLevels = [0, 0.33, 0.66, 1].map((t) => yMax - t * ySpan);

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
      } else {
        const shiftedIdx = sh.barIndex - panWindow.startIndex;
        if (shiftedIdx >= 0 && shiftedIdx < recent.length) {
          barIdx = shiftedIdx;
        }
      }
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
          ? '#10B981'
          : sh.direction === 'PUT'
            ? '#F43F5E'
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

    if (strategy === 'custom_backend' || strategy === 'consecutive_3') {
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

  const aboveCountByBar = new Map<number, number>();
  const belowCountByBar = new Map<number, number>();
  const positionedMarkers = chartMarkers.map((marker) => {
    const stackMap = marker.placement === 'above' ? aboveCountByBar : belowCountByBar;
    const stackLevel = stackMap.get(marker.barIndex) ?? 0;
    stackMap.set(marker.barIndex, stackLevel + 1);
    return { ...marker, stackLevel };
  });

  const xLabelStep =
    recent.length > 75 ? 16 : recent.length > 45 ? 10 : recent.length > 22 ? 5 : 2;

  return (
    <section
      aria-labelledby="candle-stream-title"
      className="bg-[#101520] border border-slate-800/80 rounded-2xl p-3.5 sm:p-5"
    >
      {/* Top Info Bar */}
      <div className="flex flex-wrap items-start justify-between gap-2.5 mb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 id="candle-stream-title" className="text-sm sm:text-base font-bold text-slate-100 truncate">
              {asset || 'Gráfico de Velas'}
            </h2>
            {asset && (
              <span className="font-mono text-xs font-semibold text-blue-300">
                {formatTimeframeShort(timeframe)}
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5 font-mono tabular-nums truncate">
            {!asset
              ? 'Nenhum ativo selecionado'
              : recent.length > 0
                ? `${recent.length} de ${clampedBars} velas${
                    totalLoadedCandles && totalLoadedCandles > recent.length
                      ? ` · ${totalLoadedCandles} em memória`
                      : ''
                  }`
                : 'Aguardando velas...'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {monitoring && (
            <span
              data-testid="chart-monitoring-clock"
              className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-sky-300 tabular-nums"
            >
              <Clock className="w-3.5 h-3.5 text-sky-400 shrink-0" aria-hidden="true" />
              {formatElapsedDuration(monitoringElapsedSec)}
            </span>
          )}

          {monitoring && isMarketClosed ? (
            <span
              data-testid="chart-market-closed-badge"
              className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-md bg-rose-500/20 text-rose-300 border border-rose-500/40"
            >
              FECHADO
            </span>
          ) : (
            monitoring &&
            typeof secondsToClose === 'number' && (
              <span
                data-testid="chart-countdown"
                className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded-md bg-[#070A10] text-slate-200 border border-slate-800 tabular-nums"
              >
                {formatCountdown(secondsToClose)}
              </span>
            )
          )}

          {strategy === 'quadcode_script' ? (
            <span className="font-mono text-[11px] text-blue-300 font-semibold">
              {scriptName || 'Script JS'}
              {lastPattern ? ` · ${lastPattern}` : ''}
            </span>
          ) : strategy === 'sma100_macd_rsi' ? (
            <span className="font-mono text-[11px] text-amber-300 font-semibold">
              SMA 100 + MACD + RSI
            </span>
          ) : strategy === 'consecutive_candles' ? (
            <span
              className={`font-mono text-[11px] font-semibold tabular-nums ${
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
          ) : strategy === 'consecutive_3' ? (
            <span className="font-mono text-[11px] text-amber-300 font-semibold">
              Velas 3x (Backend)
            </span>
          ) : strategy === 'custom_backend' ? (
            <span className="font-mono text-[11px] text-blue-300 font-semibold">
              Score Pro V5 (Backend)
            </span>
          ) : null}
        </div>
      </div>

      {/* Free Dynamic Zoom Bar (10 to 100 candles — touch slider + buttons + wheel + pinch) */}
      <div
        role="group"
        aria-label="Zoom livre do gráfico (10 a 100 velas)"
        data-testid="chart-zoom-controls"
        className="mb-3 flex items-center gap-2 rounded-xl bg-[#070A10] border border-slate-800/90 px-2.5 py-1.5"
      >
        <button
          type="button"
          onClick={() => setBars(clampedBars - 5)}
          disabled={clampedBars <= MIN_CHART_BARS}
          data-testid="chart-zoom-in-btn"
          aria-label="Aumentar zoom (menos velas na tela)"
          title="Aumentar zoom (menos velas)"
          className="min-w-[40px] min-h-[40px] sm:min-w-[32px] sm:min-h-[32px] inline-flex items-center justify-center rounded-lg bg-[#101520] hover:bg-slate-800 border border-slate-800 text-slate-200 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
        >
          <ZoomIn className="w-4 h-4" aria-hidden="true" />
        </button>

        <div className="flex-1 min-w-0 flex items-center gap-2.5 px-1">
          <span className="hidden sm:inline font-mono text-[10px] text-slate-500 tabular-nums shrink-0">
            {MIN_CHART_BARS}
          </span>
          <input
            type="range"
            min={MIN_CHART_BARS}
            max={MAX_CHART_BARS}
            step={1}
            value={clampedBars}
            onChange={(e) => setBars(Number(e.target.value))}
            aria-label="Quantidade de velas visíveis no gráfico"
            data-testid="chart-zoom-slider"
            className="w-full h-2 accent-blue-500 cursor-pointer"
          />
          <span className="hidden sm:inline font-mono text-[10px] text-slate-500 tabular-nums shrink-0">
            {MAX_CHART_BARS}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setBars(clampedBars + 5)}
          disabled={clampedBars >= MAX_CHART_BARS}
          data-testid="chart-zoom-out-btn"
          aria-label="Diminuir zoom (mais velas na tela)"
          title="Diminuir zoom (mais velas)"
          className="min-w-[40px] min-h-[40px] sm:min-w-[32px] sm:min-h-[32px] inline-flex items-center justify-center rounded-lg bg-[#101520] hover:bg-slate-800 border border-slate-800 text-slate-200 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
        >
          <ZoomOut className="w-4 h-4" aria-hidden="true" />
        </button>

        <span
          data-testid="chart-zoom-readout"
          className="font-mono text-xs font-semibold text-blue-300 tabular-nums min-w-[60px] text-right shrink-0"
        >
          {clampedBars} velas
        </span>
      </div>

      {/* Horizontal History Pan Controls (walk inside loaded candle limit) */}
      {hasData && (
        <div
          role="group"
          aria-label="Navegar pelo histórico de velas carregadas"
          data-testid="chart-pan-controls"
          className="mb-3 flex items-center justify-between gap-2 rounded-xl bg-[#070A10] border border-slate-800/90 px-2.5 py-1.5"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => stepPan(panStep)}
              disabled={!canPanLeft}
              data-testid="chart-pan-left"
              aria-label="Voltar no histórico do gráfico"
              title="Voltar no histórico"
              className="min-w-[38px] min-h-[38px] sm:min-w-[30px] sm:min-h-[30px] inline-flex items-center justify-center rounded-lg bg-[#101520] hover:bg-slate-800 border border-slate-800 text-slate-200 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => stepPan(-panStep)}
              disabled={!canPanRight}
              data-testid="chart-pan-right"
              aria-label="Avançar no histórico do gráfico"
              title="Avançar para velas mais recentes"
              className="min-w-[38px] min-h-[38px] sm:min-w-[30px] sm:min-h-[30px] inline-flex items-center justify-center rounded-lg bg-[#101520] hover:bg-slate-800 border border-slate-800 text-slate-200 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
            >
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>

            <span
              data-testid="chart-pan-readout"
              className={`font-mono text-[11px] font-semibold tabular-nums truncate pl-1 ${
                panWindow.isLive ? 'text-emerald-400' : 'text-amber-300'
              }`}
            >
              {panWindow.isLive
                ? panWindow.maxPanOffset > 0
                  ? `Ao vivo · arraste (${candles.length}v)`
                  : 'Ao vivo'
                : `Histórico -${panWindow.clampedPanOffset}v (${formatTime(recent[0].to)}–${formatTime(
                    recent[recent.length - 1].to,
                  )})`}
            </span>
          </div>

          {!panWindow.isLive && (
            <button
              type="button"
              onClick={() => setPanOffset(0)}
              data-testid="chart-pan-live"
              className="min-h-[34px] sm:min-h-[28px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/45 text-[11px] font-mono font-bold text-emerald-300 transition-colors cursor-pointer shrink-0"
            >
              <Radio className="w-3 h-3" aria-hidden="true" />
              Ao vivo
            </button>
          )}
        </div>
      )}

      {alignedPlots.length > 0 && hasData && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2 text-[11px] font-mono text-slate-400">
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

      {hasData && (
        <div
          data-testid="chart-script-alerts-bar"
          className="flex flex-wrap items-center justify-between gap-2 mb-2.5 px-3 py-1.5 rounded-xl bg-[#070A10] border border-slate-800/80 text-[11px] font-mono"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1 text-emerald-400 tabular-nums">
              <span aria-hidden="true">▲</span>
              <span>CALL {callMarkerCount}</span>
            </span>
            <span className="inline-flex items-center gap-1 text-rose-400 tabular-nums">
              <span aria-hidden="true">▼</span>
              <span>PUT {putMarkerCount}</span>
            </span>
            {patternMarkerCount > 0 && (
              <span className="inline-flex items-center gap-1 text-amber-300 tabular-nums">
                <span aria-hidden="true">◆</span>
                <span>{patternMarkerCount}</span>
              </span>
            )}
            {resultMarkerCount > 0 && (
              <span className="inline-flex items-center gap-1 text-sky-300 tabular-nums">
                <span>W/L {resultMarkerCount}</span>
              </span>
            )}
          </div>

          <div className="text-slate-400 truncate">
            {latestMarker ? (
              <span>
                Último:{' '}
                <strong style={{ color: latestMarker.color }} className="font-semibold">
                  {latestMarker.label}
                </strong>{' '}
                ({formatTime(recent[latestMarker.barIndex].to)})
              </span>
            ) : hiddenOlderSignalsCount > 0 ? (
              <button
                type="button"
                onClick={() => setBars(MAX_CHART_BARS)}
                className="text-blue-400 hover:text-blue-300 underline cursor-pointer"
              >
                +{hiddenOlderSignalsCount} alerta(s) (ver 100v)
              </button>
            ) : (
              <span>Sem sinal nas velas visíveis</span>
            )}
          </div>
        </div>
      )}

      {monitoring && isMarketClosed && (
        <div
          role="alert"
          data-testid="chart-closed-banner"
          className="mb-3 rounded-xl bg-rose-500/15 border border-rose-500/40 px-3 py-2 text-xs text-rose-200 leading-relaxed"
        >
          <strong>Mercado fechado ({asset}):</strong>{' '}
          {assetError
            ? `${assetError} Os demais ativos continuam normalmente.`
            : 'histórico congelado até a abertura oficial do mercado.'}
        </div>
      )}

      {!isMarketClosed && assetError && (
        <div
          role="alert"
          data-testid="chart-error-banner"
          className="mb-3 rounded-xl bg-amber-500/15 border border-amber-500/40 px-3 py-2 text-xs text-amber-200 leading-relaxed"
        >
          <strong>Alerta em {asset}:</strong> {assetError}
        </div>
      )}

      {!hasData ? (
        <div
          data-testid="chart-empty-state"
          className="h-[260px] sm:h-[280px] rounded-xl bg-[#070A10] border border-slate-800/80 flex flex-col items-center justify-center text-center px-4"
        >
          <p className="text-sm font-semibold text-slate-200">
            {!asset
              ? 'Nenhum ativo selecionado'
              : assetError
                ? `Sem velas disponíveis para ${asset}`
                : canSyncAssetOnServer
                  ? `Sem fluxo individual de ${asset}`
                  : monitoring
                    ? `Carregando velas de ${asset}...`
                    : 'Monitoramento pausado'}
          </p>
          <p className="text-xs text-slate-400 mt-1.5 max-w-sm leading-relaxed">
            {!asset
              ? 'Adicione ativos na aba Ativos ou Estratégia para acompanhar o gráfico em tempo real.'
              : assetError
                ? `${assetError} Selecione outro ativo na grade.`
                : canSyncAssetOnServer
                  ? `O servidor está focado em outro ativo. Clique abaixo para sincronizar ${asset}.`
                  : 'Conecte sua conta (ou use Simulação) e toque em Iniciar para abrir o gráfico ao vivo.'}
          </p>
          {canSyncAssetOnServer && onSyncAssetOnServer && asset && (
            <button
              type="button"
              disabled={syncingAsset}
              onClick={onSyncAssetOnServer}
              data-testid="sync-asset-on-server-btn"
              className="mt-3 min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${syncingAsset ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {syncingAsset ? 'Sincronizando...' : `Sincronizar ${asset}`}
            </button>
          )}
        </div>
      ) : (
        <div
          onWheel={handleWheelZoom}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          data-testid="chart-viewport"
          className={`rounded-xl bg-[#070A10] border border-slate-800/80 overflow-hidden touch-pan-y select-none ${
            panWindow.maxPanOffset > 0
              ? isDragging
                ? 'cursor-grabbing'
                : 'cursor-grab'
              : ''
          }`}
        >
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={`Gráfico de ${recent.length} velas de ${asset}`}
            className="w-full h-auto sm:h-[290px] block"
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
                    stroke="#172033"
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
                strokeOpacity="0.4"
                strokeDasharray="2 3"
                strokeWidth="1"
              />
            )}

            {recent.map((candle, index) => {
              const dir = getCandleDirection(candle);
              const color =
                dir === 'BULL' ? '#10B981' : dir === 'BEAR' ? '#F43F5E' : '#94A3B8';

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
                    strokeWidth={clampedBars <= 24 ? '1.8' : '1.3'}
                    strokeOpacity="0.9"
                  />
                  <rect
                    x={xCenter - bodyWidth / 2}
                    y={rectY}
                    width={bodyWidth}
                    height={rectH}
                    rx={clampedBars <= 25 ? '2' : '1.2'}
                    fill={color}
                  />
                  {(index === 0 || index === recent.length - 1 || index % xLabelStep === 0) && (
                    <text
                      x={xCenter}
                      y={height - 6}
                      textAnchor="middle"
                      fill="#64748B"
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
                  strokeWidth={Math.min(2.5, Math.max(1.2, pl.width * 0.9))}
                  strokeOpacity="0.9"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              );
            })}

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
                      stroke="#070A10"
                      strokeWidth="1"
                    />
                    <rect
                      x={clampedX - badgeW / 2}
                      y={badgeY}
                      width={badgeW}
                      height={12}
                      rx="3"
                      fill="#070A10"
                      fillOpacity="0.94"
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
                    stroke="#070A10"
                    strokeWidth="0.8"
                  />
                  <rect
                    x={clampedX - tagW / 2}
                    y={tagY}
                    width={tagW}
                    height={11}
                    rx="2.5"
                    fill="#070A10"
                    fillOpacity="0.92"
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
          className="mt-3.5 rounded-xl bg-[#070A10] border border-slate-800/80 p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/70">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-semibold text-slate-200">
                Última Vela Fechada
              </h3>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                {formatTime(conditionsSummary.candleTo)} ·{' '}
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

            {conditionsSummary.signalDirection === 'CALL' ? (
              <span
                data-testid="conditions-verdict"
                className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
              >
                CALL ({conditionsSummary.callMetCount}/{conditionsSummary.callTotalCount})
              </span>
            ) : conditionsSummary.signalDirection === 'PUT' ? (
              <span
                data-testid="conditions-verdict"
                className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-md bg-rose-500/20 text-rose-300 border border-rose-500/40"
              >
                PUT ({conditionsSummary.putMetCount}/{conditionsSummary.putTotalCount})
              </span>
            ) : (
              <span
                data-testid="conditions-verdict"
                className="font-mono text-[11px] text-slate-400 tabular-nums"
              >
                CALL {conditionsSummary.callMetCount}/{conditionsSummary.callTotalCount} · PUT{' '}
                {conditionsSummary.putMetCount}/{conditionsSummary.putTotalCount}
              </span>
            )}
          </div>

          {conditionsSummary.sharedConditions.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {conditionsSummary.sharedConditions.map((item: StrategyConditionItem) => (
                <span
                  key={item.id}
                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] ${
                    item.met
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                      : 'bg-[#101520] border-slate-800 text-slate-400'
                  }`}
                >
                  {item.met ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-slate-600 shrink-0" aria-hidden="true" />
                  )}
                  <span>{item.label}</span>
                  {item.detail && (
                    <span className="font-mono text-[10px] opacity-80">({item.detail})</span>
                  )}
                </span>
              ))}
            </div>
          )}

          <div className="mt-2.5 grid grid-cols-1 md:grid-cols-2 gap-2.5">
            <div
              className={`rounded-xl border p-2.5 ${
                conditionsSummary.signalDirection === 'CALL'
                  ? 'bg-emerald-950/25 border-emerald-500/40'
                  : 'bg-[#101520]/80 border-slate-800/80'
              }`}
            >
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-emerald-400">
                  CALL
                </span>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {conditionsSummary.callMetCount}/{conditionsSummary.callTotalCount}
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
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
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

            <div
              className={`rounded-xl border p-2.5 ${
                conditionsSummary.signalDirection === 'PUT'
                  ? 'bg-rose-950/25 border-rose-500/40'
                  : 'bg-[#101520]/80 border-slate-800/80'
              }`}
            >
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-rose-400">
                  PUT
                </span>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {conditionsSummary.putMetCount}/{conditionsSummary.putTotalCount}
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
                        <CheckCircle2 className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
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
