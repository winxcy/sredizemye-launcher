import React, { useState } from 'react';
import { X, ShieldCheck, ExternalLink, User, KeyRound, WifiOff } from 'lucide-react';
import { ELY_BY } from '../../shared/constants';
import type { LoginResult } from '../../shared/types';

interface Props {
  open: boolean;
  onClose: () => void;
  onLoginEly: (username: string, password: string, totpToken?: string) => Promise<LoginResult>;
  onLoginOffline: (username: string) => Promise<LoginResult>;
  onOpenExternal: (url: string) => void;
}

export const LoginModal: React.FC<Props> = ({
  open,
  onClose,
  onLoginEly,
  onLoginOffline,
  onOpenExternal,
}) => {
  const [tab, setTab] = useState<'ely' | 'offline'>('ely');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needs2FA, setNeeds2FA] = useState(false);
  const [offlineNick, setOfflineNick] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleElySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const res = await onLoginEly(username, password, needs2FA ? totp : undefined);
    setLoading(false);
    if (res.ok) {
      setPassword('');
      setTotp('');
      setNeeds2FA(false);
      onClose();
      return;
    }
    if (res.requires2FA) {
      setNeeds2FA(true);
    }
    setError(res.error || 'Не удалось выполнить вход.');
  };

  const handleOfflineSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const res = await onLoginOffline(offlineNick);
    setLoading(false);
    if (res.ok) {
      onClose();
    } else {
      setError(res.error || 'Некорректный ник.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
      <div className="mc-panel w-full max-w-md p-6 relative">
        <button
          onClick={onClose}
          className="absolute right-4 top-4 text-zinc-400 hover:text-white transition"
          aria-label="Закрыть"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2.5 mb-5">
          <div className="w-8 h-8 bg-[#0e4b11] border border-[#3c9e35] flex items-center justify-center">
            <ShieldCheck className="w-5 h-5 text-white" />
          </div>
          <div>
            <h2 className="text-lg font-bold tracking-wide text-white">Вход в СРЕДИЗЕМЬЕ</h2>
            <p className="text-xs text-zinc-400">Единый аккаунт и скины через Ely.by</p>
          </div>
        </div>

        {/* Mode switch tabs */}
        <div className="grid grid-cols-2 gap-2 mb-5">
          <button
            type="button"
            onClick={() => {
              setTab('ely');
              setError(null);
            }}
            className={`py-2 text-xs font-bold uppercase tracking-wider border-2 transition ${
              tab === 'ely'
                ? 'bg-[#0e4b11] border-[#4bd442] text-white'
                : 'bg-[#121712] border-[#283428] text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Ely.by (рекомендуется)
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('offline');
              setError(null);
            }}
            className={`py-2 text-xs font-bold uppercase tracking-wider border-2 transition ${
              tab === 'offline'
                ? 'bg-[#2a342a] border-[#5f755f] text-white'
                : 'bg-[#121712] border-[#283428] text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Оффлайн / тест
          </button>
        </div>

        {tab === 'ely' ? (
          <form onSubmit={handleElySubmit} className="space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1">
                Никнейм или Email Ely.by
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="PlayerName или email@example.com"
                  className="w-full bg-[#0f140f] border-2 border-[#2a372a] focus:border-[#4bd442] outline-none pl-9 pr-3 py-2 text-sm text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1">Пароль</label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full bg-[#0f140f] border-2 border-[#2a372a] focus:border-[#4bd442] outline-none pl-9 pr-3 py-2 text-sm text-white"
                />
              </div>
            </div>

            {needs2FA && (
              <div className="p-3 bg-[#1d281d] border border-[#3c9e35]">
                <label className="block text-xs font-semibold text-emerald-300 mb-1">
                  Код двухфакторной защиты (2FA)
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoFocus
                  required
                  value={totp}
                  onChange={(e) => setTotp(e.target.value)}
                  placeholder="123456"
                  className="w-full bg-[#0f140f] border-2 border-[#3c9e35] outline-none px-3 py-2 text-sm font-mono tracking-widest text-white"
                />
              </div>
            )}

            {error && (
              <div className="text-xs text-red-300 bg-red-950/60 border border-red-800 px-3 py-2">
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
              <span className="text-zinc-400">Ещё нет аккаунта?</span>
              <button
                type="button"
                onClick={() => onOpenExternal(ELY_BY.registerUrl)}
                className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 font-semibold"
              >
                Регистрация на Ely.by
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleOfflineSubmit} className="space-y-3.5">
            <div className="flex items-start gap-2.5 p-3 bg-[#151c15] border border-[#2d3b2d] text-xs text-zinc-300">
              <WifiOff className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>
                Оффлайн-профиль подходит для одиночной игры или сервера с{' '}
                <code className="text-emerald-300">online-mode=false</code>. Для игры с авто-скинами
                и без <code className="text-emerald-300">/register</code> используйте вход Ely.by.
              </span>
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1">Игровой ник</label>
              <input
                type="text"
                required
                minLength={3}
                maxLength={16}
                value={offlineNick}
                onChange={(e) => setOfflineNick(e.target.value)}
                placeholder="Steve"
                className="w-full bg-[#0f140f] border-2 border-[#2a372a] focus:border-[#4bd442] outline-none px-3 py-2 text-sm text-white"
              />
            </div>

            {error && (
              <div className="text-xs text-red-300 bg-red-950/60 border border-red-800 px-3 py-2">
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
