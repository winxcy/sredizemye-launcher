import React, { useRef } from 'react';
import { AlertTriangle, FileArchive, Wrench, Terminal, X } from 'lucide-react';
import type { CrashDiagnosis } from '../../shared/types';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface Props {
  crash: CrashDiagnosis;
  onClose: () => void;
  onExportDiagnostics: () => Promise<void>;
  onRepair: () => Promise<void>;
  onOpenLogs: () => void;
}

export const CrashModal: React.FC<Props> = ({
  crash,
  onClose,
  onExportDiagnostics,
  onRepair,
  onOpenLogs,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogA11y(true, onClose, dialogRef);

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
        aria-labelledby="crash-modal-title"
        tabIndex={-1}
        className="mc-panel w-full max-w-lg p-6 relative space-y-5"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрыть"
          className="absolute right-4 top-4 text-zinc-400 hover:text-white transition p-1"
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
          <button
            type="button"
            onClick={onExportDiagnostics}
            className="mc-btn-play w-full py-2.5 px-4 text-sm font-bold text-white flex items-center justify-center gap-2"
          >
            <FileArchive className="w-4 h-4 shrink-0" />
            Сохранить диагностику для отправки (.zip)
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={async () => {
                onClose();
                await onRepair();
              }}
              className="mc-btn-matte py-2 px-3 text-xs font-semibold text-zinc-100 flex items-center justify-center gap-1.5"
            >
              <Wrench className="w-3.5 h-3.5 text-[#64bd86]" />
              Починить сборку
            </button>
            <button
              type="button"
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
