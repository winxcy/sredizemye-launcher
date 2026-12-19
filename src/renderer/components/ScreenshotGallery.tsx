import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
} from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FolderInput,
  FolderOpen,
  FolderSearch,
  ImagePlus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { ScreenshotItem } from '../../shared/types';
import { copyOriginal, photoId } from '../hooks/useScreenshot';
import { formatBytes } from '../utils/launch-summary';
import { ScreenshotViewer, Thumbnail, type FileOperation } from './ScreenshotViewer';
import './gallery.css';

interface Props {
  profileId?: string;
  onToast: (msg: string) => void;
  isMac: boolean;
  active: boolean;
}
const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const pageSize = 60;
const detail = (err: unknown) => {
  const reason =
    err instanceof Error ? err.message.replace(/^Error invoking remote method .*?: Error: /, '') : '';
  return reason && reason.length <= 145
    ? reason
    : 'Не удалось выполнить действие. Проверьте доступ к файлам.';
};
type Action = FileOperation | 'import' | 'folder';
const progress = {
  copy: 'Копирую оригинал…',
  export: 'Копирую файлы…',
  move: 'Перемещаю файлы…',
  import: 'Добавляю снимки…',
  reveal: 'Открываю папку…',
  open: 'Открываю снимок…',
  folder: 'Открываю папку…',
};

export function ScreenshotGallery({ profileId, onToast, isMac, active }: Props) {
  const api = window.sredizemye;
  const [all, setAll] = useState<ScreenshotItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState('');
  const [query, setQuery] = useState('');
  const [order, setOrder] = useState('latest');
  const [selection, setSelection] = useState(new Set<string>());
  const [open, setOpen] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState<Action | null>(null);
  const [drop, setDrop] = useState(false);
  const [message, setMessage] = useState('');
  const pending = useRef(false);
  const request = useRef(0);
  const mounted = useRef(false);
  const anchor = useRef<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const restore = useRef<{ y: number; name: string } | null>(null);
  const depth = useRef(0);
  const refresh = useCallback(
    async (manual = false) => {
      const seq = ++request.current;
      if (manual) setLoading(true);
      try {
        const list = await api.listScreenshots(profileId);
        if (seq !== request.current) return;
        setAll((old) =>
          old.length === list.length && old.every((p, i) => photoId(p) === photoId(list[i])) ? old : list,
        );
        setProblem('');
        const valid = new Set(list.map(photoId));
        setSelection((old) =>
          [...old].every((id) => valid.has(id)) ? old : new Set([...old].filter((id) => valid.has(id))),
        );
        setOpen((old) => (old && !valid.has(old) ? null : old));
      } catch (err) {
        if (seq === request.current) setProblem(detail(err));
      } finally {
        if (seq === request.current) setLoading(false);
      }
    },
    [api, profileId],
  );

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      request.current++;
    };
  }, [refresh]);
  useEffect(() => {
    if (!active) return;
    const update = () => {
      if (!pending.current && document.hasFocus()) void refresh();
    };
    const timer = window.setInterval(update, 15000);
    window.addEventListener('focus', update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', update);
    };
  }, [active, refresh]);

  const items = useMemo(() => {
    const term = query.trim().toLowerCase();
    const matches = term
      ? all.filter(
          (p) => p.filename.toLowerCase().includes(term) || dateFormat.format(p.mtimeMs).includes(term),
        )
      : all;
    if (order === 'oldest') return [...matches].reverse();
    if (order === 'size') return [...matches].sort((a, b) => b.sizeBytes - a.sizeBytes);
    return matches;
  }, [all, query, order]);
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(page, pages - 1);
  const index = open ? items.findIndex((p) => photoId(p) === open) : -1;
  const selected = useMemo(
    () => (selection.size ? items.filter((p) => selection.has(photoId(p))) : []),
    [items, selection],
  );
  const clear = () => {
    setSelection(new Set());
    anchor.current = null;
  };
  const resetSearch = (value: string) => {
    clear();
    setQuery(value);
    setPage(0);
  };
  const back = () => {
    setOpen(null);
    if (index !== -1) setPage(Math.floor(index / pageSize));
  };
  const show = (n: number) => {
    if (!items.length) return;
    const id = photoId(items[(n + items.length) % items.length]);
    restore.current = { y: grid.current?.scrollTop ?? restore.current?.y ?? 0, name: id };
    setOpen(id);
  };
  useLayoutEffect(() => {
    const box = grid.current;
    if (open || !box) return;
    const saved = restore.current;
    box.scrollTop = saved?.y ?? 0;
    if (saved) {
      const target = Array.from(box.querySelectorAll<HTMLButtonElement>('.shot-open')).find(
        (el) => el.dataset.id === saved.name,
      );
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest' });
      restore.current = null;
    }
  }, [current, query, order, open]);

  async function act(action: Action, files: ScreenshotItem[] = [], dropped?: File[]) {
    if (pending.current || !active) return;
    pending.current = true;
    setBusy(action);
    setMessage('');
    try {
      if (action === 'copy') {
        await copyOriginal(files[0], profileId);
        if (mounted.current) onToast('Снимок скопирован в исходном разрешении');
      } else if (action === 'folder') await api.openScreenshotsFolder(profileId);
      else if (action === 'reveal') await api.showScreenshot(files[0], profileId);
      else if (action === 'open') {
        const result = await api.openScreenshot(files[0], profileId);
        if (!result.ok) throw new Error(result.error);
      } else {
        const result = dropped
          ? await api.importDroppedScreenshots(dropped, profileId)
          : await api.transferScreenshots(action === 'export' ? 'copy' : action, files, profileId);
        if (!mounted.current || result.cancelled) return;
        const label = action === 'move' ? 'Перемещено' : action === 'import' ? 'Добавлено' : 'Скопировано';
        const done = label + ' ' + result.completed;
        if (result.failed) {
          setMessage(
            (result.completed ? done + ' · ' : '') +
              'Пропущено ' +
              result.failed +
              '. ' +
              (result.firstError ?? 'Проверьте файлы.'),
          );
          if (result.skipped && index < 0) {
            const skipped = new Set(result.skipped);
            setSelection(new Set(files.filter((item) => skipped.has(item.filename)).map(photoId)));
          }
        } else {
          onToast(done);
          clear();
        }
        if (action === 'import' && result.completed) {
          setOpen(null);
          resetSearch('');
          setOrder('latest');
          restore.current = null;
          grid.current?.scrollTo(0, 0);
        }
        if (action !== 'export' || result.failed) await refresh();
      }
    } catch (err) {
      if (mounted.current) {
        setMessage(detail(err));
        void refresh();
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(null);
    }
  }
  function toggle(item: ScreenshotItem, range: boolean) {
    const id = photoId(item);
    const next = new Set(selection);
    const from = anchor.current && range ? items.findIndex((p) => photoId(p) === anchor.current) : -1;
    if (from >= 0) {
      const to = items.indexOf(item);
      items.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((p) => next.add(photoId(p)));
    } else {
      if (next.has(id)) next.delete(id);
      else next.add(id);
      anchor.current = id;
    }
    setSelection(next);
  }
  function choose(e: MouseEvent, item: ScreenshotItem, i: number) {
    if (e.ctrlKey || e.metaKey || e.shiftKey) toggle(item, e.shiftKey);
    else show(i);
  }
  function drag(e: DragEvent, item: ScreenshotItem) {
    e.preventDefault();
    if (pending.current || !active) return;
    const files = index < 0 && selection.has(photoId(item)) ? selected : [item];
    void api
      .dragScreenshots(files, profileId)
      .then(() => {
        if (mounted.current) void refresh();
      })
      .catch((err) => {
        if (mounted.current) setMessage(detail(err));
      });
  }
  useEffect(() => {
    if (!active) return;
    const keydown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const input =
        e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable=true]');
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === 'Escape') {
        if (message) setMessage('');
        else if (index >= 0) back();
        else if (selection.size) clear();
        else if (query) resetSearch('');
        else if (input) (input as HTMLElement).blur();
        else return;
      } else if (mod && e.code === 'KeyF' && index < 0) {
        search.current?.focus();
        search.current?.select();
      } else if (input) return;
      else if (mod && e.code === 'KeyA' && index < 0) setSelection(new Set(items.map(photoId)));
      else if (mod && e.code === 'KeyC') {
        const id =
          e.target instanceof Element
            ? e.target.closest('.shot-tile')?.querySelector<HTMLButtonElement>('.shot-open')?.dataset.id
            : undefined;
        const file =
          index >= 0
            ? items[index]
            : selected.length
              ? selected.length === 1
                ? selected[0]
                : null
              : items.find((p) => photoId(p) === id);
        if (!file) return;
        if (!e.repeat) void act('copy', [file]);
      } else if (
        index < 0 &&
        !mod &&
        e.target instanceof Element &&
        e.target.matches('.shot-open') &&
        ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)
      ) {
        const tile = e.target as HTMLButtonElement;
        const n = items.findIndex((p) => photoId(p) === tile.dataset.id);
        if (n < 0 || !tile.parentElement?.parentElement) return;
        const cols = getComputedStyle(tile.parentElement.parentElement).gridTemplateColumns.split(' ').length;
        const delta =
          e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' ? -cols : cols;
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : Math.min(items.length - 1, Math.max(0, n + delta));
        const targetPage = Math.floor(next / pageSize);
        if (targetPage !== current) {
          restore.current = { y: 0, name: photoId(items[next]) };
          setPage(targetPage);
        } else {
          const target = grid.current?.querySelectorAll<HTMLButtonElement>('.shot-open')[next % pageSize];
          target?.focus({ preventScroll: true });
          target?.scrollIntoView({ block: 'nearest' });
        }
      } else if (index >= 0 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'))
        show(index + (e.key === 'ArrowRight' ? 1 : -1));
      else if (index >= 0 && (e.key === 'Home' || e.key === 'End'))
        show(e.key === 'Home' ? 0 : items.length - 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  });
  const copy = (item: ScreenshotItem, compact = false) => (
    <button
      type="button"
      disabled={!!busy}
      className={compact ? 'shot-quick' : 'shot-primary'}
      aria-label="Копировать изображение"
      title={'Скопировать оригинал в буфер (' + (isMac ? '⌘C' : 'Ctrl+C') + ')'}
      onClick={() => void act('copy', [item])}
    >
      <Copy />
      {!compact && 'Копировать'}
    </button>
  );
  return (
    <section
      className="shots"
      aria-label="Галерея"
      onDragEnter={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          depth.current++;
          setDrop(true);
        }
      }}
      onDragLeave={() => {
        if (--depth.current <= 0) {
          depth.current = 0;
          setDrop(false);
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = busy ? 'none' : 'copy';
      }}
      onDrop={(e) => {
        e.preventDefault();
        depth.current = 0;
        setDrop(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length) void act('import', [], files);
      }}
    >
      {(message || problem) && (
        <div role="alert" className="shot-warning">
          <AlertTriangle size={17} />
          {message || problem}
          <button
            type="button"
            onClick={() => {
              setMessage('');
              setProblem('');
            }}
            aria-label="Скрыть сообщение"
          >
            <X />
          </button>
        </div>
      )}
      {index >= 0 ? (
        <ScreenshotViewer
          items={items}
          index={index}
          profileId={profileId}
          isMac={isMac}
          disabled={!!busy}
          copy={copy(items[index])}
          onBack={back}
          onShow={show}
          onDrag={drag}
          onAction={act}
        />
      ) : (
        <>
          <header className="shot-tools">
            <h1>Галерея</h1>
            <span className="shot-count">
              {query ? items.length + ' / ' : ''}
              {all.length}
            </span>
            <div className="shot-filter">
              <Search size={16} />
              <input
                ref={search}
                type="search"
                aria-label="Поиск снимков"
                placeholder="Имя или дата"
                value={query}
                onChange={(e) => resetSearch(e.target.value)}
              />
            </div>
            <select
              aria-label="Порядок снимков"
              value={order}
              onChange={(e) => {
                setOrder(e.target.value);
                setPage(0);
              }}
            >
              <option value="latest">Сначала новые</option>
              <option value="oldest">Сначала старые</option>
              <option value="size">По размеру</option>
            </select>
            <div className="shot-actions">
              <button
                type="button"
                aria-label="Обновить снимки"
                title="Обновить галерею"
                disabled={loading || !!busy}
                onClick={() => void refresh(true)}
              >
                <RefreshCw />
              </button>
              <button
                type="button"
                className="shot-caption"
                disabled={!!busy}
                title="Открыть папку снимков"
                onClick={() => void act('folder')}
              >
                <FolderOpen />
                Папка
              </button>
              <button
                type="button"
                className="shot-primary"
                disabled={!!busy}
                onClick={() => void act('import')}
              >
                <ImagePlus />
                Добавить
              </button>
            </div>
          </header>
          {!items.length ? (
            <div className="shot-blank">
              <div>{query ? <Search /> : <Camera />}</div>
              <h2>
                {loading
                  ? 'Загружаю снимки…'
                  : problem
                    ? 'Папка недоступна'
                    : query
                      ? 'Снимки не найдены'
                      : 'Здесь будут снимки из игры'}
              </h2>
              {problem ? (
                <button type="button" onClick={() => void refresh(true)}>
                  Повторить
                </button>
              ) : query ? (
                <button type="button" onClick={() => resetSearch('')}>
                  Сбросить поиск
                </button>
              ) : (
                !loading && (
                  <>
                    <p>
                      Нажмите <kbd>F2</kbd> в игре или перетащите сюда файлы PNG, JPG и WebP.
                    </p>
                    <button
                      type="button"
                      className="shot-primary"
                      disabled={!!busy}
                      onClick={() => void act('import')}
                    >
                      <ImagePlus />
                      Выбрать файлы
                    </button>
                  </>
                )
              )}
            </div>
          ) : (
            <div ref={grid} className="shot-scroll">
              <div className="shot-grid">
                {items.slice(current * pageSize, (current + 1) * pageSize).map((item, i) => {
                  const id = photoId(item);
                  const checked = selection.has(id);
                  return (
                    <article className="shot-tile" key={id} data-checked={checked}>
                      <button
                        type="button"
                        className="shot-open"
                        data-id={id}
                        draggable
                        title={item.filename}
                        onDragStart={(e) => drag(e, item)}
                        onClick={(e) => choose(e, item, i + current * pageSize)}
                        aria-label={'Открыть ' + item.filename}
                      >
                        <Thumbnail item={item} profileId={profileId} />
                        <span className="shot-info">
                          <span>{dateFormat.format(item.mtimeMs)}</span>
                          <span>{formatBytes(item.sizeBytes)}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="shot-mark"
                        aria-pressed={checked}
                        aria-label={'Выбрать ' + item.filename}
                        title="Выбрать снимок · Shift для диапазона"
                        onClick={(e) => toggle(item, e.shiftKey)}
                      >
                        <Check />
                      </button>
                      {copy(item, true)}
                    </article>
                  );
                })}
              </div>
            </div>
          )}
          {!!items.length && (
            <footer className="shot-footer">
              {selected.length ? (
                <>
                  <button
                    type="button"
                    onClick={clear}
                    title="Снять выделение (Esc)"
                    aria-label="Снять выделение"
                  >
                    <X />
                  </button>
                  <b>Выбрано {selected.length}</b>
                  <div className="shot-actions">
                    {selected.length === 1 && (
                      <button
                        type="button"
                        onClick={() => void act('reveal', selected)}
                        disabled={!!busy}
                        aria-label="Показать файл"
                        title="Показать файл"
                      >
                        <FolderSearch />
                      </button>
                    )}
                    {selected.length === 1 && copy(selected[0])}
                    <button
                      type="button"
                      className="shot-caption"
                      onClick={() => void act('export', selected)}
                      disabled={!!busy}
                    >
                      <Download />В папку
                    </button>
                    <button
                      type="button"
                      className="shot-caption"
                      onClick={() => void act('move', selected)}
                      disabled={!!busy}
                    >
                      <FolderInput />
                      Переместить
                    </button>
                  </div>
                </>
              ) : (
                <span>
                  <kbd>F2</kbd> Снимок в игре <i /> {isMac ? '⌘' : 'Ctrl'} + клик для выбора <i /> Перетащите
                  файлы в галерею или из неё
                </span>
              )}
              {pages > 1 && (
                <div className="shot-pager">
                  <button
                    type="button"
                    aria-label="Предыдущая страница"
                    disabled={!current}
                    onClick={() => setPage(current - 1)}
                  >
                    <ChevronLeft />
                  </button>
                  {current + 1} / {pages}
                  <button
                    type="button"
                    aria-label="Следующая страница"
                    disabled={current === pages - 1}
                    onClick={() => setPage(current + 1)}
                  >
                    <ChevronRight />
                  </button>
                </div>
              )}
            </footer>
          )}
        </>
      )}
      {busy && (
        <div role="status" className="shot-progress">
          {progress[busy]}
        </div>
      )}
      {drop && !busy && (
        <div className="shot-drop">
          <ImagePlus size={32} />
          Добавить снимки в галерею
        </div>
      )}
    </section>
  );
}
