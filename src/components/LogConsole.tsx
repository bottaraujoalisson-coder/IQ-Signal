import { useMemo, useState } from 'react';
import { Terminal, Trash2 } from 'lucide-react';
import type { LogEntry, LogLevel } from '../types';

interface LogConsoleProps {
  logs: LogEntry[];
  onClear: () => void;
}

type LogFilter = 'all' | LogLevel;

const LEVEL_STYLES: Record<LogLevel, { label: string; className: string }> = {
  info: { label: 'INFO', className: 'text-sky-400' },
  success: { label: 'OK', className: 'text-emerald-400' },
  warning: { label: 'AVISO', className: 'text-amber-400' },
  error: { label: 'ERRO', className: 'text-rose-400' },
};

export function LogConsole({ logs, onClear }: LogConsoleProps) {
  const [filter, setFilter] = useState<LogFilter>('all');

  const visibleLogs = useMemo(() => {
    if (filter === 'all') return logs;
    return logs.filter((entry) => entry.level === filter);
  }, [logs, filter]);

  return (
    <section
      aria-labelledby="log-console-title"
      className="bg-[#111722] border border-slate-800/90 rounded-xl overflow-hidden"
    >
      <div className="px-4 sm:px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Terminal className="w-4 h-4 text-slate-400" aria-hidden="true" />
          <h2 id="log-console-title" className="text-sm font-semibold text-slate-100">
            Console de Logs
          </h2>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            ({visibleLogs.length})
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label="Filtrar logs por nível"
            className="inline-flex items-center p-0.5 rounded-lg bg-[#0B1019] border border-slate-800"
          >
            {(
              [
                { value: 'all', label: 'Todos' },
                { value: 'error', label: 'Erros' },
                { value: 'warning', label: 'Avisos' },
                { value: 'success', label: 'Sucesso' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={filter === opt.value}
                onClick={() => setFilter(opt.value)}
                className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  filter === opt.value
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onClear}
            disabled={logs.length === 0}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-400 hover:text-slate-200 border border-slate-800 hover:border-slate-700 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Limpar logs</span>
          </button>
        </div>
      </div>

      <div
        data-testid="log-console"
        className="bg-[#0B1019] h-52 overflow-y-auto p-3.5 font-mono text-xs leading-relaxed space-y-1.5"
      >
        {visibleLogs.length === 0 ? (
          <p className="text-slate-600">
            Nenhum evento registrado para o filtro selecionado. Eventos de conexão, polling e
            erros de CORS/rede aparecerão aqui.
          </p>
        ) : (
          visibleLogs.map((entry) => {
            const levelMeta = LEVEL_STYLES[entry.level];
            return (
              <div
                key={entry.id}
                className="flex items-start gap-2 border-b border-slate-900/80 pb-1.5 last:border-b-0 last:pb-0"
              >
                <span className="text-slate-500 tabular-nums shrink-0">{entry.timestamp}</span>
                <span className={`font-semibold w-11 shrink-0 ${levelMeta.className}`}>
                  {levelMeta.label}
                </span>
                <span className="text-slate-500 shrink-0">[{entry.source}]</span>
                <span className="text-slate-300 break-words min-w-0">{entry.message}</span>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
