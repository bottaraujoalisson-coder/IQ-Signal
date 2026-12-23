import { useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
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
      className="bg-[#111722] border border-slate-800/90 rounded-xl overflow-hidden"
    >
      <div className="p-4 sm:p-5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="signals-table-title" className="text-sm font-semibold text-slate-100">
            Histórico de Sinais e Ordens
          </h2>
          <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
            {filteredSignals.length} de {signals.length} registros exibidos · WIN / LOSS enviados ao Telegram
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Filtrar sinais por ativo, script ou ordem"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Ativo, script, ID..."
              className="w-36 sm:w-44 rounded-lg bg-[#0B1019] border border-slate-800 pl-8 pr-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div
            role="group"
            aria-label="Filtrar sinais por direção"
            className="inline-flex items-center p-0.5 rounded-lg bg-[#0B1019] border border-slate-800"
          >
            {(['ALL', 'CALL', 'PUT'] as const).map((option) => {
              const active = directionFilter === option;
              return (
                <button
                  key={option}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setDirectionFilter(option)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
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
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-400 hover:text-slate-200 border border-slate-800 hover:border-slate-700 rounded-lg transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Limpar</span>
            </button>
          )}
        </div>
      </div>

      <div className="overflow-x-auto">
        {filteredSignals.length === 0 ? (
          <div className="py-10 px-6 text-center">
            <p className="text-sm font-medium text-slate-300">
              {signals.length === 0
                ? 'Nenhum sinal disparado ainda'
                : 'Nenhum sinal corresponde ao filtro aplicado'}
            </p>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              {signals.length === 0
                ? 'Os sinais disparam no fechamento completo da vela e são atualizados aqui com o ID da ordem, resultado WIN/LOSS e entrega no Telegram.'
                : 'Limpe o filtro de busca ou selecione "Todos" para visualizar todos os sinais capturados.'}
            </p>
          </div>
        ) : (
          <table className="w-full text-left border-collapse" data-testid="signals-table">
            <thead>
              <tr className="border-b border-slate-800/90 bg-[#0D131E] text-xs font-medium text-slate-400">
                <th scope="col" className="py-2.5 px-3.5 whitespace-nowrap">
                  Horário
                </th>
                <th scope="col" className="py-2.5 px-3.5 whitespace-nowrap">
                  Ativo
                </th>
                <th scope="col" className="py-2.5 px-3.5 whitespace-nowrap">
                  TF
                </th>
                <th scope="col" className="py-2.5 px-3.5 whitespace-nowrap">
                  Direção
                </th>
                <th scope="col" className="py-2.5 px-3.5 text-right whitespace-nowrap">
                  Preço
                </th>
                <th scope="col" className="py-2.5 px-3.5 whitespace-nowrap">
                  Ordem Executada
                </th>
                <th scope="col" className="py-2.5 px-3.5 whitespace-nowrap">
                  Resultado
                </th>
                <th scope="col" className="py-2.5 px-3.5 text-right whitespace-nowrap">
                  Telegram
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 text-sm">
              {filteredSignals.map((sig) => {
                const res = sig.result ?? 'PENDING';
                return (
                  <tr key={sig.id} className="hover:bg-[#161E2E]/70 transition-colors">
                    <td className="py-2.5 px-3.5 font-mono text-xs text-slate-300 tabular-nums whitespace-nowrap">
                      <span>{formatTime(sig.timestamp)}</span>
                      {typeof sig.trigger_seconds_left === 'number' && (
                        <span className="block text-[10px] text-slate-500">
                          {sig.trigger_seconds_left === 0
                            ? 'Fechamento'
                            : `-${sig.trigger_seconds_left}s vela`}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3.5 whitespace-nowrap">
                      <span className="font-mono text-xs font-semibold text-slate-100 block">
                        {sig.asset}
                      </span>
                      <span className="font-mono text-[10px] text-cyan-300/80 block max-w-[125px] truncate">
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
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold font-mono bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                          <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                          CALL
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold font-mono bg-rose-500/15 text-rose-400 border border-rose-500/30">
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
                        <div className="flex flex-col items-start gap-0.5">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-500/15 border border-blue-500/30 font-mono text-[11px] font-semibold text-blue-300">
                            #{sig.order_id}
                          </span>
                          {(sig.market_type || sig.account_mode) && (
                            <span className="font-mono text-[10px] text-slate-500 uppercase">
                              {[sig.market_type, sig.account_mode].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </div>
                      ) : sig.order_error ? (
                        <div
                          title={sig.order_error}
                          className="flex flex-col items-start gap-0.5 max-w-[165px]"
                        >
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-[11px] font-medium text-rose-300">
                            Falha na Ordem
                          </span>
                          <span className="text-[10px] text-rose-400/80 truncate max-w-[165px]">
                            {sig.order_error}
                          </span>
                        </div>
                      ) : (
                        <span className="text-xs text-slate-500">Somente Sinal</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3.5 whitespace-nowrap">
                      {res === 'WIN' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-bold font-mono bg-emerald-500/15 text-emerald-400 border border-emerald-500/35">
                          WIN
                          {typeof sig.pnl === 'number' && (
                            <span className="text-[10px] font-medium">
                              ({formatSignedCurrency(sig.pnl)})
                            </span>
                          )}
                        </span>
                      ) : res === 'LOSS' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-bold font-mono bg-rose-500/15 text-rose-400 border border-rose-500/35">
                          LOSS
                          {typeof sig.pnl === 'number' && (
                            <span className="text-[10px] font-medium">
                              ({formatSignedCurrency(sig.pnl)})
                            </span>
                          )}
                        </span>
                      ) : res === 'TIE' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold font-mono bg-slate-700/40 text-slate-300 border border-slate-600/50">
                          <Minus className="w-3 h-3" aria-hidden="true" />
                          Empate
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium bg-amber-500/10 text-amber-300 border border-amber-500/30">
                          <Clock className="w-3 h-3" aria-hidden="true" />
                          Aguardando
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
                          className="inline-flex flex-col items-end text-xs font-medium text-rose-400"
                        >
                          <span className="inline-flex items-center gap-1">
                            <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            Falha
                          </span>
                          {sig.telegram_error && (
                            <span className="text-[10px] font-normal text-rose-300/80 max-w-[140px] truncate">
                              {sig.telegram_error}
                            </span>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
