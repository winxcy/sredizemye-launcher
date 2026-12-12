import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, FileArchive, Send, Sparkles, Terminal, Wrench, X } from 'lucide-react';
import type { CrashDiagnosis, CrashQuickFixId } from '../../shared/types';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface Props {
  crash: CrashDiagnosis;
  onClose: () => void;
  onExportDiagnostics: () => Promise<void>;
  onSendCrashReport?: () => void;
  onRepair: () => Promise<void>;
  onApplyQuickFix?: (fixId: CrashQuickFixId, targetRamMb?: number) => Promise<void>;
  onOpenLogs: () => void;
  onOpenSettings: () => void;
  onToast?: (msg: string) => void;
}

export const CrashModal: React.FC<Props> = ({
  crash,
  onClose,
  onExportDiagnostics,
  onSendCrashReport,
  onRepair,
  onApplyQuickFix,
  onOpenLogs,
  onOpenSettings,
  onToast,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const [busy, setBusy] = useState<'quickfix' | 'export' | 'repair' | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const safeClose = () => {
    if (busy) return;
    onClose();
  };

  useDialogA11y(true, safeClose, dialogRef);

  const handleQuickFix = async () => {
    if (!crash.quickFix || !onApplyQuickFix || busy) return;
    setBusy('quickfix');
    try {
      await onApplyQuickFix(crash.quickFix.id, crash.quickFix.targetRamMb);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Не удалось применить исправление');
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const handleExport = async () => {
    if (busy) return;
    setBusy('export');
    try {
      await onExportDiagnostics();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Не удалось сохранить архив диагностики');
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const handleRepair = async () => {
    if (busy) return;
    setBusy('repair');
    try {
      onClose();
      await onRepair();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Не удалось запустить починку сборки');
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const hasQuickFix = Boolean(crash.quickFix && onApplyQuickFix);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) safeClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="crash-modal-title"
        tabIndex={-1}
        className="mc-panel w-full max-w-lg max-h-[92vh] overflow-y-auto p-6 relative space-y-5"
      >
        <button
          type="button"
          disabled={busy !== null}
          onClick={safeClose}
          aria-label="Закрыть"
          className="absolute right-4 top-4 text-zinc-400 hover:text-white disabled:opacity-40 transition p-1"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-start gap-3.5 pr-6">
          <div className="w-10 h-10 bg-red-950/70 border border-red-700/60 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5 text-red-400" />
          </div>
          <div>
            <h2 id="crash-modal-title" className="text-lg font-bold text-white">
              {crash.title}
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5 font-mono">
              Код завершения: {crash.exitCode}
              {crash.crashFile ? ` · ${crash.crashFile}` : ''}
            </p>
          </div>
        </div>

        <div className="space-y-3 bg-white/[0.03] border-l-2 border-red-500/80 px-4 py-3.5">
          <div>
            <div className="text-xs font-semibold text-zinc-400">Вероятная причина</div>
            <div className="text-sm font-semibold text-zinc-100 mt-0.5">{crash.probableCause}</div>
          </div>
          <div className="h-px bg-white/[0.07]" />
          <div>
            <div className="text-xs font-semibold text-zinc-400">Что можно сделать</div>
            <div className="text-xs text-zinc-200 mt-0.5 leading-relaxed">{crash.suggestion}</div>
          </div>
        </div>

        <div className="space-y-2">
          {hasQuickFix && crash.quickFix && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleQuickFix}
              className="mc-btn-play w-full py-2.5 px-4 text-sm font-bold text-white flex items-center justify-center gap-2"
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              {busy === 'quickfix' ? 'Применение исправления…' : crash.quickFix.label}
            </button>
          )}

          {(!hasQuickFix || crash.quickFix?.id === 'raise-ram') && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
              className={`${hasQuickFix ? 'mc-btn-matte' : 'mc-btn-play'} w-full py-2.5 text-sm font-semibold`}
            >
              Открыть настройки игры
            </button>
          )}
          {onSendCrashReport && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                onClose();
                onSendCrashReport();
              }}
              className="mc-btn-matte text-zinc-100 w-full py-2.5 px-4 text-sm font-bold flex items-center justify-center gap-2"
            >
              <Send className="w-4 h-4 shrink-0 text-[#64bd86]" />
              Сообщить о сбое
            </button>
          )}

          <button
            type="button"
            disabled={busy !== null}
            onClick={handleExport}
            className="mc-btn-matte text-zinc-100 w-full py-2 px-4 text-xs font-semibold flex items-center justify-center gap-2"
          >
            <FileArchive className="w-4 h-4 shrink-0" />
            {busy === 'export' ? 'Сохранение архива…' : 'Сохранить диагностику локально (.zip)'}
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleRepair}
              className="mc-btn-matte py-2 px-3 text-xs font-semibold text-zinc-100 flex items-center justify-center gap-1.5"
            >
              <Wrench className="w-3.5 h-3.5 text-[#64bd86]" />
              Починить сборку
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                onClose();
                onOpenLogs();
              }}
              className="mc-btn-matte py-2 px-3 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
            >
              <Terminal className="w-3.5 h-3.5 text-zinc-400" />
              Открыть консоль
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
