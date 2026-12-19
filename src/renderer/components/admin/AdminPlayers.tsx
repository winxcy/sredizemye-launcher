import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Copy, Search, Send, ShieldCheck, UserPlus, X } from 'lucide-react';
import type { AdminServerSnapshot } from '../../../shared/types';
import { PlayerHeadAvatar } from '../PlayerHeadAvatar';
import { AdminConfirm, useAdminSearch } from './AdminControls';
import { duration, filters, playerList, type PlayerFilter, type SortPlayers } from './model';

type Action = 'kick' | 'ban' | 'unban' | 'op' | 'deop' | 'allow' | 'remove' | 'enable' | 'disable';
interface Target {
  action: Action;
  name: string;
  uuid?: string;
}
interface Props {
  profileId?: string;
  snapshot: AdminServerSnapshot | null;
  connected: boolean;
  busy: boolean;
  setBusy: (task: string | null) => void;
  onToast: (text: string) => void;
  announce: boolean;
  draft: string;
  setDraft: (value: string) => void;
}
const date = new Intl.DateTimeFormat('ru-RU', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const when = (ms: number) => (ms > 0 ? date.format(ms) : '—');
const world = (dimension: string) =>
  ({ overworld: 'Обычный мир', the_nether: 'Незер', the_end: 'Энд' })[dimension.replace(/^minecraft:/, '')] ||
  dimension;
const labels: Record<Action, string> = {
  kick: 'Кикнуть',
  ban: 'Заблокировать',
  unban: 'Снять бан',
  op: 'Выдать права оператора',
  deop: 'Снять права оператора',
  allow: 'Добавить в белый список',
  remove: 'Убрать из белого списка',
  enable: 'Включить белый список',
  disable: 'Выключить белый список',
};
const success: Record<Action, string> = {
  kick: 'отключён от сервера',
  ban: 'заблокирован',
  unban: 'разблокирован',
  op: 'теперь оператор',
  deop: 'лишён прав оператора',
  allow: 'добавлен в белый список',
  remove: 'удалён из белого списка',
  enable: 'Белый список включён',
  disable: 'Белый список выключен',
};
const playersPerPage = 48;

export function AdminPlayers({
  profileId,
  snapshot,
  connected,
  busy,
  setBusy,
  onToast,
  announce,
  draft,
  setDraft,
}: Props) {
  const api = window.sredizemye;
  const [filter, setFilter] = useState<PlayerFilter>('online');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortPlayers>('recent');
  const [limit, setLimit] = useState(playersPerPage);
  const [manual, setManual] = useState(false);
  const [nick, setNick] = useState('');
  const [expanded, setExpanded] = useState('');
  const [target, setTarget] = useState<Target | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [acting, setActing] = useState(false);
  const pending = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const chat = useRef<HTMLInputElement>(null);
  const manualInput = useRef<HTMLInputElement>(null);
  const rows = useMemo(
    () => playerList(snapshot?.players ?? [], filter, query, sort),
    [snapshot?.players, filter, query, sort],
  );
  const actual = useMemo(
    () => new Map(snapshot?.onlinePlayers.map((p) => [p.uuid, p])),
    [snapshot?.onlinePlayers],
  );
  const allow = !!snapshot?.metrics?.whitelistEnabled;
  const disabled = busy || !connected;
  const validNick = /^[A-Za-z0-9_]{1,16}$/.test(nick.trim());
  useAdminSearch(search, () => setQuery(''));
  useEffect(() => {
    if (announce) chat.current?.focus();
  }, [announce]);
  useEffect(() => {
    if (manual) manualInput.current?.focus();
  }, [manual]);
  useEffect(() => {
    setLimit(playersPerPage);
    setExpanded('');
  }, [filter, query, sort]);
  useEffect(() => {
    if (!connected) setTarget(null);
  }, [connected]);
  function confirm(action: Action, name = '', uuid?: string) {
    setError('');
    setTarget({ action, name, uuid: uuid || undefined });
    setReason(action === 'ban' ? 'Нарушение правил сервера' : '');
  }
  async function apply() {
    if (!target || pending.current || disabled) return;
    const { action, name, uuid } = target;
    const opts = { expectedProfileId: profileId };
    const command = () => {
      switch (action) {
        case 'kick':
          return api.adminKickPlayer({ ...opts, name, reason: reason.trim() });
        case 'ban':
          return api.adminBanPlayer({
            ...opts,
            name,
            uuid,
            reason: reason.trim() || 'Заблокирован администратором',
          });
        case 'unban':
          return api.adminUnbanPlayer({ ...opts, name, uuid });
        case 'op':
        case 'deop':
          return api.adminSetOp({ ...opts, name, op: action === 'op' });
        case 'allow':
          return api.adminSetWhitelist({ ...opts, addName: name });
        case 'remove':
          return api.adminSetWhitelist({ ...opts, removeName: name });
        case 'enable':
        case 'disable':
          return api.adminSetWhitelist({ ...opts, enabled: action === 'enable' });
      }
    };
    pending.current = true;
    setActing(true);
    setBusy('moderate');
    setError('');
    try {
      const result = await command();
      if (!result.ok) {
        setError(result.error || 'Не удалось применить действие.');
        return;
      }
      setTarget(null);
      if (nick.trim() === name) {
        setManual(false);
        setNick('');
      }
      onToast(result.output?.filter(Boolean).at(-1) || (name ? name + ' ' : '') + success[action]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка подключения.');
    } finally {
      pending.current = false;
      setActing(false);
      setBusy(null);
    }
  }
  async function send() {
    const text = draft.trim();
    if (!text || disabled || pending.current) return;
    pending.current = true;
    setBusy('broadcast');
    try {
      const result = await api.adminBroadcast(text, profileId);
      if (result.ok) setDraft('');
      onToast(
        result.ok
          ? 'Объявление отправлено в игровой чат'
          : result.error || 'Не удалось отправить объявление.',
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка подключения.');
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onToast('Скопировано');
    } catch {
      onToast('Не удалось скопировать.');
    }
  };
  return (
    <div className="ad-players">
      <div className="ad-controls">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className="ad-chat"
        >
          <input
            ref={chat}
            value={draft}
            onChange={(e) => setDraft(e.currentTarget.value)}
            maxLength={280}
            placeholder="Объявление в игровой чат"
            aria-label="Объявление в игровой чат"
            readOnly={pending.current}
          />
          <button className="ad-button ad-primary" type="submit" disabled={!draft.trim() || disabled}>
            <Send size={15} />
            Отправить
          </button>
        </form>
        <button type="button" className="ad-button" aria-pressed={manual} onClick={() => setManual(!manual)}>
          <UserPlus size={15} />
          По нику
        </button>
        <button
          type="button"
          className="ad-button"
          disabled={disabled || !snapshot}
          title={labels[allow ? 'disable' : 'enable']}
          onClick={() => confirm(allow ? 'disable' : 'enable')}
        >
          <ShieldCheck size={15} />
          Белый список · {!snapshot ? '—' : allow ? 'вкл' : 'выкл'}
        </button>
      </div>
      {manual && (
        <div className="ad-controls ad-manual">
          <input
            ref={manualInput}
            value={nick}
            onChange={(e) => setNick(e.currentTarget.value)}
            maxLength={16}
            placeholder="Ник игрока"
            aria-label="Ник игрока"
          />
          <button
            className="ad-button"
            type="button"
            disabled={disabled || !validNick}
            onClick={() => confirm('allow', nick.trim())}
          >
            В белый список
          </button>
          <button
            className="ad-button ad-red"
            type="button"
            disabled={disabled || !validNick}
            onClick={() => confirm('ban', nick.trim())}
          >
            Бан
          </button>
          <span>До 16 символов · A–Z, 0–9 и _</span>
          <button
            className="ad-button"
            type="button"
            aria-label="Закрыть действия по нику"
            onClick={() => setManual(false)}
          >
            <X size={15} />
          </button>
        </div>
      )}
      <div className="ad-controls ad-filters">
        <div className="ad-chips" role="group" aria-label="Фильтр игроков">
          {filters.map(([key, label]) => (
            <button
              type="button"
              key={key}
              data-filter={key}
              aria-pressed={key === filter}
              onClick={() => setFilter(key)}
            >
              {label}{' '}
              <b>
                {snapshot
                  ? key === 'all'
                    ? snapshot.players.length
                    : snapshot.players.filter((p) => p[key]).length
                  : '—'}
              </b>
            </button>
          ))}
        </div>
        <label className="ad-search">
          <Search size={15} />
          <input
            ref={search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            type="search"
            aria-label="Поиск игроков"
            placeholder="Ник или UUID"
            spellCheck={false}
          />
        </label>
        <select
          aria-label="Сортировка игроков"
          value={sort}
          onChange={(e) => setSort(e.currentTarget.value as SortPlayers)}
        >
          <option value="recent">По входу</option>
          <option value="name">По имени</option>
          <option value="time">По времени</option>
          <option value="ping">По пингу</option>
        </select>
      </div>
      {!rows.length && (
        <div className="ad-no-rows">
          {!connected
            ? 'Подключитесь к серверу для управления игроками.'
            : !snapshot
              ? 'Загружаем данные…'
              : query
                ? 'По этому запросу никого нет.'
                : filter === 'online'
                  ? 'Сейчас на сервере никого нет.'
                  : 'Здесь пока нет игроков.'}
          {(filter !== 'all' || query) && !!snapshot?.players.length && (
            <button
              className="ad-button"
              type="button"
              onClick={() => {
                setFilter('all');
                setQuery('');
              }}
            >
              Все игроки
            </button>
          )}
        </div>
      )}
      {rows.length > 0 && (
        <div className="ad-roster">
          <div className="ad-row ad-columns">
            <span>Игрок · {rows.length}</span>
            <span>Последний вход</span>
            <span>Время в игре</span>
            <span>Пинг</span>
          </div>
          {rows.slice(0, limit).map((p) => {
            const id = p.uuid || p.name;
            const live = actual.get(p.uuid);
            const ping = live?.pingMs ?? p.pingMs;
            const show = expanded === id;
            const coordinates = live && [live.x, live.y, live.z].join(' ');
            const button = (action: Action, text?: string) => (
              <button
                className={'ad-button ' + (action === 'ban' ? 'ad-red' : '')}
                type="button"
                disabled={disabled}
                title={labels[action]}
                onClick={() => confirm(action, p.name, p.uuid)}
              >
                {text || labels[action]}
              </button>
            );
            return (
              <article key={id} data-open={show}>
                <button
                  className="ad-row"
                  type="button"
                  aria-expanded={show}
                  onClick={() => setExpanded(show ? '' : id)}
                >
                  <span>
                    <PlayerHeadAvatar name={p.name} size={29} />
                    <i className="ad-dot" data-online={p.online} />
                    <strong>{p.name}</strong>
                    {p.op && <em>OP</em>}
                    {p.whitelisted && <em>Белый список</em>}
                    {p.banned && <em className="ad-red">Бан</em>}
                  </span>
                  <span>{when(p.lastSeenMs)}</span>
                  <span>{duration(p.totalPlaySeconds)}</span>
                  <span>{p.online && ping != null && ping >= 0 ? ping + ' мс' : '—'}</span>
                  <ChevronDown size={16} />
                </button>
                {show && (
                  <div className="ad-player-detail">
                    <div className="ad-details">
                      <button type="button" title="Скопировать ник" onClick={() => void copy(p.name)}>
                        {p.name}
                        <Copy size={12} />
                      </button>
                      {p.uuid && (
                        <button type="button" title="Скопировать UUID" onClick={() => void copy(p.uuid)}>
                          {p.uuid}
                          <Copy size={12} />
                        </button>
                      )}
                      <span>Входов {p.joinCount}</span>
                      <span>Первый вход {when(p.firstSeenMs)}</span>
                    </div>
                    {live && coordinates && (
                      <div className="ad-details">
                        <span>{world(live.dimension)}</span>
                        <button
                          type="button"
                          title="Скопировать координаты"
                          onClick={() => void copy(coordinates)}
                        >
                          {coordinates}
                          <Copy size={12} />
                        </button>
                        <span>{live.gameMode}</span>
                        <span>Здоровье {live.health}</span>
                      </div>
                    )}
                    {p.banned && p.banReason && <p className="ad-red">Причина бана · {p.banReason}</p>}
                    <div className="ad-controls">
                      {p.online && button('kick')}
                      {button(p.banned ? 'unban' : 'ban', p.banned ? 'Снять бан' : 'Бан')}
                      {button(p.whitelisted ? 'remove' : 'allow')}
                      {button(p.op ? 'deop' : 'op')}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
          {rows.length > limit && (
            <button className="ad-button" type="button" onClick={() => setLimit(limit + playersPerPage)}>
              Показать ещё {Math.min(playersPerPage, rows.length - limit)}
            </button>
          )}
        </div>
      )}
      {target && (
        <AdminConfirm
          title={labels[target.action] + (target.name ? ' · ' + target.name : '') + '?'}
          submit={labels[target.action]}
          error={error}
          busy={acting}
          onClose={() => setTarget(null)}
          onConfirm={() => void apply()}
        >
          {target.uuid && <code>{target.uuid}</code>}
          {(target.action === 'ban' || target.action === 'kick') && (
            <label>
              Причина
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={160}
                placeholder={target.action === 'kick' ? 'Необязательно' : 'Заблокирован администратором'}
              />
            </label>
          )}
          {target.action === 'op' && <p>Игрок получит доступ к командам оператора.</p>}
          {target.action === 'disable' && <p>Игроки вне белого списка смогут подключаться к серверу.</p>}
          {target.action === 'enable' && <p>Вход будет ограничен белым списком.</p>}
        </AdminConfirm>
      )}
    </div>
  );
}
