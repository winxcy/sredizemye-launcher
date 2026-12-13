import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Copy, FileArchive, Terminal, Check, Activity } from 'lucide-react';
import type { LogEntry } from '../../shared/types';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface Props {
  open: boolean;
  onClose: () => void;
  logs: LogEntry[];
  onExportDiagnostics: () => Promise<void>;
  onOpenPerfReport?: () => void;
  onToast?: (msg: string) => void;
}

const LOG_TABS = [
  ['all', 'Все'],
  ['launcher', 'Лаунчер'],
  ['game', 'Minecraft'],
  ['error', 'Ошибки'],
] as const;

type LogFilter = (typeof LOG_TABS)[number][0];

// Assign stable identity keys to LogEntry object references so ring-buffer shifts don't churn DOM nodes
const logEntryIds = new WeakMap<LogEntry, number>();
let nextLogEntryId = 1;
function getLogKey(entry: LogEntry): number {
  let id = logEntryIds.get(entry);
  if (id === undefined) {
    id = nextLogEntryId++;
    logEntryIds.set(entry, id);
  }
  return id;
}

const TIME_FORMATTER = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const formattedTimeCache = new WeakMap<LogEntry, string>();

function formatLocalTime(entry: LogEntry): string {
  const cached = formattedTimeCache.get(entry);
  if (cached !== undefined) return cached;
  const d = new Date(entry.ts);
  const formatted = Number.isNaN(d.getTime()) ? entry.ts.slice(11, 19) : TIME_FORMATTER.format(d);
  formattedTimeCache.set(entry, formatted);
  return formatted;
}

export const LogsDrawer: React.FC<Props> = ({
  open,
  onClose,
  logs,
  onExportDiagnostics,
  onOpenPerfReport,
  onToast,
}) => {
  const [filter, setFilter] = useState<LogFilter>('all');
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);

  const drawerRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useDialogA11y(open, onClose, drawerRef);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const filtered = useMemo(
    () =>
      logs.filter((l) => {
        if (filter === 'all') return true;
        if (filter === 'game') return l.source === 'minecraft' || l.level === 'game';
        if (filter === 'error') return l.level === 'error' || l.level === 'warn';
        return l.source !== 'minecraft' && l.level !== 'game';
      }),
    [logs, filter],
  );

  useEffect(() => {
    if (open && pinnedToBottomRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [open, filtered.length]);

  useEffect(() => {
    if (!open) return;
    pinnedToBottomRef.current = true;
    const rafId = requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: 'auto' }));
    return () => cancelAnimationFrame(rafId);
  }, [open, filter]);

  if (!open) return null;

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  const handleCopy = async () => {
    const text = filtered.map((l) => `[${l.ts}] [${l.level.toUpperCase()}] [${l.source}] ${l.text}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      if (!mountedRef.current) return;
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopied(false);
      }, 1800);
    } catch {
      onToast?.('Не удалось скопировать лог в буфер обмена');
    }
  };

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await onExportDiagnostics();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Не удалось сохранить архив диагностики');
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const idx = LOG_TABS.findIndex(([id]) => id === filter);
    const nextIdx = (idx + (e.key === 'ArrowRight' ? 1 : -1) + LOG_TABS.length) % LOG_TABS.length;
    setFilter(LOG_TABS[nextIdx][0]);
  };

  const emptyMessage =
    filter === 'error'
      ? 'Ошибок и предупреждений не найдено.'
      : filter === 'game'
        ? 'Записей Minecraft пока нет.'
        : filter === 'launcher'
          ? 'Записей лаунчера пока нет.'
          : 'Записей пока нет.';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/68 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="logs-drawer-title"
        tabIndex={-1}
        className="mc-panel overflow-hidden w-full max-w-2xl h-full flex flex-col border-y-0 border-r-0"
      >
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-[#64bd86]" />
            <span id="logs-drawer-title" className="text-sm font-bold text-white">
              Консоль и журнал
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              title="Скопировать показанные строки с полным временем"
              className="mc-btn-matte px-2.5 py-1 text-xs text-zinc-200 inline-flex items-center gap-1.5"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[#64bd86]" /> : <Copy className="w-3.5 h-3.5 text-zinc-400" />}
              {copied ? 'Скопировано' : 'Копировать показанное'}
            </button>
            {onOpenPerfReport && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPerfReport();
                }}
                title="Отправить отчёт о производительности и логах разработчику"
                className="mc-btn-play px-2.5 py-1 text-xs font-semibold text-white inline-flex items-center gap-1.5"
              >
                <Activity className="w-3.5 h-3.5" />
                Сообщить о проблеме
              </button>
            )}
            <button
              type="button"
              disabled={exporting}
              onClick={handleExport}
              title="Сохранить полный архив логов лаунчера и краш-репортов Minecraft"
              className="mc-btn-matte px-2.5 py-1 text-xs text-zinc-200 inline-flex items-center gap-1.5"
            >
              <FileArchive className="w-3.5 h-3.5 text-zinc-300" />
              {exporting ? 'Сохранение…' : 'Диагностика ZIP'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть"
              className="text-zinc-300 hover:text-white p-1"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div
          role="tablist"
          onKeyDown={handleTabKeyDown}
          className="px-4 py-2 border-b border-white/[0.07] flex gap-1.5 bg-[#122033]"
        >
          {LOG_TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={filter === id}
              onClick={() => setFilter(id)}
              className={`px-3 py-1 text-xs font-semibold transition ${
                filter === id
                  ? 'bg-[#2f7d4e]/30 text-white border-b-2 border-[#64bd86]'
                  : 'text-zinc-400 hover:text-white hover:bg-white/[0.05]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto p-4 font-mono text-xs leading-relaxed bg-[#091421] select-text"
        >
          {filtered.length === 0 ? (
            <div className="text-zinc-400 text-center py-10">{emptyMessage}</div>
          ) : (
            filtered.map((entry) => (
              <div
                key={getLogKey(entry)}
                className={`whitespace-pre-wrap break-words py-0.5 ${
                  entry.level === 'error'
                    ? 'text-red-300'
                    : entry.level === 'warn'
                      ? 'text-amber-300'
                      : entry.level === 'game'
                        ? 'text-zinc-200'
                        : 'text-[#8ad0a4]'
                }`}
              >
                <span className="text-[#96a49d]">[{formatLocalTime(entry)}]</span>{' '}
                <span className="text-[#b3c0b9]">[{entry.source}]</span>{' '}
                {entry.level === 'error' && <span className="font-bold text-red-400">[Ошибка] </span>}
                {entry.level === 'warn' && <span className="font-bold text-amber-400">[Предупр.] </span>}
                {entry.text}
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>
      </div>
    </div>
  );
};
