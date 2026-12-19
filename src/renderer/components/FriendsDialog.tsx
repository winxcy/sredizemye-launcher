import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Play, RefreshCw, Server, UsersRound, X } from 'lucide-react';
import type { ServerPingResult } from '../../shared/types';
import { isServerFull, isFreshPing } from '../../shared/friends';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { PlayerHeadAvatar } from './PlayerHeadAvatar';
import { ServerLatency } from './ServerLatency';

export type PeopleView = 'server' | 'friends';

export function FriendsDialog({
  onClose,
  initial,
  canShowFriends,
  address,
  lastPing,
  refreshing,
  onRefresh,
  onJoin,
  signedIn,
}: {
  onRefresh?: () => Promise<void>;
  refreshing?: boolean;
  onJoin?: () => void;
  signedIn?: boolean;
  onClose: () => void;
  initial: PeopleView;
  canShowFriends: boolean;
  address: string;
  lastPing: ServerPingResult | null;
}) {
  const [copyResult, setCopyResult] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useDialogA11y(true, onClose, ref);
  const ping = isFreshPing(lastPing) ? lastPing : null;
  const isFriends = canShowFriends && initial === 'friends';
  const friends = isFriends && ping?.online ? (ping.friendsOnline ?? []) : [];
  const status = !ping
    ? 'Проверяем сервер…'
    : !ping.online
      ? 'Сервер недоступен'
      : isServerFull(ping)
        ? 'Сервер заполнен'
        : 'Сервер онлайн';
  const empty = !ping
    ? 'Проверяем, кто в сети…'
    : !ping.online
      ? 'Когда сервер ответит, здесь появятся друзья в сети.'
      : ping.friendStatus === 'empty'
        ? 'Добавьте друзей в игре командой /tabfriends.'
        : ping.friendStatus === 'not-synced'
          ? 'Зайдите в игру, чтобы синхронизировать друзей из TAB.'
          : ping.friendStatus === 'complete'
            ? 'Сейчас никто из друзей не в сети.'
            : 'Пока не удалось подтвердить, кто из друзей в сети.';

  useEffect(() => {
    if (!copyResult) return;
    const timer = window.setTimeout(() => setCopyResult(''), 2200);
    return () => window.clearTimeout(timer);
  }, [copyResult]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="friends-title"
        tabIndex={-1}
        className="mc-panel people-panel w-full max-w-md max-h-[80vh] flex flex-col text-zinc-100"
      >
        <div className="flex items-center gap-3 px-5 py-4 border-b border-white/10">
          {isFriends ? (
            <UsersRound size={20} className="text-teal-200" />
          ) : (
            <Server size={19} className="text-teal-200" />
          )}
          <h2 id="friends-title" className="font-bold flex-1">
            {isFriends ? 'Друзья в сети' + (friends.length ? ' · ' + friends.length : '') : 'Сервер'}
          </h2>
          <button
            type="button"
            aria-label="Обновить статус"
            disabled={refreshing}
            onClick={() => void onRefresh?.()}
            className="p-1 text-zinc-400 hover:text-white"
          >
            <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            aria-label="Закрыть"
            onClick={onClose}
            className="p-1 text-zinc-400 hover:text-white"
          >
            <X size={19} />
          </button>
        </div>
        <div className="flex items-center gap-3 px-5 py-3 text-sm">
          <span className={ping?.online ? 'text-teal-200' : 'text-zinc-300'}>{status}</span>
          {ping?.online && ping.playerCountKnown !== false && (
            <span>
              {ping.playersOnline}
              {ping.playersMax > 0 && ' / ' + ping.playersMax}
            </span>
          )}
          <ServerLatency ping={ping} className="ml-auto" />
        </div>
        {isFriends ? (
          <>
            {friends.length ? (
              <ul aria-label="Друзья в сети" className="overflow-y-auto divide-y divide-white/5 px-5">
                {friends.map((f, i) => (
                  <li key={f.name + i} className="flex gap-3 items-center py-3">
                    <PlayerHeadAvatar name={f.name} size={32} />
                    <span className="truncate flex-1 font-semibold text-sm">
                      {f.name} {f.badge}
                    </span>
                    <span className="text-xs text-teal-200">В сети</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-4 text-sm text-zinc-200" role="status">
                {empty}
              </p>
            )}
            {ping?.friendStatus === 'partial' && (
              <p className="px-5 pb-3 text-xs text-zinc-400">Сервер передал данные только о части игроков.</p>
            )}
          </>
        ) : (
          <>
            {ping?.error && <p className="px-5 pb-3 text-xs text-zinc-400 break-words">{ping.error}</p>}
            <div className="px-5 py-3 border-t border-white/10 flex gap-3 items-center justify-between">
              <span className="font-mono text-xs text-zinc-300 select-text break-all">{address}</span>
              <button
                className="mc-btn-matte px-2.5 py-1.5 text-xs flex items-center gap-2 shrink-0"
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(address);
                    setCopyResult('Скопировано');
                  } catch {
                    setCopyResult('Повторить');
                  }
                }}
              >
                {copyResult === 'Скопировано' ? <Check size={14} /> : <Copy size={14} />}
                {copyResult || 'Копировать'}
              </button>
            </div>
          </>
        )}
        <div className="people-footer">
          <span aria-live="polite">
            {refreshing
              ? 'Обновляем…'
              : ping
                ? 'Проверено в ' + new Date(ping.checkedAt).toLocaleTimeString('ru-RU')
                : 'Проверяем сервер…'}
          </span>
          {onJoin && ping?.online && !isServerFull(ping) && (
            <button
              type="button"
              className="mc-btn-play"
              onClick={onJoin}
              title="Подключиться один раз, сохранив настройки"
            >
              <Play size={14} fill="currentColor" />
              {signedIn ? 'Играть на сервере' : 'Войти и играть'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
