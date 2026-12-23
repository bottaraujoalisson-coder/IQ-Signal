import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Code2,
  FlaskConical,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { CONFLUENCIA_TOTAL_V3_CODE } from '../core/defaultScripts';
import type { QuadCodeScriptDefinition, ScriptEvaluationResult } from '../types';

interface ScriptManagerModalProps {
  open: boolean;
  scripts: QuadCodeScriptDefinition[];
  initialScriptId: string;
  selectedSlotAsset: string;
  monitoring: boolean;
  onClose: () => void;
  onSaveScript: (script: QuadCodeScriptDefinition) => void;
  onCreateScript: () => QuadCodeScriptDefinition;
  onDeleteScript: (scriptId: string) => void;
  onApplyToSelectedSlot: (scriptId: string) => void;
  onValidateScript: (code: string) => Promise<{
    result: ScriptEvaluationResult;
    barsUsed: number;
    source: string;
  }>;
}

export function ScriptManagerModal({
  open,
  scripts,
  initialScriptId,
  selectedSlotAsset,
  monitoring,
  onClose,
  onSaveScript,
  onCreateScript,
  onDeleteScript,
  onApplyToSelectedSlot,
  onValidateScript,
}: ScriptManagerModalProps) {
  const [activeId, setActiveId] = useState<string>(initialScriptId);
  const [name, setName] = useState('');
  const [shortName, setShortName] = useState('');
  const [code, setCode] = useState('');
  const [validating, setValidating] = useState(false);
  const [validationState, setValidationState] = useState<{
    result: ScriptEvaluationResult;
    barsUsed: number;
    source: string;
  } | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const found = scripts.find((s) => s.id === initialScriptId) ?? scripts[0];
    if (found) {
      setActiveId(found.id);
      setName(found.name);
      setShortName(found.shortName);
      setCode(found.code);
      setValidationState(null);
      setSavedNotice(null);
    }
  }, [open, initialScriptId, scripts]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSelectScript = (script: QuadCodeScriptDefinition) => {
    setActiveId(script.id);
    setName(script.name);
    setShortName(script.shortName);
    setCode(script.code);
    setValidationState(null);
    setSavedNotice(null);
  };

  const handlePersistCurrent = (): QuadCodeScriptDefinition => {
    const trimmedName = name.trim() || 'Script Personalizado';
    const trimmedShort = shortName.trim() || trimmedName.slice(0, 18).toUpperCase();
    const updated: QuadCodeScriptDefinition = {
      id: activeId,
      name: trimmedName,
      shortName: trimmedShort,
      code,
      updatedAt: new Date().toISOString(),
    };
    onSaveScript(updated);
    setSavedNotice('Script salvo na biblioteca local.');
    return updated;
  };

  const handleValidate = async () => {
    setValidating(true);
    setSavedNotice(null);
    try {
      const updated = handlePersistCurrent();
      const response = await onValidateScript(updated.code);
      setValidationState(response);
      if (response.result.ok && response.result.instrumentName) {
        if (!name.trim() || name === 'Novo Script QuadCode') {
          setName(response.result.instrumentName);
        }
        if (!shortName.trim() || shortName === 'NOVO SCRIPT') {
          setShortName(response.result.shortName || response.result.instrumentName.slice(0, 18));
        }
      }
    } finally {
      setValidating(false);
    }
  };

  const handleCreate = () => {
    const created = onCreateScript();
    handleSelectScript(created);
  };

  const handleLoadConfluenciaTemplate = () => {
    setName('Confluencia Total V3 (Coesa)');
    setShortName('CONFLUENCIA V3');
    setCode(CONFLUENCIA_TOTAL_V3_CODE);
    setValidationState(null);
    setSavedNotice('Modelo Confluencia Total V3 carregado no editor.');
  };

  const handleApplyAndClose = () => {
    const updated = handlePersistCurrent();
    onApplyToSelectedSlot(updated.id);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="script-manager-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl max-h-[92vh] bg-[#0F1520] border border-slate-700/90 rounded-xl shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center shrink-0">
              <Code2 className="w-4 h-4 text-cyan-400" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 id="script-manager-title" className="text-base font-semibold text-slate-100 truncate">
                Scripts QuadCode (Leitura Automática CALL / PUT)
              </h2>
              <p className="text-xs text-slate-400 truncate">
                Cole scripts Lua da IQ Option (instrument, input_group, ema, rsi, plot_shape) — execução em sandbox somente leitura.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar gerenciador de scripts"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-12 overflow-hidden">
          <aside className="md:col-span-4 lg:col-span-3 border-b md:border-b-0 md:border-r border-slate-800 bg-[#0B1019] p-3 flex flex-col gap-2 overflow-y-auto max-h-44 md:max-h-none">
            <div className="flex items-center justify-between gap-2 px-1">
              <span className="text-xs font-semibold text-slate-300">
                Biblioteca ({scripts.length})
              </span>
              <button
                type="button"
                onClick={handleCreate}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-[11px] font-semibold text-blue-300 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Novo
              </button>
            </div>

            <div className="space-y-1.5">
              {scripts.map((sc) => {
                const selected = sc.id === activeId;
                return (
                  <div
                    key={sc.id}
                    className={`group flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 transition-colors ${
                      selected
                        ? 'bg-[#162033] border-blue-500/70 text-slate-100'
                        : 'bg-[#111722] border-slate-800/80 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectScript(sc)}
                      className="flex-1 text-left min-w-0 cursor-pointer"
                    >
                      <p className="text-xs font-semibold truncate">{sc.name}</p>
                      <p className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
                        {sc.shortName} · {sc.code.split('\n').length} linhas
                      </p>
                    </button>

                    {scripts.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          onDeleteScript(sc.id);
                          const remaining = scripts.filter((item) => item.id !== sc.id);
                          if (remaining[0] && sc.id === activeId) {
                            handleSelectScript(remaining[0]);
                          }
                        }}
                        aria-label={`Excluir script ${sc.name}`}
                        className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>

          <div className="md:col-span-8 lg:col-span-9 p-4 flex flex-col gap-3 overflow-y-auto">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="sm:col-span-2">
                <label htmlFor="script-name-input" className="block text-[11px] font-medium text-slate-400 mb-1">
                  Nome do Script
                </label>
                <input
                  id="script-name-input"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-lg bg-[#0B1019] border border-slate-800 px-3 py-1.5 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label htmlFor="script-short-input" className="block text-[11px] font-medium text-slate-400 mb-1">
                  Rótulo Curto (Tabela/Telegram)
                </label>
                <input
                  id="script-short-input"
                  type="text"
                  value={shortName}
                  onChange={(e) => setShortName(e.target.value)}
                  className="w-full rounded-lg bg-[#0B1019] border border-slate-800 px-3 py-1.5 text-sm font-mono text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            <div className="flex-1 flex flex-col min-h-[260px]">
              <div className="flex items-center justify-between gap-2 mb-1">
                <label htmlFor="script-code-editor" className="text-[11px] font-medium text-slate-400">
                  Código QuadCode Lua (IQ Option)
                </label>
                <button
                  type="button"
                  onClick={handleLoadConfluenciaTemplate}
                  className="inline-flex items-center gap-1 text-[11px] text-cyan-400 hover:text-cyan-300 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  Carregar Confluencia Total V3
                </button>
              </div>
              <textarea
                id="script-code-editor"
                spellCheck={false}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                rows={13}
                placeholder='instrument { name = "Meu Script", overlay = true } ...'
                className="w-full flex-1 rounded-lg bg-[#070B12] border border-slate-800 p-3 font-mono text-xs leading-relaxed text-slate-200 focus:outline-none focus:border-cyan-500 resize-y"
              />
            </div>

            {validationState && (
              <div
                data-testid="script-validation-result"
                className={`rounded-lg border p-3 text-xs ${
                  validationState.result.ok
                    ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-100'
                    : 'bg-rose-950/45 border-rose-500/50 text-rose-200'
                }`}
              >
                {validationState.result.ok ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-300">
                        <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                        Script válido — {validationState.result.instrumentName}
                      </span>
                      <span className="font-mono text-[11px] text-emerald-200/80 tabular-nums">
                        {validationState.barsUsed} velas analisadas · {validationState.result.inputCount} inputs
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono tabular-nums">
                      <div className="rounded bg-[#0B1019]/80 border border-slate-800/80 px-2.5 py-1.5">
                        <span className="block text-[10px] text-slate-400">Sinais CALL</span>
                        <span className="text-sm font-bold text-emerald-400">
                          {validationState.result.summary.totalCalls}
                        </span>
                      </div>
                      <div className="rounded bg-[#0B1019]/80 border border-slate-800/80 px-2.5 py-1.5">
                        <span className="block text-[10px] text-slate-400">Sinais PUT</span>
                        <span className="text-sm font-bold text-rose-400">
                          {validationState.result.summary.totalPuts}
                        </span>
                      </div>
                      <div className="rounded bg-[#0B1019]/80 border border-slate-800/80 px-2.5 py-1.5">
                        <span className="block text-[10px] text-slate-400">Placar (W / L / E)</span>
                        <span className="text-sm font-bold text-slate-100">
                          {validationState.result.summary.wins} / {validationState.result.summary.losses} /{' '}
                          {validationState.result.summary.ties}
                        </span>
                      </div>
                      <div className="rounded bg-[#0B1019]/80 border border-slate-800/80 px-2.5 py-1.5">
                        <span className="block text-[10px] text-slate-400">Linhas Overlay</span>
                        <span className="text-sm font-bold text-cyan-300">
                          {validationState.result.plots.length}
                        </span>
                      </div>
                    </div>

                    {validationState.result.plots.length > 0 && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px] text-slate-300">
                        {validationState.result.plots.map((pl) => (
                          <span key={pl.name} className="inline-flex items-center gap-1.5 font-mono">
                            <span
                              className="inline-block w-2.5 h-0.5 rounded-full"
                              style={{ backgroundColor: pl.color }}
                              aria-hidden="true"
                            />
                            {pl.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <p className="font-semibold text-rose-300">Erro no script QuadCode</p>
                      <p className="mt-0.5 font-mono text-[11px] text-rose-200/90">
                        {validationState.result.error}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}

            {savedNotice && !validationState && (
              <p className="text-xs text-emerald-400">{savedNotice}</p>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-800 bg-[#0B1019] flex flex-wrap items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={handleValidate}
            disabled={validating || !code.trim()}
            data-testid="validate-script-btn"
            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 px-3.5 py-2 text-xs font-semibold text-cyan-300 transition-colors cursor-pointer disabled:opacity-50"
          >
            {validating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            Validar e Testar Script
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePersistCurrent}
              className="rounded-lg border border-slate-700 hover:border-slate-600 bg-slate-800/70 hover:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 transition-colors cursor-pointer"
            >
              Salvar Alterações
            </button>
            <button
              type="button"
              disabled={monitoring}
              onClick={handleApplyAndClose}
              className="rounded-lg bg-blue-600 hover:bg-blue-500 px-3.5 py-2 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              Aplicar em {selectedSlotAsset || 'Ativo Selecionado'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
