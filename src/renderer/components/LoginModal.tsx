import React, { useEffect, useRef, useState } from 'react';
import { X, ShieldCheck, ExternalLink, User, KeyRound, WifiOff, Info } from 'lucide-react';
import { ELY_BY } from '../../shared/constants';
import type { LoginResult } from '../../shared/types';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface Props {
  open: boolean;
  onClose: () => void;
  onLoginEly: (username: string, password: string, totpToken?: string) => Promise<LoginResult>;
  onLoginOffline: (username: string) => Promise<LoginResult>;
  onOpenExternal: (url: string) => void;
  onSuccess?: () => void;
  initialUsername?: string;
  initialNotice?: string | null;
}

export const LoginModal: React.FC<Props> = ({
  open,
  onClose,
  onLoginEly,
  onLoginOffline,
  onOpenExternal,
  onSuccess,
  initialUsername = '',
  initialNotice = null,
}) => {
  const [tab, setTab] = useState<'ely' | 'offline'>('ely');
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needs2FA, setNeeds2FA] = useState(false);
  const [offlineNick, setOfflineNick] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const userInputRef = useRef<HTMLInputElement | null>(null);
  const passInputRef = useRef<HTMLInputElement | null>(null);
  const totpInputRef = useRef<HTMLInputElement | null>(null);

  useDialogA11y(
    open,
    onClose,
    dialogRef,
    initialUsername ? passInputRef : userInputRef,
  );

  useEffect(() => {
    if (needs2FA) {
      requestAnimationFrame(() => totpInputRef.current?.focus());
    }
  }, [needs2FA]);

  if (!open) return null;

  const handleElySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (needs2FA) {
      const cleaned = totp.replace(/\s+/g, '');
      if (!/^\d{6}$/.test(cleaned)) {
        setError('Введите ровно 6 цифр из приложения-аутентификатора.');
        totpInputRef.current?.focus();
        return;
      }
    }

    setLoading(true);
    setError(null);
    const cleanedTotp = needs2FA ? totp.replace(/\s+/g, '') : undefined;
    const res = await onLoginEly(username.trim(), password, cleanedTotp);
    setLoading(false);

    if (res.ok) {
      setPassword('');
      setTotp('');
      setNeeds2FA(false);
      onClose();
      onSuccess?.();
      return;
    }

    if (res.requires2FA) {
      if (!needs2FA) {
        // First step requesting 2FA is a normal expected step — show calm instruction, not a red error box!
        setNeeds2FA(true);
        setError(null);
      } else {
        setError(res.error || 'Неверный код 2FA — проверьте 6 цифр и попробуйте снова.');
      }
      return;
    }

    setError(res.error || 'Не удалось выполнить вход.');
  };

  const handleOfflineSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const res = await onLoginOffline(offlineNick.trim());
    setLoading(false);
    if (res.ok) {
      onClose();
      onSuccess?.();
    } else {
      setError(res.error || 'Некорректный ник.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-modal-title"
        tabIndex={-1}
        className="mc-panel w-full max-w-md max-h-[90vh] overflow-y-auto p-6 relative"
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 text-zinc-400 hover:text-white transition p-1"
          aria-label="Закрыть"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2.5 mb-5">
          <div className="w-8 h-8 bg-[#0e4b11] border border-[#3c9e35] flex items-center justify-center">
            <ShieldCheck className="w-5 h-5 text-white" />
          </div>
          <div>
            <h2 id="login-modal-title" className="text-lg font-bold tracking-wide text-white">
              Вход в СРЕДИЗЕМЬЕ
            </h2>
            <p className="text-xs text-zinc-300">Единый аккаунт и скины через Ely.by</p>
          </div>
        </div>

        {initialNotice && (
          <div className="mb-4 flex items-start gap-2 bg-amber-950/60 border border-amber-600/80 px-3 py-2 text-xs text-amber-100">
            <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>{initialNotice}</span>
          </div>
        )}

        {/* Mode switch tabs */}
        <div role="tablist" className="grid grid-cols-2 gap-2 mb-5">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'ely'}
            onClick={() => {
              setTab('ely');
              setError(null);
            }}
            className={`py-2 text-xs font-bold uppercase tracking-wider border-2 transition ${
              tab === 'ely'
                ? 'bg-[#0e4b11] border-[#4bd442] text-white'
                : 'bg-[#121712] border-[#2e3d2e] text-zinc-300 hover:text-white'
            }`}
          >
            Ely.by (рекомендуется)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'offline'}
            onClick={() => {
              setTab('offline');
              setError(null);
            }}
            className={`py-2 text-xs font-bold uppercase tracking-wider border-2 transition ${
              tab === 'offline'
                ? 'bg-[#2a342a] border-[#6b866b] text-white'
                : 'bg-[#121712] border-[#2e3d2e] text-zinc-300 hover:text-white'
            }`}
          >
            Оффлайн / тест
          </button>
        </div>

        {tab === 'ely' ? (
          <form onSubmit={handleElySubmit} className="space-y-3.5">
            <div>
              <label htmlFor="login-ely-user" className="block text-xs font-semibold text-zinc-200 mb-1">
                Никнейм или Email Ely.by
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5 pointer-events-none" />
                <input
                  id="login-ely-user"
                  ref={userInputRef}
                  type="text"
                  required
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="PlayerName или email@example.com"
                  className="w-full bg-[#0f140f] border-2 border-[#3c4f3c] focus:border-[#62cf55] pl-9 pr-3 py-2 text-sm text-white placeholder:text-zinc-500"
                />
              </div>
            </div>

            <div>
              <label htmlFor="login-ely-pass" className="block text-xs font-semibold text-zinc-200 mb-1">
                Пароль
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5 pointer-events-none" />
                <input
                  id="login-ely-pass"
                  ref={passInputRef}
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full bg-[#0f140f] border-2 border-[#3c4f3c] focus:border-[#62cf55] pl-9 pr-3 py-2 text-sm text-white placeholder:text-zinc-500"
                />
              </div>
            </div>

            {needs2FA && (
              <div className="p-3.5 bg-[#152216] border-2 border-[#3c9e35] space-y-2">
                <label htmlFor="login-ely-totp" className="block text-xs font-bold text-emerald-300">
                  Код двухфакторной защиты (2FA)
                </label>
                <p className="text-xs text-zinc-300 leading-snug">
                  Введите 6 цифр из приложения-аутентификатора Ely.by.
                </p>
                <input
                  id="login-ely-totp"
                  ref={totpInputRef}
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={totp}
                  onChange={(e) => setTotp(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
                  placeholder="123456"
                  className="w-full bg-[#0c110c] border-2 border-[#4a664a] focus:border-[#62cf55] px-3 py-2 text-sm font-mono tracking-[0.25em] text-white placeholder:text-zinc-500"
                />
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="text-xs text-red-200 bg-red-950/70 border border-red-700 px-3 py-2"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="mc-btn-play w-full py-2.5 text-sm font-extrabold uppercase tracking-widest text-white"
            >
              {loading ? 'Вход…' : needs2FA ? 'Подтвердить код 2FA' : 'Войти через Ely.by'}
            </button>

            <div className="pt-2 border-t border-[#263226] flex items-center justify-between text-xs">
              <span className="text-zinc-300">Ещё нет аккаунта?</span>
              <button
                type="button"
                onClick={() => onOpenExternal(ELY_BY.registerUrl)}
                className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200 font-semibold"
              >
                Регистрация на Ely.by
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleOfflineSubmit} className="space-y-3.5">
            <div className="flex items-start gap-2.5 p-3 bg-[#151c15] border border-[#324232] text-xs text-zinc-200">
              <WifiOff className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>
                Оффлайн-профиль подходит для одиночной игры или сервера без проверки Ely.by. Для
                автоматических скинов и входа без{' '}
                <code className="text-emerald-300">/register</code> используйте Ely.by.
              </span>
            </div>

            <div>
              <label htmlFor="login-offline-nick" className="block text-xs font-semibold text-zinc-200 mb-1">
                Игровой ник
              </label>
              <input
                id="login-offline-nick"
                type="text"
                required
                minLength={3}
                maxLength={16}
                value={offlineNick}
                onChange={(e) => setOfflineNick(e.target.value)}
                placeholder="Steve"
                className="w-full bg-[#0f140f] border-2 border-[#3c4f3c] focus:border-[#62cf55] px-3 py-2 text-sm text-white placeholder:text-zinc-500"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="text-xs text-red-200 bg-red-950/70 border border-red-700 px-3 py-2"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="mc-btn-stone w-full py-2.5 text-sm font-bold uppercase tracking-wider text-white"
            >
              Продолжить оффлайн
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
