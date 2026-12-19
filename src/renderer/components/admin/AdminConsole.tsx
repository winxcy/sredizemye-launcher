import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, Copy, RefreshCw, Search, Terminal } from 'lucide-react';
import { AdminConfirm, useAdminSearch } from './AdminControls';
import { logLevel, requiresConfirmation, type LogFilter } from './model';

// Lives for the current admin view and account only. Do not persist command
// lines, console output or other potentially sensitive server data on disk.
export function useConsoleSession() {
  const [history, setHistory] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [output, setOutput] = useState<string[]>([]);
  const [filter, setFilter] = useState<LogFilter>('all');
  const [query, setQuery] = useState('');
  return { history, setHistory, draft, setDraft, output, setOutput, filter, setFilter, query, setQuery };
}

interface Props {
  profileId?: string;
  connected: boolean;
  busy: boolean;
  setBusy: (task: string | null) => void;
  lines: string[];
  setLines: (lines: string[]) => void;
  session: ReturnType<typeof useConsoleSession>;
  onToast: (text: string) => void;
}
const options: [LogFilter, string][] = [
  ['all', 'Все'],
  ['error', 'Ошибки'],
  ['warn', 'Предупреждения'],
  ['commands', 'Команды'],
];
export function AdminConsole({
  profileId,
  connected,
  busy,
  setBusy,
  lines,
  setLines,
  session,
  onToast,
}: Props) {
  const api = window.sredizemye;
  const { history, setHistory, draft, setDraft, output, setOutput, filter, setFilter, query, setQuery } =
    session;
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  // Keep the actual lines stable while reading an older entry. The bridge
  // sends a sliding window, so stopping scroll alone would still replace it.
  const [paused, setPaused] = useState<string[] | null>(null);
  const tail = paused === null;
  const log = paused ?? lines;
  const changed =
    paused !== null && (paused.length !== lines.length || paused.some((text, i) => text !== lines[i]));
  const [working, setWorking] = useState(false);
  const pending = useRef(false);
  const cursor = useRef(-1);
  const unsent = useRef('');
  const pane = useRef<HTMLPreElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const command = useRef<HTMLInputElement>(null);
  useAdminSearch(search, () => setQuery(''));
  const entries = useMemo(() => log.map((text) => ({ text, level: logLevel(text) })), [log]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const source = filter === 'commands' ? output.map((text) => ({ text, level: 'command' })) : entries;
    return source.filter(
      (line) =>
        (filter === 'all' || filter === 'commands' || line.level === filter) &&
        (!needle || line.text.toLowerCase().includes(needle)),
    );
  }, [entries, query, output, filter]);
  useLayoutEffect(() => {
    const el = pane.current;
    if (el && tail) el.scrollTop = el.scrollHeight;
  }, [filtered, tail]);
  useEffect(() => {
    if (!connected) {
      setConfirm('');
      setPaused(null);
    }
  }, [connected]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(filtered.map((p) => p.text).join('\n'));
      onToast('Строки скопированы');
    } catch {
      onToast('Не удалось скопировать строки.');
    }
  };
  async function run(cmd: string) {
    if (!cmd || pending.current || busy || !connected) return;
    pending.current = true;
    setError('');
    setWorking(true);
    setBusy('cmd');
    try {
      const result = await api.adminRunCommand(cmd, profileId);
      if (!result.ok) {
        setError(result.error || 'Не удалось выполнить команду.');
        return;
      }
      setDraft('');
      cursor.current = -1;
      setHistory((prev) => [cmd, ...prev.filter((c) => c !== cmd)].slice(0, 40));
      const answer = result.output?.length ? result.output : ['Команда выполнена'];
      setOutput((prev) => [...prev, '› /' + cmd.replace(/^\//, ''), ...answer].slice(-300));
      setFilter('commands');
      setQuery('');
      setPaused(null);
      setConfirm('');
      requestAnimationFrame(() => command.current?.focus());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось выполнить команду.');
    } finally {
      pending.current = false;
      setWorking(false);
      setBusy(null);
    }
  }
  const refresh = async () => {
    if (pending.current || busy || !connected) return;
    pending.current = true;
    setBusy('logs-tail');
    try {
      const result = await api.adminLogsTail(200, profileId);
      if (result.ok && result.lines) {
        setPaused(null);
        setLines(result.lines);
        if (filter === 'commands') setFilter('all');
      } else onToast(result.error || 'Не удалось обновить журнал.');
    } catch {
      onToast('Не удалось получить журнал.');
    } finally {
      pending.current = false;
      setBusy(null);
    }
  };
  return (
    <section className="ad-console" aria-label="Журнал и команды">
      <div className="ad-controls">
        <div className="ad-chips" role="group" aria-label="Уровень сообщений">
          {options.map(([key, label]) => (
            <button
              key={key}
              type="button"
              data-filter={key}
              aria-pressed={key === filter}
              onClick={() => {
                setFilter(key);
                setPaused(null);
              }}
            >
              {label}{' '}
              {['error', 'warn'].includes(key) && <b>{entries.filter((row) => row.level === key).length}</b>}
            </button>
          ))}
        </div>
        <label className="ad-search">
          <Search size={15} />
          <input
            ref={search}
            value={query}
            type="search"
            aria-label="Поиск в консоли"
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск в консоли"
            spellCheck={false}
          />
        </label>
        <button
          type="button"
          className="ad-button"
          disabled={!filtered.length}
          onClick={() => void copy()}
          title="Скопировать видимые строки"
          aria-label="Скопировать видимые строки"
        >
          <Copy size={15} />
        </button>
        <button
          type="button"
          className="ad-button"
          disabled={busy || !connected}
          onClick={() => void refresh()}
          title="Загрузить последние 200 строк"
          aria-label="Обновить журнал"
        >
          <RefreshCw size={15} />
        </button>
      </div>
      <div className="ad-terminal">
        <pre
          ref={pane}
          tabIndex={0}
          aria-label="Вывод сервера"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (filter === 'commands') return;
            const atEnd = el.scrollHeight - el.clientHeight - el.scrollTop < 8;
            if (tail && !atEnd) setPaused(lines);
            else if (!tail && atEnd && el.scrollHeight > el.clientHeight) setPaused(null);
          }}
        >
          {filtered.length ? (
            filtered.map((line, i) => (
              <span key={i} data-level={line.level}>
                {line.text + '\n'}
              </span>
            ))
          ) : (
            <span>
              {query
                ? 'Совпадений нет'
                : filter === 'commands'
                  ? 'Выполненные команды и ответы появятся здесь.'
                  : !connected
                    ? 'Нет связи с сервером.'
                    : filter === 'error'
                      ? 'Ошибок в последних строках нет.'
                      : filter === 'warn'
                        ? 'Предупреждений в последних строках нет.'
                        : 'Журнал пока пуст.'}
            </span>
          )}
        </pre>
        <div className="ad-tail">
          <span>
            {filter === 'commands' ? 'Команды за сеанс' : 'latest.log'} · Строк {filtered.length}
            {changed && <b role="status"> · Есть новые строки</b>}
          </span>
          {filter !== 'commands' && (
            <button
              type="button"
              aria-pressed={tail}
              onClick={() => setPaused(tail ? lines : null)}
              title={tail ? 'Приостановить обновление журнала' : 'Показать последние строки'}
            >
              <ArrowDownToLine size={13} />
              {tail ? 'Автопрокрутка' : 'Возобновить'}
            </button>
          )}
        </div>
        {error && !confirm && (
          <p className="ad-red" role="alert">
            {error}
          </p>
        )}
        <form
          className="ad-controls"
          onSubmit={(e) => {
            e.preventDefault();
            const cmd = draft.trim();
            if (busy || !connected || !cmd || pending.current) return;
            setError('');
            if (requiresConfirmation(cmd)) setConfirm(cmd);
            else void run(cmd);
          }}
        >
          <Terminal size={17} />
          <input
            ref={command}
            aria-label="Команда сервера"
            placeholder="Команда Minecraft · ↑ ↓ история"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            maxLength={400}
            readOnly={working}
            onChange={(e) => {
              setDraft(e.target.value);
              cursor.current = -1;
              setError('');
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || working)
                return;
              if (e.key === 'Enter' && e.repeat) {
                e.preventDefault();
                return;
              }
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
              e.preventDefault();
              if (cursor.current === -1) unsent.current = draft;
              cursor.current = Math.max(
                -1,
                Math.min(history.length - 1, cursor.current + (e.key === 'ArrowUp' ? 1 : -1)),
              );
              setDraft(cursor.current === -1 ? unsent.current : history[cursor.current]);
            }}
          />
          <button
            type="submit"
            className="ad-button ad-primary"
            disabled={!draft.trim() || busy || !connected}
          >
            {working ? 'Выполняю…' : 'Выполнить'}
          </button>
        </form>
      </div>
      {confirm && (
        <AdminConfirm
          title="Выполнить команду на сервере?"
          submit="Выполнить"
          busy={working}
          error={error}
          onClose={() => {
            setConfirm('');
            setError('');
          }}
          onConfirm={() => void run(confirm)}
        >
          <code>{confirm}</code>
          <p>Проверьте команду и выбранный сервер перед отправкой.</p>
        </AdminConfirm>
      )}
    </section>
  );
}
