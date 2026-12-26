import { ArrowDownRight, ArrowUpRight, Clock, Minus, Trophy, TrendingUp, Wallet } from 'lucide-react';
import type { AccountMode, Candle, SignalItem } from '../types';
import {
  countSignalsToday,
  formatCountdown,
  formatCurrency,
  formatPrice,
  formatSignedCurrency,
  formatTimeframeShort,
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
  const resolvedCount = wins + losses;
  const winRate = resolvedCount > 0 ? Math.round((wins / resolvedCount) * 100) : null;

  const candleDelta = lastCandle !== undefined ? lastCandle.close - lastCandle.open : null;
  const decimals = getAssetDecimals(asset);

  return (
    <section
      aria-label="Métricas da conta e sinais em tempo real"
      className="grid grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-3"
    >
      {/* 1. Active Account Balance */}
      <div
        className={`rounded-2xl p-3 sm:p-4 border ${
          accountMode === 'REAL'
            ? 'bg-rose-950/20 border-rose-500/40'
            : 'bg-[#101520] border-slate-800/80'
        }`}
      >
        <div className="flex items-center justify-between gap-1.5">
          <p className="text-[11px] font-medium text-slate-400 truncate">Saldo</p>
          <span
            className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded ${
              accountMode === 'REAL'
                ? 'bg-rose-500/20 text-rose-300'
                : 'bg-blue-500/15 text-blue-300'
            }`}
          >
            {accountMode}
          </span>
        </div>
        <div className="mt-1.5 flex items-center gap-1.5">
          <Wallet className="w-3.5 h-3.5 text-slate-500 shrink-0 hidden sm:block" aria-hidden="true" />
          <p
            data-testid="kpi-balance"
            className="text-base sm:text-xl font-bold font-mono tabular-nums tracking-tight text-slate-100 truncate"
          >
            {balance !== null ? formatCurrency(balance) : '$ —'}
          </p>
        </div>
        <p className="mt-1 text-[11px] text-slate-500 truncate">
          {autoTrade ? 'Sinais + Auto-Trade' : 'Apenas Sinais'}
        </p>
      </div>

      {/* 2. Session P&L */}
      <div className="bg-[#101520] border border-slate-800/80 rounded-2xl p-3 sm:p-4">
        <div className="flex items-center justify-between gap-1.5">
          <p className="text-[11px] font-medium text-slate-400 truncate">P&amp;L Sessão</p>
          <TrendingUp className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
        </div>
        <p
          data-testid="kpi-session-pnl"
          className={`mt-1.5 text-base sm:text-xl font-bold font-mono tabular-nums tracking-tight truncate ${
            sessionPnl > 0
              ? 'text-emerald-400'
              : sessionPnl < 0
                ? 'text-rose-400'
                : 'text-slate-100'
          }`}
        >
          {formatSignedCurrency(sessionPnl)}
        </p>
        <p className="mt-1 text-[10px] sm:text-[11px] text-slate-500 font-mono tabular-nums truncate">
          +{formatCurrency(stopWin)} / -{formatCurrency(stopLoss)}
        </p>
      </div>

      {/* 3. Wins / Losses Scoreboard */}
      <div className="bg-[#101520] border border-slate-800/80 rounded-2xl p-3 sm:p-4">
        <div className="flex items-center justify-between gap-1.5">
          <p className="text-[11px] font-medium text-slate-400 truncate">Placar</p>
          <Trophy className="w-3.5 h-3.5 text-amber-400/80 shrink-0" aria-hidden="true" />
        </div>
        <div
          data-testid="kpi-win-loss"
          className="mt-1.5 flex items-baseline gap-1.5 font-mono tabular-nums"
        >
          <span className="text-base sm:text-xl font-bold text-emerald-400">{wins}W</span>
          <span className="text-slate-600 font-bold">/</span>
          <span className="text-base sm:text-xl font-bold text-rose-400">{losses}L</span>
          {ties > 0 && <span className="text-[11px] font-semibold text-slate-400">{ties}E</span>}
        </div>
        <p className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums truncate">
          {winRate !== null ? `${winRate}% (${resolvedCount})` : 'Sem resultados'}
        </p>
      </div>

      {/* 4. Focused Asset */}
      <div className="bg-[#101520] border border-slate-800/80 rounded-2xl p-3 sm:p-4">
        <div className="flex items-center justify-between gap-1.5">
          <p className="text-[11px] font-medium text-slate-400 truncate">Ativo</p>
          {monitoring && marketOpen === false ? (
            <span
              data-testid="kpi-closed-badge"
              className="font-mono text-[9px] font-bold px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300"
            >
              FECHADO
            </span>
          ) : (
            monitoring &&
            typeof secondsToClose === 'number' && (
              <span
                data-testid="kpi-countdown"
                className="inline-flex items-center gap-0.5 font-mono text-[10px] font-semibold text-slate-300 tabular-nums"
              >
                <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                {formatCountdown(secondsToClose)}
              </span>
            )
          )}
        </div>
        <p
          data-testid="kpi-asset"
          className="mt-1.5 text-base sm:text-xl font-bold font-mono tracking-tight text-slate-100 truncate"
        >
          {asset || 'Nenhum'}
        </p>
        <p className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums truncate">
          {asset
            ? `${formatTimeframeShort(timeframe)} · ${monitoring ? `${activeCount} ativos` : 'Em espera'}`
            : 'Adicione ativos'}
        </p>
      </div>

      {/* 5. Last Candle Close & Direction */}
      <div className="bg-[#101520] border border-slate-800/80 rounded-2xl p-3 sm:p-4">
        <div className="flex items-center justify-between gap-1.5">
          <p className="text-[11px] font-medium text-slate-400 truncate">Cotação</p>
          <span data-testid="kpi-direction" className="inline-flex items-center gap-0.5 text-[11px] font-semibold">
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
              <span className="text-slate-500">—</span>
            )}
          </span>
        </div>
        <p
          data-testid="kpi-price"
          className="mt-1.5 text-base sm:text-xl font-bold font-mono tabular-nums tracking-tight text-slate-100 truncate"
        >
          {formatPrice(lastCandle?.close, asset)}
        </p>
        <p className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums truncate">
          {candleDelta !== null
            ? `${candleDelta >= 0 ? '+' : ''}${candleDelta.toFixed(decimals)}`
            : 'Aguardando'}
        </p>
      </div>

      {/* 6. Signals Sent Today */}
      <div className="bg-[#101520] border border-slate-800/80 rounded-2xl p-3 sm:p-4">
        <p className="text-[11px] font-medium text-slate-400 truncate">Sinais Hoje</p>
        <p
          data-testid="kpi-signals-today"
          className="mt-1.5 text-base sm:text-xl font-bold font-mono tabular-nums tracking-tight text-slate-100"
        >
          {todayCount}
        </p>
        <p className="mt-1 text-[11px] text-slate-500 tabular-nums truncate">
          {signals.length > 0 ? `${telegramSentCount} no Telegram` : 'No fechamento'}
        </p>
      </div>
    </section>
  );
}
