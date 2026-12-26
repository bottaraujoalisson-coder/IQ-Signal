import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  HelpCircle,
  Minus,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { SignalDirection, SignalItem } from '../types';
import {
  formatPrice,
  formatSignedCurrency,
  formatTime,
  formatTimeframeShort,
  getExpirationMinutesForTimeframe,
} from '../core/strategy';

interface SignalsTableProps {
  signals: SignalItem[];
  onClearSignals?: () => void;
  canClear: boolean;
}

type DirectionFilter = 'ALL' | SignalDirection;

function formatPnlBadgeText(pnl: number | null | undefined, estimated?: boolean): string {
  if (typeof pnl !== 'number' || !Number.isFinite(pnl)) return '';
  const formatted = formatSignedCurrency(pnl);
  return estimated ? ` ~${formatted} (est.)` : ` ${formatted}`;
}

export function SignalsTable({ signals, onClearSignals, canClear }: SignalsTableProps) {
  const [directionFilter, setDirectionFilter] = useState<DirectionFilter>('ALL');
  const [searchTerm, setSearchTerm] = useState('');

  const filteredSignals = useMemo(() => {
    const query = searchTerm.trim().toUpperCase();
    return signals.filter((sig) => {
      if (directionFilter !== 'ALL' && sig.direction !== directionFilter) {
        return false;
      }
      if (query) {
        const assetMatch = sig.asset.toUpperCase().includes(query);
        const sourceMatch = (sig.source ?? '').toUpperCase().includes(query);
        const orderMatch = (sig.order_id ?? '').toUpperCase().includes(query);
        if (!assetMatch && !sourceMatch && !orderMatch) return false;
      }
      return true;
    });
  }, [signals, directionFilter, searchTerm]);

  return (
    <section
      aria-labelledby="signals-table-title"
      data-testid="signals-history-panel"
      className="bg-[#101520] border border-slate-800/80 rounded-2xl overflow-hidden"
    >
      <div className="p-4 sm:p-5 border-b border-slate-800/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 id="signals-table-title" className="text-sm font-bold text-slate-100">
            Histórico de Sinais e Ordens
          </h2>
          <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
            {filteredSignals.length} de {signals.length} registros · Alertas WIN / LOSS no Telegram
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 sm:flex-initial">
            <Search
              className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Filtrar sinais por ativo, script ou ordem"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Ativo, script, ID..."
              className="w-full sm:w-44 min-h-[40px] rounded-xl bg-[#070A10] border border-slate-800 pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div
            role="group"
            aria-label="Filtrar sinais por direção"
            className="inline-flex items-center p-0.5 rounded-xl bg-[#070A10] border border-slate-800"
          >
            {(['ALL', 'CALL', 'PUT'] as const).map((option) => {
              const active = directionFilter === option;
              return (
                <button
                  key={option}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setDirectionFilter(option)}
                  className={`min-h-[36px] px-2.5 py-1 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    active ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {option === 'ALL' ? 'Todos' : option}
                </button>
              );
            })}
          </div>

          {canClear && signals.length > 0 && onClearSignals && (
            <button
              type="button"
              onClick={onClearSignals}
              aria-label="Limpar histórico simulado"
              className="min-h-[40px] inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-400 hover:text-slate-200 border border-slate-800 rounded-xl transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Limpar</span>
            </button>
          )}
        </div>
      </div>

      {filteredSignals.length === 0 ? (
        <div className="py-10 px-6 text-center">
          <p className="text-sm font-semibold text-slate-300">
            {signals.length === 0
              ? 'Nenhum sinal disparado ainda'
              : 'Nenhum sinal corresponde ao filtro'}
          </p>
          <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
            {signals.length === 0
              ? 'Os sinais disparam no fechamento da vela e são registrados aqui com ID da ordem, WIN/LOSS e entrega no Telegram.'
              : 'Limpe a busca ou toque em "Todos" para ver todos os sinais.'}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile Card Feed (Zero Horizontal Scroll) */}
          <div className="md:hidden divide-y divide-slate-800/70" data-testid="signals-mobile-list">
            {filteredSignals.map((sig) => {
              const res = sig.result ?? 'PENDING';
              const isRunning = res === 'PENDING';
              const pnlText = formatPnlBadgeText(sig.pnl, sig.pnl_estimated);
              return (
                <div
                  key={sig.id}
                  className={`p-3.5 space-y-2 ${
                    isRunning
                      ? sig.direction === 'CALL'
                        ? 'bg-emerald-950/20 border-l-2 border-l-emerald-500'
                        : 'bg-rose-950/20 border-l-2 border-l-rose-500'
                      : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {sig.direction === 'CALL' ? (
                        <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-lg text-xs font-bold font-mono bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 shrink-0">
                          <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                          CALL
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-lg text-xs font-bold font-mono bg-rose-500/15 text-rose-400 border border-rose-500/30 shrink-0">
                          <ArrowDownRight className="w-3.5 h-3.5" aria-hidden="true" />
                          PUT
                        </span>
                      )}
                      <span className="font-mono text-sm font-bold text-slate-100 truncate">
                        {sig.asset}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400 shrink-0">
                        {formatTimeframeShort(sig.timeframe)}
                      </span>
                    </div>

                    {res === 'WIN' ? (
                      <span
                        title={sig.pnl_estimated ? 'P&L estimado pelo fechamento da vela' : undefined}
                        className="font-mono text-xs font-bold px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-400 border border-emerald-500/35 shrink-0"
                      >
                        WIN{pnlText}
                      </span>
                    ) : res === 'LOSS' ? (
                      <span
                        title={sig.pnl_estimated ? 'P&L estimado pelo fechamento da vela' : undefined}
                        className="font-mono text-xs font-bold px-2 py-0.5 rounded-lg bg-rose-500/15 text-rose-400 border border-rose-500/35 shrink-0"
                      >
                        LOSS{pnlText}
                      </span>
                    ) : res === 'TIE' ? (
                      <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded-lg bg-slate-800 text-slate-300 shrink-0">
                        EMP
                      </span>
                    ) : res === 'FAILED' ? (
                      <span
                        title={sig.order_error || 'Ordem não executada na corretora'}
                        className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/35 shrink-0"
                      >
                        <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                        Não Executada
                      </span>
                    ) : res === 'UNKNOWN' ? (
                      <span
                        title="Resultado não confirmado pela corretora nem pelas velas"
                        className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold px-2 py-0.5 rounded-lg bg-slate-800 text-slate-300 border border-slate-700 shrink-0"
                      >
                        <HelpCircle className="w-3 h-3" aria-hidden="true" />
                        Indefinido
                      </span>
                    ) : (
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-lg shrink-0 ${
                          sig.direction === 'CALL'
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                        }`}
                      >
                        <Clock className="w-3 h-3 animate-pulse" aria-hidden="true" />
                        Rodando
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                    <span>
                      {formatTime(sig.timestamp)} · {formatPrice(sig.price, sig.asset)}
                    </span>
                    <span className="text-blue-300 truncate max-w-[150px]">
                      {sig.source || 'Estratégia'}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] pt-1">
                    {sig.order_executed && sig.order_id ? (
                      <span className="font-mono text-blue-300">
                        Ordem #{sig.order_id}
                      </span>
                    ) : sig.order_error ? (
                      <span title={sig.order_error} className="text-amber-300 truncate">
                        {sig.order_error}
                      </span>
                    ) : (
                      <span className="text-slate-500">Somente sinal</span>
                    )}

                    {sig.telegram_sent ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400 font-medium shrink-0">
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Telegram OK
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-rose-400 font-medium shrink-0">
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        Falha TG
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse" data-testid="signals-table">
              <thead>
                <tr className="border-b border-slate-800/90 bg-[#0A0F1A] text-xs font-medium text-slate-400">
                  <th scope="col" className="py-2.5 px-3.5 whitespace-nowrap">Horário</th>
                  <th scope="col" className="py-2.5 px-3.5 whitespace-nowrap">Ativo</th>
                  <th scope="col" className="py-2.5 px-3.5 whitespace-nowrap">TF</th>
                  <th scope="col" className="py-2.5 px-3.5 whitespace-nowrap">Direção</th>
                  <th scope="col" className="py-2.5 px-3.5 text-right whitespace-nowrap">Preço</th>
                  <th scope="col" className="py-2.5 px-3.5 whitespace-nowrap">Ordem</th>
                  <th scope="col" className="py-2.5 px-3.5 whitespace-nowrap">Resultado</th>
                  <th scope="col" className="py-2.5 px-3.5 text-right whitespace-nowrap">Telegram</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-sm">
                {filteredSignals.map((sig) => {
                  const res = sig.result ?? 'PENDING';
                  const isRunning = res === 'PENDING';
                  const pnlText = formatPnlBadgeText(sig.pnl, sig.pnl_estimated);
                  return (
                    <tr
                      key={sig.id}
                      className={`transition-colors ${
                        isRunning
                          ? sig.direction === 'CALL'
                            ? 'bg-emerald-950/20 hover:bg-emerald-950/30'
                            : 'bg-rose-950/20 hover:bg-rose-950/30'
                          : 'hover:bg-[#141C2B]/70'
                      }`}
                    >
                      <td className="py-2.5 px-3.5 font-mono text-xs text-slate-300 tabular-nums whitespace-nowrap">
                        <span>{formatTime(sig.timestamp)}</span>
                      </td>
                      <td className="py-2.5 px-3.5 whitespace-nowrap">
                        <span className="font-mono text-xs font-bold text-slate-100 block">{sig.asset}</span>
                        <span className="font-mono text-[10px] text-blue-300/80 block max-w-[130px] truncate">
                          {sig.source || 'Estratégia'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3.5 font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                        <span className="block text-slate-200">{formatTimeframeShort(sig.timeframe)}</span>
                        <span className="block text-[10px] text-slate-500">
                          Exp. {sig.expiration ?? getExpirationMinutesForTimeframe(sig.timeframe)}m
                        </span>
                      </td>
                      <td className="py-2.5 px-3.5 whitespace-nowrap">
                        {sig.direction === 'CALL' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-bold font-mono bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                            CALL
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-bold font-mono bg-rose-500/15 text-rose-400 border border-rose-500/30">
                            <ArrowDownRight className="w-3.5 h-3.5" aria-hidden="true" />
                            PUT
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3.5 text-right font-mono text-xs text-slate-200 tabular-nums whitespace-nowrap">
                        {formatPrice(sig.price, sig.asset)}
                      </td>
                      <td className="py-2.5 px-3.5 whitespace-nowrap">
                        {sig.order_executed && sig.order_id ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-blue-500/15 border border-blue-500/30 font-mono text-[11px] font-semibold text-blue-300">
                            #{sig.order_id}
                          </span>
                        ) : sig.order_error ? (
                          <span
                            title={sig.order_error}
                            className="inline-block max-w-[160px] truncate text-xs text-amber-300"
                          >
                            {sig.order_error}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-500">Sinal</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3.5 whitespace-nowrap">
                        {res === 'WIN' ? (
                          <span
                            title={sig.pnl_estimated ? 'P&L estimado pelo fechamento da vela' : undefined}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-bold font-mono bg-emerald-500/15 text-emerald-400 border border-emerald-500/35"
                          >
                            WIN{pnlText}
                          </span>
                        ) : res === 'LOSS' ? (
                          <span
                            title={sig.pnl_estimated ? 'P&L estimado pelo fechamento da vela' : undefined}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-bold font-mono bg-rose-500/15 text-rose-400 border border-rose-500/35"
                          >
                            LOSS{pnlText}
                          </span>
                        ) : res === 'TIE' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold font-mono bg-slate-800 text-slate-300">
                            <Minus className="w-3 h-3" aria-hidden="true" />
                            Empate
                          </span>
                        ) : res === 'FAILED' ? (
                          <div className="flex flex-col gap-0.5">
                            <span
                              title={sig.order_error || 'Ordem não executada na corretora'}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold font-mono bg-amber-500/15 text-amber-300 border border-amber-500/35 w-fit"
                            >
                              <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                              Não Executada
                            </span>
                            {sig.order_error && (
                              <span
                                title={sig.order_error}
                                className="text-[10px] text-slate-400 max-w-[180px] truncate"
                              >
                                {sig.order_error}
                              </span>
                            )}
                          </div>
                        ) : res === 'UNKNOWN' ? (
                          <span
                            title="Resultado não confirmado pela corretora nem pelas velas"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold font-mono bg-slate-800 text-slate-300 border border-slate-700"
                          >
                            <HelpCircle className="w-3 h-3" aria-hidden="true" />
                            Indefinido
                          </span>
                        ) : (
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold ${
                              sig.direction === 'CALL'
                                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35'
                                : 'bg-rose-500/15 text-rose-300 border border-rose-500/35'
                            }`}
                          >
                            <Clock className="w-3 h-3 animate-pulse" aria-hidden="true" />
                            Rodando
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                        {sig.telegram_sent ? (
                          <span className="inline-flex items-center justify-end gap-1 text-xs font-medium text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                            {sig.result_telegram_sent ? 'Sinal + Res.' : 'Enviado'}
                          </span>
                        ) : (
                          <span
                            title={sig.telegram_error || 'Falha ao enviar ao Telegram'}
                            className="inline-flex items-center justify-end gap-1 text-xs font-medium text-rose-400"
                          >
                            <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            Falha
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
