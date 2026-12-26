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
import type { User } from 'firebase/auth';
import { MAX_MONITOR_SLOTS, type AppMode } from '../types';
import { FirebaseVaultCard } from './FirebaseVaultCard';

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
  firebaseUser: User | null;
  firebaseAuthLoading: boolean;
  firebaseSyncStatus: 'idle' | 'loading' | 'saving' | 'saved' | 'error';
  firebaseSyncMessage: string | null;
  savedScriptsCount: number;
  onFirebaseSignIn: () => void;
  onFirebaseSignOut: () => void;
  onSaveFirebaseVault: () => void;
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
  firebaseUser,
  firebaseAuthLoading,
  firebaseSyncStatus,
  firebaseSyncMessage,
  savedScriptsCount,
  onFirebaseSignIn,
  onFirebaseSignOut,
  onSaveFirebaseVault,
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
      className="bg-[#101520] border border-slate-800/80 rounded-2xl p-4 sm:p-5 space-y-4"
    >
      <div>
        <h2 id="connection-panel-title" className="text-base font-bold text-slate-100">
          Conta, Conexão &amp; Nuvem
        </h2>
        <p className="text-xs text-slate-400 mt-0.5">
          {mode === 'simulation'
            ? 'Modo Simulação ativo: teste estratégias e zoom sem conectar à corretora.'
            : `Conecte ao Flask server.py (Termux :8000 / Cloudflare Tunnel) para até ${MAX_MONITOR_SLOTS} ativos.`}
        </p>
      </div>

      {/* Firebase Private Cloud Vault */}
      <FirebaseVaultCard
        user={firebaseUser}
        authLoading={firebaseAuthLoading}
        syncStatus={firebaseSyncStatus}
        syncMessage={firebaseSyncMessage}
        scriptsCount={savedScriptsCount}
        onSignIn={onFirebaseSignIn}
        onSignOut={onFirebaseSignOut}
        onSaveVaultNow={onSaveFirebaseVault}
      />

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {mode === 'simulation' ? (
          <div
            data-testid="simulation-offline-notice"
            className="rounded-xl bg-amber-500/10 border border-amber-500/35 p-3 text-xs text-amber-200 space-y-1 leading-relaxed"
          >
            <p className="font-semibold text-amber-300">
              Modo Simulação (Offline)
            </p>
            <p className="text-amber-200/90">
              Cotações sintéticas locais para testar seus scripts JavaScript e zoom livre. Para
              conectar na IQ Option real, toque em <strong>IQ Real</strong> no topo.
            </p>
          </div>
        ) : (
          <>
            {/* Backend URL */}
            <div>
              <label
                htmlFor="backend-url"
                className="block text-xs font-semibold text-slate-300 mb-1.5"
              >
                URL do Servidor (Termux / Túnel)
              </label>
              <input
                id="backend-url"
                type="url"
                value={values.backendUrl}
                onChange={(e) => onChange({ backendUrl: e.target.value })}
                disabled={connected}
                placeholder="https://seu-tunel.trycloudflare.com ou http://localhost:8000"
                className="w-full min-h-[44px] rounded-xl bg-[#070A10] border border-slate-800 px-3 py-2 text-sm font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500 disabled:opacity-60"
              />
              <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Atalhos de URL do backend">
                <button
                  type="button"
                  disabled={connected}
                  onClick={() => onChange({ backendUrl: integratedUrl })}
                  className={`min-h-[36px] px-2.5 py-1 text-[11px] font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                    values.backendUrl.replace(/\/+$/, '') === integratedUrl
                      ? 'bg-blue-600/20 border-blue-500/60 text-blue-300'
                      : 'bg-[#070A10] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Backend Integrado
                </button>
                <button
                  type="button"
                  disabled={connected}
                  onClick={() => onChange({ backendUrl: 'http://localhost:8000' })}
                  className={`min-h-[36px] px-2.5 py-1 text-[11px] font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                    values.backendUrl.replace(/\/+$/, '') === 'http://localhost:8000'
                      ? 'bg-blue-600/20 border-blue-500/60 text-blue-300'
                      : 'bg-[#070A10] border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Termux (:8000)
                </button>
                <a
                  href="/server.py"
                  download="server.py"
                  data-testid="download-server-py-link"
                  className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 transition-colors whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  Baixar server.py ({MAX_MONITOR_SLOTS} ativos)
                </a>
              </div>
            </div>

            {/* IQ Option Credentials */}
            <div className="pt-3 border-t border-slate-800/80 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-slate-200">Credenciais IQ Option</h3>
                <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                  <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
                  {firebaseUser ? 'Sincronizado no Firebase' : 'Somente memória'}
                </span>
              </div>

              <div>
                <label htmlFor="iq-email" className="block text-xs font-medium text-slate-400 mb-1">
                  E-mail *
                </label>
                <input
                  id="iq-email"
                  type="email"
                  autoComplete="email"
                  value={values.email}
                  onChange={(e) => onChange({ email: e.target.value })}
                  disabled={connected}
                  placeholder="seu-email@exemplo.com"
                  className="w-full min-h-[44px] rounded-xl bg-[#070A10] border border-slate-800 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500 disabled:opacity-60"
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
                    autoComplete="current-password"
                    value={values.password}
                    onChange={(e) => onChange({ password: e.target.value })}
                    disabled={connected}
                    placeholder="••••••••••••"
                    className="w-full min-h-[44px] rounded-xl bg-[#070A10] border border-slate-800 pl-3 pr-12 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500 disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Ocultar senha da IQ Option' : 'Mostrar senha da IQ Option'}
                    className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[40px] min-h-[40px] inline-flex items-center justify-center text-slate-400 hover:text-slate-200 rounded-lg cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {show2faField ? (
                <div
                  className={`rounded-xl p-3 border ${
                    requires2fa
                      ? 'bg-amber-500/10 border-amber-500/40'
                      : 'bg-[#070A10] border-slate-800'
                  }`}
                >
                  <label
                    htmlFor="iq-2fa"
                    className="flex items-center gap-1.5 text-xs font-medium text-amber-300 mb-1.5"
                  >
                    <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                    Código 2FA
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
                    className="w-full min-h-[44px] rounded-lg bg-[#05080E] border border-slate-700 px-3 py-2 text-sm font-mono tabular-nums text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-amber-400 disabled:opacity-60"
                  />
                  {requires2fa && (
                    <p className="text-[11px] text-amber-200/90 mt-1.5">
                      Informe o código 2FA recebido e toque em Conectar novamente.
                    </p>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setManual2faVisible(true)}
                  disabled={connected}
                  className="text-xs font-medium text-slate-400 hover:text-blue-400 transition-colors cursor-pointer disabled:opacity-50 py-1"
                >
                  + Informar código 2FA manualmente
                </button>
              )}
            </div>
          </>
        )}

        {/* Telegram Configuration */}
        <div className="pt-3 border-t border-slate-800/80 space-y-3">
          <h3 className="text-xs font-bold text-slate-200">Alertas no Telegram</h3>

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
                className="w-full min-h-[44px] rounded-xl bg-[#070A10] border border-slate-800 pl-3 pr-12 py-2 text-sm font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={() => setShowToken((prev) => !prev)}
                aria-label={showToken ? 'Ocultar Bot Token do Telegram' : 'Mostrar Bot Token do Telegram'}
                className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[40px] min-h-[40px] inline-flex items-center justify-center text-slate-400 hover:text-slate-200 rounded-lg cursor-pointer"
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
                className="text-xs font-semibold text-blue-400 hover:text-blue-300 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap py-1"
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
              className="w-full min-h-[44px] rounded-xl bg-[#070A10] border border-slate-800 px-3 py-2 text-sm font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-blue-500"
            />
          </div>

          <button
            type="button"
            onClick={onTestTelegram}
            disabled={testingTelegram}
            className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700/90 bg-[#141C2B] hover:bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 transition-colors cursor-pointer disabled:opacity-50"
          >
            {testingTelegram ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="w-4 h-4 text-sky-400" aria-hidden="true" />
            )}
            <span>Testar envio no Telegram</span>
          </button>

          {telegramFeedback && (
            <div
              role="status"
              className={`rounded-xl px-3 py-2.5 text-xs flex flex-col gap-2 border ${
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
                  className="min-h-[36px] self-start px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
                >
                  Usar Chat ID {telegramFeedback.suggestedChatId}
                </button>
              )}
            </div>
          )}
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-3 py-2.5 text-xs text-rose-200 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span className="leading-relaxed">{errorMessage}</span>
          </div>
        )}

        {infoMessage && !errorMessage && (
          <div
            role="status"
            className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-3 py-2.5 text-xs text-emerald-200 flex items-start gap-2"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span className="leading-relaxed">{infoMessage}</span>
          </div>
        )}

        {/* Connect / Disconnect */}
        <div className="pt-1 grid grid-cols-2 gap-2.5">
          <button
            type="submit"
            disabled={connected || connecting}
            data-testid="connect-btn"
            className={`min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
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
                  ? 'Conectar Sim.'
                  : 'Conectar'}
            </span>
          </button>

          <button
            type="button"
            onClick={onDisconnect}
            disabled={!connected && !requires2fa}
            className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-[#070A10] hover:bg-slate-800/80 px-4 py-2.5 text-sm font-semibold text-slate-200 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Unplug className="w-4 h-4" aria-hidden="true" />
            <span>Desconectar</span>
          </button>
        </div>
      </form>
    </section>
  );
}
