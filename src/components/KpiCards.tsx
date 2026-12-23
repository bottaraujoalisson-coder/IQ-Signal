import { ArrowDownRight, ArrowUpRight, Clock, Minus, Trophy, TrendingUp, Wallet } from 'lucide-react';
import type { AccountMode, Candle, SignalItem } from '../types';
import {
  countSignalsToday,
  formatCountdown,
  formatCurrency,
  formatPrice,
  formatSignedCurrency,
  formatTimeframeLabel,
  getAssetDecimals,
  getCandleDirection,
} from '../core/strategy';

interface KpiCardsProps {
  accountMode: AccountMode;
  balance: number | null;
  sessionPnl: number;
  wins: number;
  losses: number;
  ties: number;
  autoTrade: boolean;
  stopWin: number;
  stopLoss: number;
  asset: string;
  timeframe: number;
  lastCandle: Candle | undefined;
  secondsToClose?: number;
  marketOpen?: boolean;
  signals: SignalItem[];
  monitoring: boolean;
  activeCount?: number;
}

export function KpiCards({
  accountMode,
  balance,
  sessionPnl,
  wins,
  losses,
  ties,
  autoTrade,
  stopWin,
  stopLoss,
  asset,
  timeframe,
  lastCandle,
  secondsToClose,
  marketOpen = true,
  signals,
  monitoring,
  activeCount = 0,
}: KpiCardsProps) {
  const direction = lastCandle ? getCandleDirection(lastCandle) : null;
  const todayCount = countSignalsToday(signals);
  const telegramSentCount = signals.filter((s) => s.telegram_sent).length;
  const telegramFailedCount = signals.length - telegramSentCount;
  const resolvedCount = wins + losses;
  const winRate = resolvedCount > 0 ? Math.round((wins / resolvedCount) * 100) : null;

  const candleDelta = lastCandle !== undefined ? lastCandle.close - lastCandle.open : null;
  const decimals = getAssetDecimals(asset);

  return (
    <section
      aria-label="Métricas da conta e sinais em tempo real"
      className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3"
    >
      {/* 1. Active Account Balance */}
      <div
        className={`rounded-xl p-4 border ${
          accountMode === 'REAL'
            ? 'bg-rose-950/20 border-rose-500/40'
            : 'bg-[#111722] border-slate-800/90'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-slate-400">Saldo da conta ativa</p>
          <span
            className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded border ${
              accountMode === 'REAL'
                ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                : 'bg-blue-500/15 border-blue-500/35 text-blue-300'
            }`}
          >
            {accountMode}
          </span>
        </div>
        <div className="mt-1.5 flex items-center gap-2">
          <Wallet className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
          <p
            data-testid="kpi-balance"
            className="text-xl font-bold font-mono tabular-nums tracking-tight text-slate-100"
          >
            {balance !== null ? formatCurrency(balance) : '$ —'}
          </p>
        </div>
        <p className="mt-1 text-xs text-slate-500 truncate">
          {autoTrade ? 'Modo: Sinais + Auto-Trade' : 'Modo: Apenas Sinais (Telegram)'}
        </p>
      </div>

      {/* 2. Session P&L */}
      <div className="bg-[#111722] border border-slate-800/90 rounded-xl p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-slate-400">Lucro / Prejuízo (P&amp;L) sessão</p>
          <TrendingUp className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
        </div>
        <p
          data-testid="kpi-session-pnl"
          className={`mt-1.5 text-xl font-bold font-mono tabular-nums tracking-tight ${
            sessionPnl > 0
              ? 'text-emerald-400'
              : sessionPnl < 0
                ? 'text-rose-400'
                : 'text-slate-100'
          }`}
        >
          {formatSignedCurrency(sessionPnl)}
        </p>
        <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
          Meta +{formatCurrency(stopWin)} · Limite -{formatCurrency(stopLoss)}
        </p>
      </div>

      {/* 3. Wins / Losses Scoreboard */}
      <div className="bg-[#111722] border border-slate-800/90 rounded-xl p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-slate-400">Placar Wins / Losses</p>
          <Trophy className="w-3.5 h-3.5 text-amber-400/80 shrink-0" aria-hidden="true" />
        </div>
        <div
          data-testid="kpi-win-loss"
          className="mt-1.5 flex items-baseline gap-2 font-mono tabular-nums"
        >
          <span className="text-xl font-bold text-emerald-400">{wins}W</span>
          <span className="text-slate-600 font-bold">/</span>
          <span className="text-xl font-bold text-rose-400">{losses}L</span>
          {ties > 0 && <span className="text-xs font-semibold text-slate-400">({ties}E)</span>}
        </div>
        <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
          {winRate !== null ? `Assertividade ${winRate}% (${resolvedCount} finalizados)` : 'Aguardando resultados'}
        </p>
      </div>

      {/* 4. Focused Asset + Pre-close Countdown */}
      <div className="bg-[#111722] border border-slate-800/90 rounded-xl p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-slate-400">Ativo em foco</p>
          {monitoring && marketOpen === false ? (
            <span
              data-testid="kpi-closed-badge"
              className="inline-flex items-center font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40"
            >
              FECHADO
            </span>
          ) : (
            monitoring &&
            typeof secondsToClose === 'number' && (
              <span
                data-testid="kpi-countdown"
                className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded tabular-nums bg-slate-800/80 text-slate-300 border border-slate-700"
              >
                <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                {formatCountdown(secondsToClose)}
              </span>
            )
          )}
        </div>
        <p
          data-testid="kpi-asset"
          className="mt-1.5 text-xl font-bold font-mono tracking-tight text-slate-100 truncate"
        >
          {asset || 'Nenhum ativo'}
        </p>
        <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums truncate">
          {asset
            ? `${formatTimeframeLabel(timeframe)} · ${
                monitoring
                  ? marketOpen === false
                    ? 'Mercado fechado'
                    : `${activeCount} ativo${activeCount === 1 ? '' : 's'} · 1s`
                  : 'Em espera'
              }`
            : 'Adicione ativos no painel Monitor'}
        </p>
      </div>

      {/* 5. Last Candle Close & Direction */}
      <div className="bg-[#111722] border border-slate-800/90 rounded-xl p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-slate-400">Última vela e direção</p>
          <span data-testid="kpi-direction" className="inline-flex items-center gap-1 text-xs font-semibold">
            {direction === 'BULL' ? (
              <>
                <ArrowUpRight className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                <span className="text-emerald-400">Alta</span>
              </>
            ) : direction === 'BEAR' ? (
              <>
                <ArrowDownRight className="w-3.5 h-3.5 text-rose-400" aria-hidden="true" />
                <span className="text-rose-400">Baixa</span>
              </>
            ) : direction === 'DOJI' ? (
              <>
                <Minus className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                <span className="text-slate-300">Doji</span>
              </>
            ) : (
              <span className="text-slate-500">Aguardando</span>
            )}
          </span>
        </div>
        <p
          data-testid="kpi-price"
          className="mt-1.5 text-xl font-bold font-mono tabular-nums tracking-tight text-slate-100"
        >
          {formatPrice(lastCandle?.close, asset)}
        </p>
        <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums truncate">
          {candleDelta !== null
            ? `Var ${candleDelta >= 0 ? '+' : ''}${candleDelta.toFixed(decimals)} · Máx ${formatPrice(
                lastCandle?.high,
                asset,
              )}`
            : 'Aguardando leitura de vela'}
        </p>
      </div>

      {/* 6. Signals Sent Today */}
      <div className="bg-[#111722] border border-slate-800/90 rounded-xl p-4">
        <p className="text-xs font-medium text-slate-400">Sinais disparados hoje</p>
        <p
          data-testid="kpi-signals-today"
          className="mt-1.5 text-xl font-bold font-mono tabular-nums tracking-tight text-slate-100"
        >
          {todayCount}
        </p>
        <p className="mt-1 text-xs text-slate-500 tabular-nums truncate">
          {signals.length > 0
            ? `Telegram: ${telegramSentCount} enviados · ${telegramFailedCount} falhas`
            : 'Disparo automático no fechamento da vela'}
        </p>
      </div>
    </section>
  );
}
