import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Plug,
  Send,
  Unplug,
} from 'lucide-react';
import type { AppMode } from '../types';

export interface ConnectionFormValues {
  backendUrl: string;
  email: string;
  password: string;
  twoFaCode: string;
  telegramToken: string;
  telegramChatId: string;
}

interface ConnectionPanelProps {
  mode: AppMode;
  values: ConnectionFormValues;
  onChange: (patch: Partial<ConnectionFormValues>) => void;
  connected: boolean;
  connecting: boolean;
  requires2fa: boolean;
  testingTelegram: boolean;
  detectingTelegram: boolean;
  errorMessage: string | null;
  infoMessage: string | null;
  telegramFeedback: { type: 'success' | 'error'; message: string; suggestedChatId?: string } | null;
  onConnect: () => void;
  onDisconnect: () => void;
  onTestTelegram: () => void;
  onDetectTelegramChat: () => void;
  onApplySuggestedChatId: (chatId: string) => void;
}

export function ConnectionPanel({
  mode,
  values,
  onChange,
  connected,
  connecting,
  requires2fa,
  testingTelegram,
  detectingTelegram,
  errorMessage,
  infoMessage,
  telegramFeedback,
  onConnect,
  onDisconnect,
  onTestTelegram,
  onDetectTelegramChat,
  onApplySuggestedChatId,
}: ConnectionPanelProps) {
  const [showPassword, setShowPassword] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [manual2faVisible, setManual2faVisible] = useState(false);

  const show2faField = requires2fa || manual2faVisible || values.twoFaCode.length > 0;
  const integratedUrl = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!connected && !connecting) {
      onConnect();
    }
  };

  return (
    <section
      aria-labelledby="connection-panel-title"
      className="bg-[#111722] border border-slate-800/90 rounded-xl p-5"
    >
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <h2 id="connection-panel-title" className="text-base font-semibold text-slate-100">
            Configuração e Conexão
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {mode === 'simulation'
              ? 'Ambiente simulado ativo: teste todo o fluxo sem conectar na IQ Option.'
              : 'Conexão real via Flask server.py (Termux :8000 / Cloudflare Tunnel *.trycloudflare.com).'}
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {mode === 'simulation' ? (
          <div
            data-testid="simulation-offline-notice"
            className="rounded-lg bg-amber-500/10 border border-amber-500/35 p-3 text-xs text-amber-200 space-y-1.5 leading-relaxed"
          >
            <p className="font-semibold text-amber-300">
              Modo Simulação (Offline — sem login na IQ Option)
            </p>
            <p className="text-amber-200/90">
              Este modo usa cotações sintéticas locais (respeitando horários de mercado aberto/fechado) e{' '}
              <strong>não valida e-mail ou senha na IQ Option</strong>. Para conectar na sua conta real
              ou de treinamento da IQ Option, clique em <strong>Conexão Real (IQ)</strong> no topo.
            </p>
          </div>
        ) : (
          <>
            {/* Backend URL */}
            <div>
              <label
                htmlFor="backend-url"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                URL do Backend
              </label>
              <input
                id="backend-url"
                type="url"
                value={values.backendUrl}
                onChange={(e) => onChange({ backendUrl: e.target.value })}
                disabled={connected}
                placeholder="https://seu-tunel.trycloudflare.com ou http://localhost:8000"
                className="w-full rounded-lg bg-[#0B1019] border border-slate-800 px-3 py-2 text-sm font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 disabled:opacity-60"
              />
              <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Atalhos de URL do backend">
                <button
                  type="button"
                  disabled={connected}
                  onClick={() => onChange({ backendUrl: integratedUrl })}
                  className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                    values.backendUrl.replace(/\/+$/, '') === integratedUrl
                      ? 'bg-blue-600/20 border-blue-500/60 text-blue-300'
                      : 'bg-[#0B1019] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Backend Integrado (Ativo)
                </button>
                <button
                  type="button"
                  disabled={connected}
                  onClick={() => onChange({ backendUrl: 'http://localhost:8000' })}
                  className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                    values.backendUrl.replace(/\/+$/, '') === 'http://localhost:8000'
                      ? 'bg-blue-600/20 border-blue-500/60 text-blue-300'
                      : 'bg-[#0B1019] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Termux / Local (:8000)
                </button>
                <a
                  href="/api/download/server-py"
                  download="server.py"
                  data-testid="download-server-py-link"
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 transition-colors whitespace-nowrap"
                >
                  <Download className="w-3 h-3 shrink-0" aria-hidden="true" />
                  Baixar server.py
                </a>
              </div>
            </div>

            {/* IQ Option Credentials */}
            <div className="pt-3 border-t border-slate-800/80 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-300 whitespace-nowrap">
                  Credenciais IQ Option
                </h3>
                <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                  <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
                  Apenas em memória
                </span>
              </div>

              <div>
                <label htmlFor="iq-email" className="block text-xs font-medium text-slate-400 mb-1">
                  E-mail *
                </label>
                <input
                  id="iq-email"
                  type="email"
                  autoComplete="off"
                  value={values.email}
                  onChange={(e) => onChange({ email: e.target.value })}
                  disabled={connected}
                  placeholder="seu-email@exemplo.com"
                  className="w-full rounded-lg bg-[#0B1019] border border-slate-800 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 disabled:opacity-60"
                />
              </div>

              <div>
                <label htmlFor="iq-password" className="block text-xs font-medium text-slate-400 mb-1">
                  Senha *
                </label>
                <div className="relative">
                  <input
                    id="iq-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={values.password}
                    onChange={(e) => onChange({ password: e.target.value })}
                    disabled={connected}
                    placeholder="••••••••••••"
                    className="w-full rounded-lg bg-[#0B1019] border border-slate-800 pl-3 pr-10 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Ocultar senha da IQ Option' : 'Mostrar senha da IQ Option'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-200 rounded cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* 2FA Toggle or Dynamic Prompt */}
              {show2faField ? (
                <div
                  className={`rounded-lg p-3 border ${
                    requires2fa
                      ? 'bg-amber-500/10 border-amber-500/40'
                      : 'bg-[#0B1019] border-slate-800'
                  }`}
                >
                  <label
                    htmlFor="iq-2fa"
                    className="flex items-center gap-1.5 text-xs font-medium text-amber-300 mb-1.5"
                  >
                    <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                    Código 2FA (Verificação em duas etapas)
                  </label>
                  <input
                    id="iq-2fa"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={values.twoFaCode}
                    onChange={(e) => onChange({ twoFaCode: e.target.value })}
                    disabled={connected}
                    placeholder="Ex.: 123456"
                    className="w-full rounded-md bg-[#090D14] border border-slate-700 px-3 py-1.5 text-sm font-mono tabular-nums text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-amber-400 disabled:opacity-60"
                  />
                  {requires2fa && (
                    <p className="text-[11px] text-amber-200/90 mt-1.5">
                      O backend solicitou autenticação 2FA. Digite o código recebido e clique em
                      Conectar novamente.
                    </p>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setManual2faVisible(true)}
                  disabled={connected}
                  className="text-xs text-slate-400 hover:text-blue-400 transition-colors cursor-pointer disabled:opacity-50"
                >
                  + Informar código 2FA manualmente
                </button>
              )}
            </div>
          </>
        )}

        {/* Telegram Configuration */}
        <div className="pt-3 border-t border-slate-800/80 space-y-3">
          <h3 className="text-xs font-semibold text-slate-300">Notificações via Telegram</h3>

          <div>
            <label
              htmlFor="telegram-token"
              className="block text-xs font-medium text-slate-400 mb-1"
            >
              Bot Token
            </label>
            <div className="relative">
              <input
                id="telegram-token"
                type={showToken ? 'text' : 'password'}
                autoComplete="off"
                value={values.telegramToken}
                onChange={(e) => onChange({ telegramToken: e.target.value })}
                placeholder="123456789:AAH..."
                className="w-full rounded-lg bg-[#0B1019] border border-slate-800 pl-3 pr-10 py-2 text-sm font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
              />
              <button
                type="button"
                onClick={() => setShowToken((prev) => !prev)}
                aria-label={showToken ? 'Ocultar Bot Token do Telegram' : 'Mostrar Bot Token do Telegram'}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-200 rounded cursor-pointer"
              >
                {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label
                htmlFor="telegram-chat-id"
                className="block text-xs font-medium text-slate-400"
              >
                Chat ID numérico
              </label>
              <button
                type="button"
                data-testid="detect-telegram-chat-btn"
                onClick={onDetectTelegramChat}
                disabled={detectingTelegram || !values.telegramToken.trim()}
                className="text-[11px] font-medium text-sky-400 hover:text-sky-300 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
              >
                {detectingTelegram ? 'Detectando...' : 'Detectar Chat ID'}
              </button>
            </div>
            <input
              id="telegram-chat-id"
              type="text"
              autoComplete="off"
              value={values.telegramChatId}
              onChange={(e) => onChange({ telegramChatId: e.target.value })}
              placeholder="Ex.: 987654321 ou -1001234567890"
              className="w-full rounded-lg bg-[#0B1019] border border-slate-800 px-3 py-2 text-sm font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
            />
            <p className="text-[11px] text-slate-500 mt-1 leading-snug">
              Informe seu ID numérico (não o @username do bot). Envie <span className="font-mono text-slate-300">/start</span> para o bot no Telegram e clique em <strong className="text-slate-300 font-medium">Detectar Chat ID</strong>.
            </p>
          </div>

          <button
            type="button"
            onClick={onTestTelegram}
            disabled={testingTelegram}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-[#161E2E] hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 transition-colors cursor-pointer disabled:opacity-50"
          >
            {testingTelegram ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="w-3.5 h-3.5 text-sky-400" aria-hidden="true" />
            )}
            <span>Testar envio no Telegram</span>
          </button>

          {telegramFeedback && (
            <div
              role="status"
              className={`rounded-lg px-3 py-2 text-xs flex flex-col gap-2 border ${
                telegramFeedback.type === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
              }`}
            >
              <div className="flex items-start gap-2">
                {telegramFeedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <span>{telegramFeedback.message}</span>
              </div>
              {telegramFeedback.suggestedChatId && (
                <button
                  type="button"
                  onClick={() => onApplySuggestedChatId(telegramFeedback.suggestedChatId!)}
                  className="self-start px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-semibold cursor-pointer"
                >
                  Usar Chat ID {telegramFeedback.suggestedChatId}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Connection Feedback Messages */}
        {errorMessage && (
          <div
            role="alert"
            className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2.5 text-xs text-rose-200 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span className="leading-relaxed">{errorMessage}</span>
          </div>
        )}

        {infoMessage && !errorMessage && (
          <div
            role="status"
            className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 text-xs text-emerald-200 flex items-start gap-2"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span className="leading-relaxed">{infoMessage}</span>
          </div>
        )}

        {/* Connect / Disconnect Buttons */}
        <div className="pt-2 grid grid-cols-2 gap-2.5">
            <button
              type="submit"
              disabled={connected || connecting}
              data-testid="connect-btn"
              className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                mode === 'simulation'
                  ? 'bg-amber-600 hover:bg-amber-500'
                  : 'bg-blue-600 hover:bg-blue-500'
              }`}
            >
              {connecting ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Plug className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                {connecting
                  ? 'Conectando...'
                  : mode === 'simulation'
                    ? 'Iniciar Simulação'
                    : 'Conectar'}
              </span>
            </button>

          <button
            type="button"
            onClick={onDisconnect}
            disabled={!connected && !requires2fa}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-transparent hover:bg-slate-800/80 px-4 py-2.5 text-sm font-semibold text-slate-200 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Unplug className="w-4 h-4" aria-hidden="true" />
            <span>Desconectar</span>
          </button>
        </div>

        <p className="text-[11px] text-slate-500 leading-relaxed">
          Segurança: senhas, códigos 2FA e tokens do Telegram nunca são armazenados no navegador
          (localStorage ou cookies).
        </p>
      </form>
    </section>
  );
}
