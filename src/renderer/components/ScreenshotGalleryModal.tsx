import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FolderOpen,
  RefreshCw,
  X,
} from 'lucide-react';
import type { ScreenshotItem } from '../../shared/types';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface Props {
  open: boolean;
  profileId?: string;
  onClose: () => void;
  onOpenFolder: () => Promise<void> | void;
  onToast: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 КБ';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

function formatDate(ms: number): string {
  if (!ms || ms <= 0) return '';
  try {
    return new Date(ms).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export const ScreenshotGalleryModal: React.FC<Props> = ({
  open,
  profileId,
  onClose,
  onOpenFolder,
  onToast,
}) => {
  const [items, setItems] = useState<ScreenshotItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [copiedName, setCopiedName] = useState<string | null>(null);
  const [busyName, setBusyName] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadGenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadGenRef.current++;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const loadScreenshots = useCallback(async () => {
    const gen = ++loadGenRef.current;
    setLoading(true);
    setError(null);
    try {
      const list = await window.sredizemye.listScreenshots(profileId);
      if (!mountedRef.current || gen !== loadGenRef.current) return;
      setItems(Array.isArray(list) ? list : []);
      setSelectedIndex((prev) =>
        prev !== null && prev < (Array.isArray(list) ? list.length : 0) ? prev : null,
      );
    } catch (err) {
      if (!mountedRef.current || gen !== loadGenRef.current) return;
      setError(err instanceof Error ? err.message : 'Не удалось загрузить список скриншотов');
    } finally {
      if (mountedRef.current && gen === loadGenRef.current) {
        setLoading(false);
      }
    }
  }, [profileId]);

  useEffect(() => {
    if (!open) {
      setSelectedIndex(null);
      return;
    }
    loadScreenshots();
  }, [open, loadScreenshots]);

  // Escape exits lightbox first, then closes the gallery modal
  const handleEscapeOrClose = () => {
    if (selectedIndex !== null) {
      setSelectedIndex(null);
      return;
    }
    onClose();
  };

  useDialogA11y(open, handleEscapeOrClose, dialogRef);

  // Keyboard navigation inside lightbox preview
  useEffect(() => {
    if (!open || selectedIndex === null || items.length <= 1) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setSelectedIndex((cur) => (cur === null ? null : (cur - 1 + items.length) % items.length));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setSelectedIndex((cur) => (cur === null ? null : (cur + 1) % items.length));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, selectedIndex, items.length]);

  if (!open) return null;

  const selectedItem = selectedIndex !== null ? items[selectedIndex] ?? null : null;

  const handleCopy = async (filename: string) => {
    if (busyName) return;
    setBusyName(`copy:${filename}`);
    try {
      const res = await window.sredizemye.copyScreenshotToClipboard(filename, profileId);
      if (!mountedRef.current) return;
      if (res.ok) {
        setCopiedName(filename);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          if (mountedRef.current) setCopiedName(null);
        }, 1800);
        onToast('Скриншот скопирован в буфер обмена');
      } else {
        onToast(res.error || 'Не удалось скопировать скриншот');
      }
    } catch (err) {
      if (mountedRef.current) {
        onToast(err instanceof Error ? err.message : 'Не удалось скопировать скриншот');
      }
    } finally {
      if (mountedRef.current) setBusyName(null);
    }
  };

  const handleOpenFile = async (filename: string) => {
    if (busyName) return;
    setBusyName(`open:${filename}`);
    try {
      const res = await window.sredizemye.openScreenshot(filename, profileId);
      if (!mountedRef.current) return;
      if (!res.ok) {
        onToast(res.error || 'Не удалось открыть скриншот');
      }
    } catch (err) {
      if (mountedRef.current) {
        onToast(err instanceof Error ? err.message : 'Не удалось открыть скриншот');
      }
    } finally {
      if (mountedRef.current) setBusyName(null);
    }
  };

  const handleOpenFolderClick = async () => {
    try {
      await onOpenFolder();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось открыть папку скриншотов');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="screenshots-modal-title"
        tabIndex={-1}
        className="mc-panel w-full max-w-4xl h-[84vh] flex flex-col relative"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            {selectedItem && (
              <button
                type="button"
                onClick={() => setSelectedIndex(null)}
                className="mc-btn-matte px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:text-white inline-flex items-center gap-1.5 shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                К галерее
              </button>
            )}
            <Camera className="w-4 h-4 text-[#64bd86] shrink-0" />
            <h2 id="screenshots-modal-title" className="text-sm font-bold text-white truncate">
              {selectedItem ? selectedItem.filename : 'Галерея скриншотов'}
            </h2>
            {!selectedItem && items.length > 0 && (
              <span className="text-[11px] font-mono text-zinc-400 shrink-0">({items.length})</span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleOpenFolderClick}
              className="mc-btn-matte px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:text-white inline-flex items-center gap-1.5"
            >
              <FolderOpen className="w-3.5 h-3.5 text-zinc-300" />
              Папка скриншотов
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={loadScreenshots}
              title="Обновить список скриншотов"
              aria-label="Обновить список скриншотов"
              className="mc-btn-matte p-1.5 text-zinc-300 hover:text-white"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть"
              className="text-zinc-400 hover:text-white p-1 transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        {selectedItem ? (
          <div className="flex-1 min-h-0 flex flex-col bg-[#0a0d0c]">
            <div className="flex-1 min-h-0 relative flex items-center justify-center p-4 overflow-hidden">
              {items.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIndex((cur) =>
                      cur === null ? null : (cur - 1 + items.length) % items.length,
                    )
                  }
                  aria-label="Предыдущий скриншот"
                  className="mc-btn-matte absolute left-4 z-10 p-2 text-zinc-200 hover:text-white"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
              )}

              <img
                src={selectedItem.thumbnailDataUrl}
                alt={selectedItem.filename}
                className="max-w-full max-h-full object-contain border border-white/[0.1] shadow-2xl"
              />

              {items.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIndex((cur) => (cur === null ? null : (cur + 1) % items.length))
                  }
                  aria-label="Следующий скриншот"
                  className="mc-btn-matte absolute right-4 z-10 p-2 text-zinc-200 hover:text-white"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              )}
            </div>

            <div className="px-5 py-3 bg-[#111514] border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="text-xs text-zinc-400 font-mono truncate">
                {formatDate(selectedItem.mtimeMs)}
                {selectedItem.sizeBytes > 0 ? ` · ${formatBytes(selectedItem.sizeBytes)}` : ''}
                {items.length > 1 && selectedIndex !== null
                  ? ` · ${selectedIndex + 1} / ${items.length}`
                  : ''}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyName !== null}
                  onClick={() => handleCopy(selectedItem.filename)}
                  className="mc-btn-play px-3.5 py-1.5 text-xs font-bold text-white inline-flex items-center gap-1.5"
                >
                  {copiedName === selectedItem.filename ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedName === selectedItem.filename ? 'Скопировано' : 'Копировать'}
                </button>
                <button
                  type="button"
                  disabled={busyName !== null}
                  onClick={() => handleOpenFile(selectedItem.filename)}
                  className="mc-btn-matte px-3.5 py-1.5 text-xs font-semibold text-zinc-200 hover:text-white inline-flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Открыть
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-5 bg-[#0a0d0c]">
            {error && (
              <div className="mb-4 bg-red-950/50 border-l-2 border-red-400 px-4 py-3 text-xs text-red-100 flex items-center justify-between gap-3">
                <span>{error}</span>
                <button
                  type="button"
                  onClick={loadScreenshots}
                  className="text-xs font-semibold text-[#64bd86] underline shrink-0"
                >
                  Повторить
                </button>
              </div>
            )}

            {loading && items.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-zinc-400">
                Загрузка скриншотов…
              </div>
            ) : items.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center gap-2.5 p-8">
                <Camera className="w-8 h-8 text-zinc-500" />
                <div className="text-sm font-semibold text-zinc-200">Скриншотов пока нет</div>
                <p className="text-xs text-zinc-400 max-w-sm">
                  Делайте снимки в игре клавишей <code className="text-[#8ad7a7]">F2</code> — они
                  сразу появятся здесь для быстрого копирования и просмотра.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {items.map((item, idx) => (
                  <div
                    key={item.filename}
                    className="group bg-[#111514] border border-white/[0.08] hover:border-[#64bd86]/55 transition flex flex-col overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedIndex(idx)}
                      className="relative aspect-video bg-black/50 overflow-hidden text-left focus-visible:outline-none"
                      aria-label={`Открыть предпросмотр ${item.filename}`}
                    >
                      <img
                        src={item.thumbnailDataUrl}
                        alt={item.filename}
                        loading="lazy"
                        className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-150"
                      />
                    </button>
                    <div className="px-2.5 py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11px] font-mono text-zinc-200 truncate" title={item.filename}>
                          {item.filename}
                        </div>
                        <div className="text-[10px] text-zinc-500">
                          {formatDate(item.mtimeMs)} · {formatBytes(item.sizeBytes)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={busyName !== null}
                          onClick={() => handleCopy(item.filename)}
                          title="Копировать в буфер обмена"
                          aria-label={`Копировать ${item.filename}`}
                          className="mc-btn-matte p-1.5 text-zinc-300 hover:text-white"
                        >
                          {copiedName === item.filename ? (
                            <Check className="w-3.5 h-3.5 text-[#64bd86]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={busyName !== null}
                          onClick={() => handleOpenFile(item.filename)}
                          title="Открыть в системном просмотрщике"
                          aria-label={`Открыть ${item.filename}`}
                          className="mc-btn-matte p-1.5 text-zinc-300 hover:text-white"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
