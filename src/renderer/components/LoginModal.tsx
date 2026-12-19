import React, { useEffect, useRef, useState } from 'react';
import logo from '../assets/logo.png';
import { X, ExternalLink, User, KeyRound, WifiOff, Info, Eye, EyeOff } from 'lucide-react';
import { ELY_BY } from '../../shared/constants';
import type { AuthMode, LoginResult } from '../../shared/types';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface Props {
  open: boolean;
  onClose: () => void;
  onLoginEly: (username: string, password: string, totpToken?: string) => Promise<LoginResult>;
  onLoginOffline: (username: string) => Promise<LoginResult>;
  onOpenExternal: (url: string) => void;
  onSuccess?: () => void;
  nextAction?: string;
  initialUsername?: string;
  initialNotice?: string | null;
  authMode?: AuthMode;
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
  nextAction,
  authMode = 'ely-online',
}) => {
  const allowOfflineTab = authMode !== 'ely-online';
  const [tab, setTab] = useState<'ely' | 'offline'>('ely');
  const [username, setUsername] = useState(initialUsername);
  const [visible, setVisible] = useState(false);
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
  const elyTabRef = useRef<HTMLButtonElement | null>(null);
  const offlineTabRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const requestGenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestGenRef.current++;
    };
  }, []);

  useEffect(() => {
    if (open) {
      setVisible(false);
      setUsername(initialUsername);
      setPassword('');
      setTotp('');
      setNeeds2FA(false);
      setError(null);
      setLoading(false);
      requestGenRef.current++;
    }
  }, [open, initialUsername]);

  const safeClose = () => {
    if (loading) return;
    requestGenRef.current++;
    onClose();
  };

  useDialogA11y(open, safeClose, dialogRef, initialUsername ? passInputRef : userInputRef);

  useEffect(() => {
    if (!needs2FA || loading) return;
    const rafId = requestAnimationFrame(() => {
      totpInputRef.current?.focus();
      totpInputRef.current?.select();
    });
    return () => cancelAnimationFrame(rafId);
  }, [needs2FA, loading]);

  const resetChallenge = () => {
    setNeeds2FA(false);
    setTotp('');
    setError(null);
  };

  if (!open) return null;

  const activeTab = allowOfflineTab ? tab : 'ely';

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (loading) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = activeTab === 'ely' ? 'offline' : 'ely';
    setTab(next);
    setError(null);
    (next === 'ely' ? elyTabRef : offlineTabRef).current?.focus();
  };

  const handleElySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    if (needs2FA) {
      const cleaned = totp.replace(/\s+/g, '');
      if (!/^\d{6}$/.test(cleaned)) {
        setError('Введите ровно 6 цифр из приложения-аутентификатора.');
        totpInputRef.current?.focus();
        return;
      }
    }

    const gen = ++requestGenRef.current;
    setLoading(true);
    setError(null);
    try {
      const cleanedTotp = needs2FA ? totp.replace(/\s+/g, '') : undefined;
      const res = await onLoginEly(username.trim(), password, cleanedTotp);
      if (!mountedRef.current || gen !== requestGenRef.current) return;

      if (res.ok) {
        setPassword('');
        setTotp('');
        setNeeds2FA(false);
        onSuccess?.();
        onClose();
        return;
      }

      if (res.requires2FA) {
        if (!needs2FA) {
          setVisible(false);
          setNeeds2FA(true);
          setError(null);
        } else {
          setError(res.error || 'Неверный код 2FA — проверьте 6 цифр и попробуйте снова.');
        }
        return;
      }

      setError(res.error || 'Не удалось выполнить вход.');
    } catch (err) {
      if (!mountedRef.current || gen !== requestGenRef.current) return;
      setError(err instanceof Error ? err.message : 'Ошибка связи с лаунчером при входе.');
    } finally {
      if (mountedRef.current && gen === requestGenRef.current) {
        setLoading(false);
      }
    }
  };

  const handleOfflineSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    const gen = ++requestGenRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await onLoginOffline(offlineNick.trim());
      if (!mountedRef.current || gen !== requestGenRef.current) return;
      if (res.ok) {
        onSuccess?.();
        onClose();
      } else {
        setError(res.error || 'Некорректный ник.');
      }
    } catch (err) {
      if (!mountedRef.current || gen !== requestGenRef.current) return;
      setError(err instanceof Error ? err.message : 'Не удалось создать оффлайн-профиль.');
    } finally {
      if (mountedRef.current && gen === requestGenRef.current) {
        setLoading(false);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/72 backdrop-blur-xs p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) safeClose();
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
          disabled={loading}
          onClick={safeClose}
          className="absolute right-4 top-4 text-zinc-400 hover:text-white disabled:opacity-40 transition p-1"
          aria-label="Закрыть"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-5">
          <img src={logo} alt="" width="38" height="38" className="rounded-md" draggable={false}/>
          <div>
            <h2 id="login-modal-title" className="text-lg font-bold text-white">
              Вход в Средиземье
            </h2>
            <p className="text-xs text-zinc-400">{nextAction ?? 'Аккаунт и скины Ely.by'}</p>
          </div>
        </div>

        {initialNotice && !needs2FA && (
          <div className="mb-4 flex items-start gap-2 bg-amber-950/45 border-l-2 border-amber-400 px-3 py-2 text-xs text-amber-100">
            <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>{initialNotice}</span>
          </div>
        )}

        {/* Mode switch tabs (hidden automatically once server switches to ely-online) */}
        {allowOfflineTab && (
          <div
            role="tablist"
            onKeyDown={handleTabKeyDown}
            className="grid grid-cols-2 gap-1.5 mb-5 p-1 bg-black/35"
          >
            <button
              ref={elyTabRef}
              type="button"
              disabled={loading}
              role="tab"
              aria-selected={activeTab === 'ely'}
              tabIndex={activeTab === 'ely' ? 0 : -1}
              onClick={() => {
                setTab('ely');
                setError(null);
              }}
              className={`py-2 text-xs font-semibold transition ${
                activeTab === 'ely'
                  ? 'bg-[#2f7d4e]/30 text-white border-b-2 border-[#64bd86]'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Ely.by (рекомендуется)
            </button>
            <button
              ref={offlineTabRef}
              type="button"
              disabled={loading}
              role="tab"
              aria-selected={activeTab === 'offline'}
              tabIndex={activeTab === 'offline' ? 0 : -1}
              onClick={() => {
                setTab('offline');
                setError(null);
              }}
              className={`py-2 text-xs font-semibold transition ${
                activeTab === 'offline'
                  ? 'bg-white/[0.08] text-white border-b-2 border-zinc-400'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Оффлайн / тест
            </button>
          </div>
        )}

        {activeTab === 'ely' ? (
          <form onSubmit={handleElySubmit} className={needs2FA ? 'space-y-2.5' : 'space-y-3.5'}>
            <div>
              <label
                htmlFor="login-ely-user"
                className="block text-[13px] font-semibold text-zinc-300 mb-1.5"
              >
                Ник или почта Ely.by
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5 pointer-events-none" />
                <input
                  id="login-ely-user"
                  ref={userInputRef}
                  type="text"
                  required
                  autoComplete="username"
                  readOnly={loading}
                  value={username}
                  onChange={(e) => { setUsername(e.target.value); resetChallenge(); }}
                  placeholder="PlayerName или email@example.com"
                  className="w-full bg-[#0c0f0e] border border-white/[0.15] focus:border-[#64bd86] pl-9 pr-3 py-2 text-sm text-white placeholder:text-zinc-500"
                />
              </div>
            </div>

            <div className="relative">
              <label
                htmlFor="login-ely-pass"
                className="block text-[13px] font-semibold text-zinc-300 mb-1.5"
              >
                Пароль
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5 pointer-events-none" />
                <input
                  id="login-ely-pass"
                  ref={passInputRef}
                  type={visible ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  readOnly={loading}
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); resetChallenge(); }}
                  placeholder="••••••••"
                  className="w-full bg-[#0c0f0e] border border-white/[0.15] focus:border-[#64bd86] pl-9 pr-11 py-2 text-sm text-white placeholder:text-zinc-500"
                />
                <button
                  type="button"
                  aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
                  onClick={() => setVisible(!visible)}
                  className="mc-btn-ghost absolute right-0 top-0 h-full px-3 text-zinc-300"
                >
                  {visible ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <button
                type="button"
                onClick={() => onOpenExternal(ELY_BY.recoveryUrl)}
                className="absolute top-0 right-0 text-[13px] text-[#8cd6a5] hover:underline"
              >
                Забыли пароль?
              </button>
            </div>

            {needs2FA && (
              <div className="p-3.5 bg-[#2f7d4e]/15 border-l-2 border-[#64bd86] space-y-2">
                <label htmlFor="login-ely-totp" className="block text-xs font-bold text-[#89d6a7]">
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
                  readOnly={loading}
                  required
                  value={totp}
                  onChange={(e) => {
                    // Normalize before truncating so a pasted “123 456” keeps its last digit.
                    setTotp(e.target.value.replace(/\D/g, '').slice(0, 6));
                    setError(null);
                  }}
                  placeholder="123456"
                  className="w-full bg-[#0b0e0d] border border-[#64bd86]/55 focus:border-[#89d6a7] px-3 py-2 text-sm font-mono tracking-[0.25em] text-white placeholder:text-zinc-500"
                />
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="text-xs text-red-200 bg-red-950/65 border-l-2 border-red-500 px-3 py-2"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="mc-btn-play w-full py-2.5 text-sm font-bold text-white"
            >
              {loading ? 'Вход…' : needs2FA ? 'Подтвердить код 2FA' : 'Войти через Ely.by'}
            </button>

            <div className="pt-3 border-t border-white/[0.08] flex items-center justify-between text-xs">
              <span className="text-zinc-400">Ещё нет аккаунта?</span>
              <button
                type="button"
                onClick={() => onOpenExternal(ELY_BY.registerUrl)}
                className="inline-flex items-center gap-1 text-[#64bd86] hover:text-[#89d6a7] font-semibold transition"
              >
                Регистрация на Ely.by
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleOfflineSubmit} className="space-y-3.5">
            <div className="flex items-start gap-2.5 p-3 bg-white/[0.03] border-l-2 border-zinc-500 text-xs text-zinc-300">
              <WifiOff className="w-4 h-4 text-zinc-400 shrink-0 mt-0.5" />
              <span>
                Оффлайн-профиль подходит для одиночной игры или тестового запуска. Для автоматических скинов и
                входа без <code className="text-[#89d6a7]">/register</code> используйте Ely.by.
              </span>
            </div>

            <div>
              <label
                htmlFor="login-offline-nick"
                className="block text-[13px] font-semibold text-zinc-300 mb-1.5"
              >
                Игровой ник
              </label>
              <input
                id="login-offline-nick"
                type="text"
                required
                minLength={3}
                maxLength={16}
                pattern="[A-Za-z0-9_]{3,16}"
                title="Латинские буквы, цифры и подчёркивание (3–16 символов)"
                readOnly={loading}
                value={offlineNick}
                onChange={(e) => setOfflineNick(e.target.value)}
                placeholder="Steve"
                className="w-full bg-[#0c0f0e] border border-white/[0.15] focus:border-[#64bd86] px-3 py-2 text-sm text-white placeholder:text-zinc-500"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="text-xs text-red-200 bg-red-950/65 border-l-2 border-red-500 px-3 py-2"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="mc-btn-matte w-full py-2.5 text-sm font-semibold text-white"
            >
              {loading ? 'Вход…' : 'Продолжить оффлайн'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
