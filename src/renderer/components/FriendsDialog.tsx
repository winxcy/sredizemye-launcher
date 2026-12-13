import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, RefreshCw, UsersRound, X } from 'lucide-react';
import type { FriendsSnapshot, ServerPingResult } from '../../shared/types';
import { friendPresence } from '../../shared/friends';
import { useDialogA11y } from '../hooks/useDialogA11y';
import { PlayerHeadAvatar } from './PlayerHeadAvatar';

const labels = { online: 'В сети', offline: 'Не в сети', unknown: 'Нет данных' };

export type PeopleView = 'players' | 'friends';

export function FriendsDialog({ onClose, initial, canShowFriends, address, lastPing }: {
  onClose: () => void; initial: PeopleView; canShowFriends: boolean; address: string; lastPing: ServerPingResult | null;
}) {
  const [view, setView] = useState(initial);
  const [copyResult, setCopyResult] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const [snapshot, setSnapshot] = useState<FriendsSnapshot | null>();
  const [ping, setPing] = useState<ServerPingResult | null>(lastPing);
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(Date.now);
  useDialogA11y(true, onClose, ref);

  const refresh = useCallback(async () => {
    if (pending.current || document.hidden) return;
    pending.current = true;
    setLoading(true);
    try {
      const [data, latest] = await Promise.all([
        canShowFriends ? window.sredizemye.getFriends().catch(() => null) : null,
        window.sredizemye.pingServer().catch(() => null),
      ]);
      setSnapshot(data);
      setPing(latest);
    } catch {
      setSnapshot(previous => previous ?? null);
      setPing(null);
    } finally {
      setNow(Date.now());
      pending.current = false;
      setLoading(false);
    }
  }, [canShowFriends]);

  useEffect(() => {
    const onShow = () => { setNow(Date.now()); void refresh(); };
    onShow();
    const timer = window.setInterval(onShow, 30_000);
    document.addEventListener('visibilitychange', onShow);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [refresh]);

  useEffect(() => {
    if (!ping?.online) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, Date.parse(ping.checkedAt) + 45_001 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [ping]);

  const presence = friendPresence(ping, now);
  const friends = (snapshot?.friends ?? []).map(f => ({ ...f, status: presence(f.uuid) }))
    .sort((a, b) => Number(b.status === 'online') - Number(a.status === 'online') || a.name.localeCompare(b.name, 'ru'));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-5"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="friends-title" tabIndex={-1}
        className="mc-panel people-panel w-full max-w-md max-h-[80vh] flex flex-col text-zinc-100">
        <div className="flex items-center gap-3 px-5 py-4 border-b border-white/10">
          <UsersRound size={20} className="text-[#8ddeaa]" />
          <h2 id="friends-title" className="font-bold flex-1">Игроки</h2>
          <button type="button" aria-label="Обновить список" disabled={loading} onClick={refresh}
            className="p-1 text-zinc-400 hover:text-white"><RefreshCw size={16} className={loading ? 'animate-spin' : ''} /></button>
          <button type="button" aria-label="Закрыть" onClick={onClose} className="p-1 text-zinc-400 hover:text-white"><X size={19} /></button>
        </div>
        {canShowFriends && <div className="people-tabs" role="group" aria-label="Показать игроков">
          <button type="button" aria-pressed={view === 'players'} onClick={() => setView('players')}>
            На сервере {ping?.online && ping.playerCountKnown !== false && ' · ' + ping.playersOnline}
          </button>
          <button type="button" aria-pressed={view === 'friends'} onClick={() => setView('friends')}>
            Друзья{friends.length > 0 && ' · ' + friends.length}
          </button>
        </div>}
        {view === 'players' ? <>
          <div className="flex items-center gap-3 px-5 py-3 text-sm">
            <span className={ping?.online ? 'text-teal-200' : 'text-zinc-300'}>
              {ping?.online ? 'Сервер онлайн' : loading ? 'Проверяем сервер…' : 'Сервер недоступен'}
            </span>
            {ping?.online && ping.playerCountKnown !== false && <span>{ping.playersOnline} / {ping.playersMax}</span>}
            {ping?.online && ping.latencyMs != null && <span className="ml-auto text-zinc-300">{ping.latencyMs} мс</span>}
          </div>
          <ul className="overflow-y-auto divide-y divide-white/5 px-5">
            {ping?.online && ping.playersSample?.map(player => (
              <li className="flex gap-3 items-center py-2.5" key={player.id || player.name}>
                <PlayerHeadAvatar name={player.name} size={28}/>
                <span className="truncate text-sm select-text">{player.name}</span>
              </li>
            ))}
          </ul>
          {ping?.online && (ping.playerCountKnown === false || !ping.playersOnline || ping.playersOnline > (ping.playersSample?.length ?? 0)) &&
            <p className="px-5 py-3 text-sm text-zinc-400">{ping.playerCountKnown !== false && ping.playersOnline === 0
              ? 'Сейчас на сервере никого нет.' : 'Сервер передал неполный список игроков.'}</p>}
          {!ping?.online && ping?.error && <p className="px-5 pb-3 text-xs text-zinc-400 break-words">{ping.error}</p>}
          <div className="px-5 py-3 border-t border-white/10 flex gap-3 items-center justify-between">
            <span className="font-mono text-xs text-zinc-300 select-text break-all">{address}</span>
            <button className="mc-btn-matte px-2.5 py-1.5 text-xs flex items-center gap-2 shrink-0" type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(address);
                  setCopyResult('Скопировано');
                } catch {
                  setCopyResult('Повторить');
                }
              }}>
              {copyResult === 'Скопировано' ? <Check size={14}/> : <Copy size={14}/>}{copyResult || 'Копировать'}
            </button>
          </div>
        </> : <>
        {friends.length ? (
          <ul className="overflow-y-auto divide-y divide-white/5 px-5">
            {friends.map(f => (
              <li key={f.uuid} className="flex gap-3 items-center py-3">
                <PlayerHeadAvatar name={f.name} size={28} />
                <span className="truncate flex-1 font-semibold text-sm">{f.name} {f.badge}</span>
                <span className={`text-xs ${f.status === 'online' ? 'text-[#8ddeaa]' : 'text-zinc-400'}`}>{labels[f.status]}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="p-5 text-sm">{snapshot === undefined ? 'Загружаем список…' : snapshot
            ? 'Здесь появятся друзья, которых вы добавите в игре.'
            : 'Зайдите на сервер с обновлённым модом TAB, чтобы получить список друзей для этого профиля.'}</p>
        )}
        <div className="border-t border-white/10 px-5 py-3 space-y-1.5 text-xs text-zinc-400">
          {snapshot && <p>Список и смайлики обновлены · {new Date(snapshot.updatedAt).toLocaleString('ru-RU')}</p>}
          {friends.some(f => f.status === 'unknown') && <p>У части игроков статус неизвестен.</p>}
          <p>Друзья и смайлики в игре — <code className="text-[#8ddeaa]">/tabfriends</code></p>
        </div>
        </>}
      </div>
    </div>
  );
}
