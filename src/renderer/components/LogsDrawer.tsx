import React, { useEffect, useRef, useState } from 'react';
import { X, Copy, FileArchive, Terminal, Check } from 'lucide-react';
import type { LogEntry } from '../../shared/types';

interface Props {
  open: boolean;
  onClose: () => void;
  logs: LogEntry[];
  onExportDiagnostics: () => Promise<void>;
}

export const LogsDrawer: React.FC<Props> = ({ open, onClose, logs, onExportDiagnostics }) => {
  const [filter, setFilter] = useState<'all' | 'launcher' | 'game' | 'error'>('all');
  const [copied, setCopied] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const filtered = logs.filter((l) => {
    if (filter === 'all') return true;
    if (filter === 'game') return l.level === 'game';
    if (filter === 'error') return l.level === 'error' || l.level === 'warn';
    return l.level !== 'game';
  });

  useEffect(() => {
    if (open) {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [open, filtered.length]);

  if (!open) return null;

  const handleCopy = async () => {
    const text = filtered.map((l) => `[${l.ts.slice(11, 19)}] [${l.source}] ${l.text}`).join('\n');
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/65 backdrop-blur-xs">
      <div className="mc-panel w-full max-w-2xl h-full flex flex-col">
        <div className="px-4 py-3 border-b border-[#283528] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-emerald-400" />
            <span className="text-sm font-extrabold uppercase tracking-wider text-white">
              Консоль и журнал
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleCopy}
              className="mc-btn-stone px-2.5 py-1 text-xs text-zinc-200 inline-flex items-center gap-1"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Скопировано' : 'Копировать'}
            </button>
            <button
              onClick={onExportDiagnostics}
              className="mc-btn-stone px-2.5 py-1 text-xs text-zinc-200 inline-flex items-center gap-1"
            >
              <FileArchive className="w-3.5 h-3.5 text-sky-400" />
              Экспорт ZIP
            </button>
            <button onClick={onClose} className="text-zinc-400 hover:text-white p-1">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="px-4 py-2 border-b border-[#222d22] flex gap-1.5 bg-[#121712]">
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
              onClick={() => setFilter(id)}
              className={`px-3 py-1 text-xs font-bold border transition ${
                filter === id
                  ? 'bg-[#0e4b11] border-[#4bd442] text-white'
                  : 'bg-[#192019] border-[#293529] text-zinc-400 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-3 font-mono text-[11px] leading-relaxed bg-[#0c100c] select-text">
          {filtered.length === 0 ? (
            <div className="text-zinc-500 text-center py-10">Записей пока нет.</div>
          ) : (
            filtered.map((entry, idx) => (
              <div
                key={`${entry.ts}-${idx}`}
                className={`whitespace-pre-wrap break-words py-0.5 ${
                  entry.level === 'error'
                    ? 'text-red-400'
                    : entry.level === 'warn'
                      ? 'text-amber-300'
                      : entry.level === 'game'
                        ? 'text-zinc-300'
                        : 'text-emerald-300/90'
                }`}
              >
                <span className="text-zinc-600">[{entry.ts.slice(11, 19)}]</span>{' '}
                <span className="text-zinc-500">[{entry.source}]</span> {entry.text}
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>
      </div>
    </div>
  );
};
