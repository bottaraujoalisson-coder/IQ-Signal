import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Cloud,
  Code2,
  FlaskConical,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import {
  BOLLINGER_REVERSAO_JS_CODE,
  CONFLUENCIA_TOTAL_V3_CODE,
  EMA_RSI_CROSS_SCRIPT_CODE,
} from '../core/defaultScripts';
import { isLegacyLuaScript } from '../core/jsScriptEngine';
import type { QuadCodeScriptDefinition, ScriptEvaluationResult } from '../types';

interface ScriptManagerModalProps {
  open: boolean;
  scripts: QuadCodeScriptDefinition[];
  initialScriptId: string;
  totalSlotsCount: number;
  monitoring: boolean;
  cloudSynced: boolean;
  onClose: () => void;
  onSaveScript: (script: QuadCodeScriptDefinition) => void;
  onCreateScript: () => QuadCodeScriptDefinition;
  onDeleteScript: (scriptId: string) => void;
  onApplyToAllSlots: (scriptId: string) => void;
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
  totalSlotsCount,
  monitoring,
  cloudSynced,
  onClose,
  onSaveScript,
  onCreateScript,
  onDeleteScript,
  onApplyToAllSlots,
  onValidateScript,
}: ScriptManagerModalProps) {
  const [activeId, setActiveId] = useState<string>(initialScriptId);
  const [name, setName] = useState('');
  const [shortName, setShortName] = useState('');
  const [code, setCode] = useState('');
  const [showApiHelp, setShowApiHelp] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validationState, setValidationState] = useState<{
    result: ScriptEvaluationResult;
    barsUsed: number;
    source: string;
  } | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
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

  const detectedLanguage = isLegacyLuaScript(code) ? 'lua' : 'javascript';

  const handleSelectScript = (script: QuadCodeScriptDefinition) => {
    setActiveId(script.id);
    setName(script.name);
    setShortName(script.shortName);
    setCode(script.code);
    setValidationState(null);
    setSavedNotice(null);
  };

  const handlePersistCurrent = (): QuadCodeScriptDefinition => {
    const trimmedName = name.trim() || 'Script JavaScript';
    const trimmedShort = shortName.trim() || trimmedName.slice(0, 18).toUpperCase();
    const updated: QuadCodeScriptDefinition = {
      id: activeId,
      name: trimmedName,
      shortName: trimmedShort,
      language: detectedLanguage,
      code,
      updatedAt: new Date().toISOString(),
    };
    onSaveScript(updated);
    setSavedNotice(
      cloudSynced
        ? 'Script salvo e sincronizado na nuvem Firebase.'
        : 'Script salvo localmente. Entre com Google na aba Conta para salvar no Firebase.',
    );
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
        if (!name.trim() || name === 'Novo Script JavaScript') {
          setName(response.result.instrumentName);
        }
        if (!shortName.trim() || shortName === 'NOVO JS') {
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

  const loadTemplate = (
    tplName: string,
    tplShort: string,
    tplCode: string,
  ) => {
    setName(tplName);
    setShortName(tplShort);
    setCode(tplCode);
    setValidationState(null);
    setSavedNotice(`Modelo "${tplName}" carregado no editor JavaScript.`);
  };

  const handleApplyAndClose = () => {
    const updated = handlePersistCurrent();
    onApplyToAllSlots(updated.id);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="script-manager-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl h-[94dvh] sm:h-auto sm:max-h-[92vh] bg-[#0B101B] border-t sm:border border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-800/90 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center shrink-0">
              <Code2 className="w-4 h-4 text-blue-400" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  id="script-manager-title"
                  className="text-sm sm:text-base font-bold text-slate-100 truncate"
                >
                  Scripts JavaScript (CALL / PUT)
                </h2>
                {cloudSynced && (
                  <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-medium text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded-md shrink-0">
                    <Cloud className="w-3 h-3" aria-hidden="true" />
                    Firebase
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 truncate">
                Padronizado em todos os ativos monitorados · Execução segura em velas fechadas
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar gerenciador de scripts"
            className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-100 hover:bg-slate-800/80 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 flex flex-col md:grid md:grid-cols-12 overflow-hidden">
          {/* Script Library Sidebar / Mobile Horizontal Strip */}
          <aside className="md:col-span-4 lg:col-span-3 border-b md:border-b-0 md:border-r border-slate-800/90 bg-[#070A10] p-3 flex flex-col gap-2 shrink-0 md:overflow-y-auto">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-300">
                Meus Scripts ({scripts.length})
              </span>
              <button
                type="button"
                onClick={handleCreate}
                data-testid="create-script-btn"
                className="min-h-[36px] inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-xs font-semibold text-blue-300 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Novo JS
              </button>
            </div>

            <div className="flex md:flex-col gap-1.5 overflow-x-auto md:overflow-x-visible pb-1 md:pb-0">
              {scripts.map((sc) => {
                const selected = sc.id === activeId;
                return (
                  <div
                    key={sc.id}
                    className={`flex items-center justify-between gap-1.5 rounded-xl border px-3 py-2 shrink-0 md:shrink transition-colors ${
                      selected
                        ? 'bg-[#141E33] border-blue-500/80 text-slate-100'
                        : 'bg-[#101520] border-slate-800/80 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectScript(sc)}
                      className="flex-1 text-left min-w-0 cursor-pointer py-0.5"
                    >
                      <p className="text-xs font-semibold truncate max-w-[160px] md:max-w-none">
                        {sc.name}
                      </p>
                      <p className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
                        {sc.shortName} · {(sc.language ?? (isLegacyLuaScript(sc.code) ? 'lua' : 'javascript')).toUpperCase()}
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
                        className="min-w-[34px] min-h-[34px] inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>

          {/* Editor Column */}
          <div className="md:col-span-8 lg:col-span-9 p-4 flex-1 min-h-0 flex flex-col gap-3 overflow-y-auto">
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
                  className="w-full min-h-[44px] rounded-xl bg-[#070A10] border border-slate-800 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label htmlFor="script-short-input" className="block text-[11px] font-medium text-slate-400 mb-1">
                  Rótulo Curto
                </label>
                <input
                  id="script-short-input"
                  type="text"
                  value={shortName}
                  onChange={(e) => setShortName(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl bg-[#070A10] border border-slate-800 px-3 py-2 text-sm font-mono text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            {/* Templates & Quick JS API Toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-400">Modelos JS:</span>
                <button
                  type="button"
                  onClick={() =>
                    loadTemplate('Confluência Total V3 (JS)', 'CONFLUENCIA JS', CONFLUENCIA_TOTAL_V3_CODE)
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#101520] border border-slate-800 hover:border-blue-500/60 text-[11px] font-medium text-slate-200 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3 text-blue-400" aria-hidden="true" />
                  Confluência V3
                </button>
                <button
                  type="button"
                  onClick={() =>
                    loadTemplate('Cruzamento EMA 9/21 + RSI (JS)', 'EMA+RSI JS', EMA_RSI_CROSS_SCRIPT_CODE)
                  }
                  className="px-2.5 py-1.5 rounded-lg bg-[#101520] border border-slate-800 hover:border-blue-500/60 text-[11px] font-medium text-slate-200 cursor-pointer"
                >
                  EMA + RSI
                </button>
                <button
                  type="button"
                  onClick={() =>
                    loadTemplate('Reversão Bollinger + RSI (JS)', 'BB+RSI JS', BOLLINGER_REVERSAO_JS_CODE)
                  }
                  className="px-2.5 py-1.5 rounded-lg bg-[#101520] border border-slate-800 hover:border-blue-500/60 text-[11px] font-medium text-slate-200 cursor-pointer"
                >
                  Bollinger + RSI
                </button>
              </div>

              <button
                type="button"
                onClick={() => setShowApiHelp((prev) => !prev)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-400 hover:text-blue-300 cursor-pointer py-1"
              >
                <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                {showApiHelp ? 'Ocultar guia JS' : 'Funções JS disponíveis'}
              </button>
            </div>

            {showApiHelp && (
              <div className="rounded-xl bg-[#070A10] border border-blue-500/30 p-3 text-[11px] font-mono text-slate-300 space-y-1.5 leading-relaxed">
                <p className="font-sans text-xs font-semibold text-blue-300">
                  API JavaScript Integrada (velas fechadas)
                </p>
                <p>
                  <span className="text-emerald-400">Séries:</span> open, high, low, close, volume, time, candles, length
                </p>
                <p>
                  <span className="text-sky-400">Indicadores:</span> sma(src, p), ema(src, p), rma(src, p), rsi(src, p), macd(src, 12, 26, 9), bb(src, 20, 2), atr(14), stdev(src, p), highest(src, p), lowest(src, p), crossover(a, b, i), crossunder(a, b, i)
                </p>
                <p>
                  <span className="text-amber-300">Sinais &amp; Gráfico:</span> plot(serie, nome, cor), signalCall(i), signalPut(i), plotResult(i, &quot;WIN&quot;|&quot;LOSS&quot;), setConditions(&#123; call, put &#125;)
                </p>
              </div>
            )}

            <div className="flex-1 flex flex-col min-h-[220px]">
              <div className="flex items-center justify-between gap-2 mb-1">
                <label htmlFor="script-code-editor" className="text-[11px] font-medium text-slate-400">
                  Código do Script ({detectedLanguage === 'lua' ? 'Lua legado detectado' : 'JavaScript ES2022'})
                </label>
                <span className="text-[10px] font-mono text-slate-500">
                  {code.split('\n').length} linhas
                </span>
              </div>
              <textarea
                id="script-code-editor"
                spellCheck={false}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                rows={12}
                placeholder={'instrument({ name: "Minha Estratégia", shortName: "MINHA JS" });\nconst ef = ema(close, 9);\n...'}
                className="w-full flex-1 rounded-xl bg-[#05080E] border border-slate-800 p-3 font-mono text-xs leading-relaxed text-slate-200 focus:outline-none focus:border-blue-500 resize-y"
              />
            </div>

            {validationState && (
              <div
                data-testid="script-validation-result"
                className={`rounded-xl border p-3 text-xs ${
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
                        {validationState.barsUsed} velas · {validationState.result.plots.length} linhas
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono tabular-nums">
                      <div className="rounded-lg bg-[#070A10] border border-slate-800 px-2.5 py-1.5">
                        <span className="block text-[10px] text-slate-400">CALL</span>
                        <span className="text-sm font-bold text-emerald-400">
                          {validationState.result.summary.totalCalls}
                        </span>
                      </div>
                      <div className="rounded-lg bg-[#070A10] border border-slate-800 px-2.5 py-1.5">
                        <span className="block text-[10px] text-slate-400">PUT</span>
                        <span className="text-sm font-bold text-rose-400">
                          {validationState.result.summary.totalPuts}
                        </span>
                      </div>
                      <div className="rounded-lg bg-[#070A10] border border-slate-800 px-2.5 py-1.5">
                        <span className="block text-[10px] text-slate-400">W / L / E</span>
                        <span className="text-sm font-bold text-slate-100">
                          {validationState.result.summary.wins} / {validationState.result.summary.losses} /{' '}
                          {validationState.result.summary.ties}
                        </span>
                      </div>
                      <div className="rounded-lg bg-[#070A10] border border-slate-800 px-2.5 py-1.5">
                        <span className="block text-[10px] text-slate-400">Overlay</span>
                        <span className="text-sm font-bold text-sky-300">
                          {validationState.result.plots.length}
                        </span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <p className="font-semibold text-rose-300">Erro no script</p>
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

        {/* Footer Actions — 44px+ mobile touch targets */}
        <div className="px-4 sm:px-5 py-3 border-t border-slate-800/90 bg-[#070A10] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <button
            type="button"
            onClick={handleValidate}
            disabled={validating || !code.trim()}
            data-testid="validate-script-btn"
            className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 px-4 py-2 text-xs font-semibold text-sky-300 transition-colors cursor-pointer disabled:opacity-50"
          >
            {validating ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <FlaskConical className="w-4 h-4" aria-hidden="true" />
            )}
            Validar e Testar Script
          </button>

          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2">
            <button
              type="button"
              onClick={handlePersistCurrent}
              data-testid="save-script-btn"
              className="min-h-[44px] rounded-xl border border-slate-700 bg-[#101520] hover:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 transition-colors cursor-pointer"
            >
              Salvar
            </button>
            <button
              type="button"
              disabled={monitoring}
              onClick={handleApplyAndClose}
              data-testid="apply-script-all-btn"
              className="min-h-[44px] rounded-xl bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              Aplicar em Todos ({totalSlotsCount})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
