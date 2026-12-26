import { CheckCircle2, Cloud, CloudOff, Loader2, LogIn, LogOut, Save } from 'lucide-react';
import type { User } from 'firebase/auth';

interface FirebaseVaultCardProps {
  user: User | null;
  authLoading: boolean;
  syncStatus: 'idle' | 'loading' | 'saving' | 'saved' | 'error';
  syncMessage: string | null;
  scriptsCount: number;
  onSignIn: () => void;
  onSignOut: () => void;
  onSaveVaultNow: () => void;
}

export function FirebaseVaultCard({
  user,
  authLoading,
  syncStatus,
  syncMessage,
  scriptsCount,
  onSignIn,
  onSignOut,
  onSaveVaultNow,
}: FirebaseVaultCardProps) {
  return (
    <div
      data-testid="firebase-vault-card"
      className="rounded-2xl bg-[#070A10] border border-slate-800/90 p-3.5 space-y-3"
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${
              user
                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-400'
                : 'bg-blue-500/15 border-blue-500/35 text-blue-400'
            }`}
          >
            {user ? <Cloud className="w-4 h-4" aria-hidden="true" /> : <CloudOff className="w-4 h-4" aria-hidden="true" />}
          </div>
          <div className="min-w-0">
            <h3 className="text-xs font-bold text-slate-100 truncate">
              Cofre na Nuvem (Firebase)
            </h3>
            <p className="text-[11px] text-slate-400 truncate">
              {user
                ? user.email || user.displayName || 'Conta Google conectada'
                : 'Salve login IQ, Telegram e seus scripts JS'}
            </p>
          </div>
        </div>

        {user && (
          <button
            type="button"
            onClick={onSignOut}
            disabled={authLoading}
            data-testid="firebase-signout-btn"
            aria-label="Sair da conta Google"
            className="min-h-[38px] px-2.5 rounded-lg border border-slate-800 hover:border-slate-700 bg-[#101520] text-[11px] font-medium text-slate-300 hover:text-white inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            Sair
          </button>
        )}
      </div>

      {!user ? (
        <button
          type="button"
          onClick={onSignIn}
          disabled={authLoading}
          data-testid="firebase-signin-btn"
          className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-white hover:bg-slate-100 text-slate-950 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
        >
          {authLoading ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <LogIn className="w-4 h-4" aria-hidden="true" />
          )}
          <span>{authLoading ? 'Autenticando...' : 'Entrar com Google para Salvar na Nuvem'}</span>
        </button>
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            onClick={onSaveVaultNow}
            disabled={syncStatus === 'saving' || syncStatus === 'loading'}
            data-testid="firebase-save-vault-btn"
            className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
          >
            {syncStatus === 'saving' || syncStatus === 'loading' ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="w-4 h-4" aria-hidden="true" />
            )}
            <span>
              {syncStatus === 'saving'
                ? 'Salvando no Firebase...'
                : syncStatus === 'loading'
                  ? 'Carregando da nuvem...'
                  : 'Salvar Login IQ, Telegram e Scripts na Nuvem'}
            </span>
          </button>

          <div className="flex items-center justify-between text-[11px] text-slate-400 px-0.5">
            <span className="inline-flex items-center gap-1 text-emerald-400/90">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Privado (somente sua conta)
            </span>
            <span className="font-mono tabular-nums">{scriptsCount} scripts</span>
          </div>
        </div>
      )}

      {syncMessage && (
        <p
          role="status"
          data-testid="firebase-sync-status"
          className={`text-[11px] leading-snug rounded-lg px-2.5 py-1.5 border ${
            syncStatus === 'error'
              ? 'bg-rose-500/10 border-rose-500/30 text-rose-300'
              : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
          }`}
        >
          {syncMessage}
        </p>
      )}
    </div>
  );
}
