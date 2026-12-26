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
  { label: string; dotClass: string; textClass: string }
> = {
  disconnected: {
    label: 'Desconectado',
    dotClass: 'bg-slate-500',
    textClass: 'text-slate-400',
  },
  connected: {
    label: 'Conectado',
    dotClass: 'bg-emerald-400',
    textClass: 'text-emerald-300',
  },
  monitoring: {
    label: 'Ao vivo · 1s',
    dotClass: 'bg-emerald-400',
    textClass: 'text-emerald-300',
  },
  error: {
    label: 'Erro',
    dotClass: 'bg-rose-500',
    textClass: 'text-rose-300',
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
    <header className="lg:sticky lg:top-0 z-30 border-b border-slate-800/80 bg-[#0B101A]/95 backdrop-blur-md">
      {/* Compact Account Mode Strip */}
      <div
        data-testid="account-mode-banner"
        className={`border-b transition-colors ${
          isReal
            ? 'bg-rose-950/90 border-rose-500/50'
            : 'bg-[#0D1526] border-slate-800/80'
        }`}
      >
        <div className="max-w-[1440px] mx-auto px-3 sm:px-6 py-2 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            {isReal ? (
              <span className="inline-flex items-center gap-1.5 font-bold text-rose-100 truncate">
                <AlertOctagon className="w-4 h-4 text-rose-400 shrink-0" aria-hidden="true" />
                <span className="sm:hidden">REAL</span>
                <span className="hidden sm:inline">CONTA REAL — DINHEIRO REAL</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 font-semibold text-blue-300 truncate">
                <ShieldCheck className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
                <span className="sm:hidden">PRACTICE</span>
                <span className="hidden sm:inline">CONTA PRACTICE (TREINO)</span>
              </span>
            )}

            <span
              data-testid="header-account-balance"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono font-bold tabular-nums text-xs shrink-0 ${
                isReal ? 'bg-rose-900/70 text-white' : 'bg-[#070A10] text-slate-100 border border-slate-800'
              }`}
            >
              <Wallet className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              {balance !== null ? formatCurrency(balance) : '$ —'}
            </span>
          </div>

          {isReal ? (
            <button
              type="button"
              onClick={onSwitchToPractice}
              disabled={switchingAccount}
              data-testid="switch-to-practice-btn"
              className="min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white hover:bg-slate-100 text-rose-950 text-[11px] font-bold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 shrink-0"
            >
              <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Practice</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onRequestRealMode}
              disabled={switchingAccount}
              data-testid="switch-to-real-btn"
              className="min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 shrink-0"
            >
              <ArrowRightLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="sm:hidden">Real</span>
              <span className="hidden sm:inline">Trocar para REAL</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Header Row */}
      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-blue-600/15 border border-blue-500/30 flex items-center justify-center shrink-0">
            <Activity className="w-4 h-4 sm:w-5 sm:h-5 text-blue-400" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold tracking-tight text-slate-100 leading-tight truncate">
              IQ Signal Monitor
            </h1>
            <div className="flex items-center gap-2 text-[11px] mt-0.5">
              <span
                role="status"
                aria-live="polite"
                className={`inline-flex items-center gap-1.5 font-medium ${status.textClass}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${status.dotClass}`} aria-hidden="true" />
                <span data-testid="connection-status-label">{status.label}</span>
              </span>
              {connectionState === 'monitoring' && (
                <span
                  data-testid="header-monitoring-clock"
                  className="inline-flex items-center gap-1 font-mono text-sky-300 tabular-nums"
                >
                  <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                  {formatElapsedDuration(monitoringElapsedSec)}
                </span>
              )}
              {connectionState === 'monitoring' && lastPollTime && (
                <span className="hidden sm:inline font-mono text-slate-500 tabular-nums">
                  {lastPollTime}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Mode Switcher */}
        <div
          role="group"
          aria-label="Selecionar modo de operação do servidor"
          className="inline-flex items-center p-0.5 rounded-xl bg-[#070A10] border border-slate-800"
        >
          <button
            type="button"
            aria-pressed={mode === 'backend'}
            onClick={() => onModeChange('backend')}
            data-testid="mode-backend-btn"
            className={`min-h-[36px] px-2.5 sm:px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              mode === 'backend'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <span className="sm:hidden">IQ Real</span>
            <span className="hidden sm:inline">Conexão Real (IQ)</span>
          </button>
          <button
            type="button"
            aria-pressed={mode === 'simulation'}
            onClick={() => onModeChange('simulation')}
            data-testid="mode-simulation-btn"
            className={`min-h-[36px] inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
              mode === 'simulation'
                ? 'bg-amber-600 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Radio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="sm:hidden">Simular</span>
            <span className="hidden sm:inline">Simulação</span>
          </button>
        </div>
      </div>
    </header>
  );
}
