import { useEffect, useState } from 'react';
import { AlertTriangle, ShieldAlert, X } from 'lucide-react';

interface AccountModeModalProps {
  open: boolean;
  loading: boolean;
  onCancel: () => void;
  onConfirmReal: () => void;
}

export function AccountModeModal({
  open,
  loading,
  onCancel,
  onConfirmReal,
}: AccountModeModalProps) {
  const [typedWord, setTypedWord] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    if (open) {
      setTypedWord('');
      setAcknowledged(false);
    }
  }, [open]);

  if (!open) return null;

  const canConfirm = typedWord.trim() === 'REAL' && acknowledged && !loading;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="real-account-modal-title"
      data-testid="real-account-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-md rounded-xl bg-[#111722] border border-rose-500/50 shadow-2xl overflow-hidden">
        <div className="bg-rose-950/70 border-b border-rose-500/40 px-5 py-4 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h2 id="real-account-modal-title" className="text-sm font-bold text-rose-100">
                Confirmação Dupla — Ativar Conta REAL
              </h2>
              <p className="text-xs text-rose-200/80 mt-0.5">
                Atenção: esta ação habilita operações com dinheiro real na corretora.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            aria-label="Fechar modal de confirmação"
            className="p-1 rounded-md text-rose-200/70 hover:text-white hover:bg-rose-500/20 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 p-3 flex items-start gap-2.5 text-xs text-rose-200 leading-relaxed">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Ao trocar para a <strong>Conta REAL</strong>, caso o modo{' '}
              <strong>Sinais + Auto-Trade</strong> seja iniciado, ordens reais serão enviadas com
              seu saldo real até o limite de Stop Win ou Stop Loss configurado.
            </span>
          </div>

          <div>
            <label
              htmlFor="confirm-real-word"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              Digite exatamente <span className="font-mono font-bold text-rose-400">REAL</span> para
              liberar a troca:
            </label>
            <input
              id="confirm-real-word"
              data-testid="confirm-real-input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={typedWord}
              onChange={(e) => setTypedWord(e.target.value)}
              placeholder="Digite REAL"
              className="w-full rounded-lg bg-[#0B1019] border border-slate-700 px-3 py-2 text-sm font-mono uppercase tracking-wider text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-500"
            />
          </div>

          <label className="flex items-start gap-2.5 rounded-lg bg-[#0B1019] border border-slate-800 p-3 cursor-pointer">
            <input
              type="checkbox"
              data-testid="confirm-real-checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded accent-rose-500 cursor-pointer shrink-0"
            />
            <span className="text-xs text-slate-300 leading-relaxed">
              Estou ciente de que a Conta REAL envolve dinheiro real e risco de perda financeira, e
              assumo total responsabilidade pelas configurações de Auto-Trade e gerenciamento de risco.
            </span>
          </label>

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={loading}
              data-testid="cancel-real-btn"
              className="px-3.5 py-2 rounded-lg border border-slate-700 bg-slate-800/70 hover:bg-slate-800 text-xs font-semibold text-slate-200 transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancelar (Manter PRACTICE)
            </button>
            <button
              type="button"
              onClick={onConfirmReal}
              disabled={!canConfirm}
              data-testid="confirm-real-btn"
              className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-bold text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {loading ? 'Alterando...' : 'Confirmar Conta REAL'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
