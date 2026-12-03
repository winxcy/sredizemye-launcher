import React, { useEffect, useRef, useState } from 'react';
import { X, Copy, FileArchive, Terminal, Check } from 'lucide-react';
import type { LogEntry } from '../../shared/types';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface Props {
  open: boolean;
  onClose: () => void;
  logs: LogEntry[];
  onExportDiagnostics: () => Promise<void>;
}

function formatLocalTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 19);
  return d.toLocaleTimeString('ru-RU', { hour12: false });
}

export const LogsDrawer: React.FC<Props> = ({ open, onClose, logs, onExportDiagnostics }) => {
  const [filter, setFilter] = useState<'all' | 'launcher' | 'game' | 'error'>('all');
  const [copied, setCopied] = useState(false);

  const drawerRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);

  useDialogA11y(open, onClose, drawerRef);

  const filtered = logs.filter((l) => {
    if (filter === 'all') return true;
    if (filter === 'game') return l.source === 'minecraft' || l.level === 'game';
    if (filter === 'error') return l.level === 'error' || l.level === 'warn';
    return l.source !== 'minecraft' && l.level !== 'game';
  });

  useEffect(() => {
    if (open && pinnedToBottomRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [open, filtered.length]);

  useEffect(() => {
    if (open) {
      pinnedToBottomRef.current = true;
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: 'auto' }));
    }
  }, [open, filter]);

  if (!open) return null;

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  const handleCopy = async () => {
    const text = filtered.map((l) => `[${l.ts}] [${l.level.toUpperCase()}] [${l.source}] ${l.text}`).join('\n');
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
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
        className="mc-panel w-full max-w-2xl h-full flex flex-col border-y-0 border-r-0"
      >
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-[#dfaa4c]" />
            <span id="logs-drawer-title" className="text-sm font-extrabold uppercase tracking-wider text-[#f3d691]">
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
              {copied ? <Check className="w-3.5 h-3.5 text-[#6ec08d]" /> : <Copy className="w-3.5 h-3.5 text-zinc-400" />}
              {copied ? 'Скопировано' : 'Копировать показанное'}
            </button>
            <button
              type="button"
              onClick={onExportDiagnostics}
              title="Сохранить полный архив логов лаунчера и краш-репортов Minecraft"
              className="mc-btn-matte px-2.5 py-1 text-xs text-zinc-200 inline-flex items-center gap-1.5"
            >
              <FileArchive className="w-3.5 h-3.5 text-[#dfaa4c]" />
              Диагностика ZIP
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

        <div role="tablist" className="px-4 py-2 border-b border-white/[0.07] flex gap-1.5 bg-[#0f1312]">
          {(
            [
              ['all', 'Все'],
              ['launcher', 'Лаунчер'],
              ['game', 'Minecraft'],
              ['error', 'Ошибки'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={filter === id}
              onClick={() => setFilter(id)}
              className={`px-3 py-1 text-xs font-bold transition ${
                filter === id
                  ? 'bg-[#2f7d4e]/35 text-white border-b-2 border-[#dfaa4c]'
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
          className="flex-1 overflow-y-auto p-4 font-mono text-xs leading-relaxed bg-[#0a0d0c] select-text"
        >
          {filtered.length === 0 ? (
            <div className="text-zinc-400 text-center py-10">{emptyMessage}</div>
          ) : (
            filtered.map((entry, idx) => (
              <div
                key={`${entry.ts}-${idx}`}
                className={`whitespace-pre-wrap break-words py-0.5 ${
                  entry.level === 'error'
                    ? 'text-red-300'
                    : entry.level === 'warn'
                      ? 'text-[#f0c774]'
                      : entry.level === 'game'
                        ? 'text-zinc-200'
                        : 'text-[#8ad0a4]'
                }`}
              >
                <span className="text-[#96a49d]">[{formatLocalTime(entry.ts)}]</span>{' '}
                <span className="text-[#b3c0b9]">[{entry.source}]</span>{' '}
                {entry.level === 'error' && <span className="font-bold text-red-400">[ОШИБКА] </span>}
                {entry.level === 'warn' && <span className="font-bold text-[#dfaa4c]">[ПРЕДУПР.] </span>}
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
