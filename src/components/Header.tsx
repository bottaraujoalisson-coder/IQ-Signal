import { Activity, AlertOctagon, ArrowRightLeft, Clock, Radio, ShieldCheck, Wallet } from 'lucide-react';
import { formatCurrency, formatElapsedDuration } from '../core/strategy';
import type { AccountMode, AppMode, ConnectionState } from '../types';

interface HeaderProps {
  mode: AppMode;
  onModeChange: (next: AppMode) => void;
  connectionState: ConnectionState;
  lastPollTime: string | null;
  monitoringElapsedSec: number;
  accountMode: AccountMode;
  balance: number | null;
  switchingAccount: boolean;
  onRequestRealMode: () => void;
  onSwitchToPractice: () => void;
}

const STATUS_META: Record<
  ConnectionState,
  { label: string; dotClass: string; textClass: string; borderClass: string; bgClass: string }
> = {
  disconnected: {
    label: 'Desconectado',
    dotClass: 'bg-slate-500',
    textClass: 'text-slate-300',
    borderClass: 'border-slate-700/80',
    bgClass: 'bg-slate-900/70',
  },
  connected: {
    label: 'Conectado',
    dotClass: 'bg-emerald-400',
    textClass: 'text-emerald-300',
    borderClass: 'border-emerald-500/30',
    bgClass: 'bg-emerald-500/10',
  },
  monitoring: {
    label: 'Monitorando · 1s',
    dotClass: 'bg-emerald-400 animate-pulse',
    textClass: 'text-emerald-300',
    borderClass: 'border-emerald-500/40',
    bgClass: 'bg-emerald-500/15',
  },
  error: {
    label: 'Erro',
    dotClass: 'bg-rose-500',
    textClass: 'text-rose-300',
    borderClass: 'border-rose-500/40',
    bgClass: 'bg-rose-500/10',
  },
};

export function Header({
  mode,
  onModeChange,
  connectionState,
  lastPollTime,
  monitoringElapsedSec,
  accountMode,
  balance,
  switchingAccount,
  onRequestRealMode,
  onSwitchToPractice,
}: HeaderProps) {
  const status = STATUS_META[connectionState];
  const isReal = accountMode === 'REAL';

  return (
    <header className="md:sticky md:top-0 z-30 border-b border-slate-800/90 bg-[#0B1019]/95 backdrop-blur-md">
      {/* Dynamic Account Mode Bar — PRACTICE (default) vs REAL (red high-visibility alert) */}
      <div
        data-testid="account-mode-banner"
        className={`border-b transition-colors ${
          isReal
            ? 'bg-rose-950/90 border-rose-500/60'
            : 'bg-blue-950/45 border-blue-500/25'
        }`}
      >
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            {isReal ? (
              <span className="inline-flex items-center gap-1.5 font-bold tracking-wide text-rose-100">
                <AlertOctagon className="w-4 h-4 text-rose-400 shrink-0" aria-hidden="true" />
                <span>CONTA REAL ATIVA — OPERAÇÕES COM DINHEIRO REAL</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 font-semibold tracking-wide text-amber-300">
                <ShieldCheck className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
                <span>CONTA PRACTICE (TREINAMENTO)</span>
              </span>
            )}

            <span
              data-testid="header-account-balance"
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md font-mono font-semibold tabular-nums border ${
                isReal
                  ? 'bg-rose-900/60 border-rose-400/40 text-white'
                  : 'bg-[#0F172A] border-blue-500/30 text-blue-200'
              }`}
            >
              <Wallet className="w-3.5 h-3.5 opacity-80 shrink-0" aria-hidden="true" />
              <span>Saldo: {balance !== null ? formatCurrency(balance) : '$ —'}</span>
            </span>
          </div>

          <div className="flex items-center gap-2">
            {isReal ? (
              <button
                type="button"
                onClick={onSwitchToPractice}
                disabled={switchingAccount}
                data-testid="switch-to-practice-btn"
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-white hover:bg-slate-100 text-rose-950 text-xs font-bold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Voltar para PRACTICE</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onRequestRealMode}
                disabled={switchingAccount}
                data-testid="switch-to-real-btn"
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md border border-rose-500/45 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Trocar para Conta REAL</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Header Row */}
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-blue-600/15 border border-blue-500/30 flex items-center justify-center shrink-0">
            <Activity className="w-5 h-5 text-blue-400" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-100 leading-tight truncate">
              IQ Signal Monitor
            </h1>
            <p className="text-xs text-slate-400 truncate">
              Leitura em tempo real · Disparo no fechamento da vela · Telegram WIN/LOSS &amp; Auto-Trade opcional
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
          {/* Status Indicator */}
          <div
            role="status"
            aria-live="polite"
            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap ${status.bgClass} ${status.borderClass} ${status.textClass}`}
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${status.dotClass}`} aria-hidden="true" />
            <span data-testid="connection-status-label">{status.label}</span>
            {connectionState === 'monitoring' && lastPollTime && (
              <span className="font-mono text-[11px] text-emerald-300/75 border-l border-emerald-500/25 pl-2 tabular-nums">
                {lastPollTime}
              </span>
            )}
          </div>

          {/* Active Monitoring Uptime Clock */}
          {connectionState === 'monitoring' && (
            <div
              data-testid="header-monitoring-clock"
              aria-label="Tempo ativo de monitoramento"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-cyan-500/40 bg-cyan-950/35 text-cyan-200 text-xs font-mono font-semibold whitespace-nowrap tabular-nums"
            >
              <Clock className="w-3.5 h-3.5 text-cyan-400 shrink-0" aria-hidden="true" />
              <span className="text-[11px] font-sans font-medium text-cyan-300/80">Ativo:</span>
              <span>{formatElapsedDuration(monitoringElapsedSec)}</span>
            </div>
          )}

          {/* Segmented Mode Toggle */}
          <div
            role="group"
            aria-label="Selecionar modo de operação do servidor"
            className="inline-flex items-center p-0.5 rounded-lg bg-[#111722] border border-slate-800"
          >
            <button
              type="button"
              aria-pressed={mode === 'backend'}
              onClick={() => onModeChange('backend')}
              data-testid="mode-backend-btn"
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'backend'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Conexão Real (IQ)
            </button>
            <button
              type="button"
              aria-pressed={mode === 'simulation'}
              onClick={() => onModeChange('simulation')}
              data-testid="mode-simulation-btn"
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'simulation'
                  ? 'bg-amber-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Radio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Simulação (Offline)
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
