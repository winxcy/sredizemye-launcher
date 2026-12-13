import { SessionTiming } from './SessionTiming';
import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FileArchive,
  Flame,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { DiagPreviewInfo, DiagReportCategory, DiagReportTrigger } from '../../shared/types';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface Props {
  open: boolean;
  onClose: () => void;
  initialCategory?: DiagReportCategory;
  initialTrigger?: DiagReportTrigger;
  autoSendEnabled: boolean;
  onToggleAutoSend: (enabled: boolean) => Promise<void>;
  onExportDiagnostics: () => Promise<void>;
  onToast: (msg: string) => void;
}

const CATEGORIES: Array<{ id: DiagReportCategory; label: string; hint: string }> = [
  { id: 'low-fps', label: 'Низкий FPS', hint: 'Мало кадров в целом' },
  { id: 'stutters', label: 'Фризы / статтеры', hint: 'Резкие просадки и рывки' },
  { id: 'contraptions', label: 'Корабли / Create', hint: 'Лаги у механизмов и дирижаблей' },
  { id: 'crash', label: 'Вылет / краш', hint: 'Игра закрылась с ошибкой' },
  { id: 'slow-load', label: 'Долгая загрузка', hint: 'Зависает запуск или вход' },
  { id: 'other', label: 'Другое', hint: 'Другая проблема' },
];

export const PerfReportModal: React.FC<Props> = ({
  open,
  onClose,
  initialCategory = 'low-fps',
  initialTrigger = 'manual',
  autoSendEnabled,
  onToggleAutoSend,
  onExportDiagnostics,
  onToast,
}) => {
  const [category, setCategory] = useState<DiagReportCategory>(initialCategory);
  const [note, setNote] = useState('');
  const [sparkUrl, setSparkUrl] = useState('');
  const [preview, setPreview] = useState<DiagPreviewInfo | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [sending, setSending] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [sentResult, setSentResult] = useState<{ reportId: string; sizeBytes?: number } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setCategory(initialCategory);
    setNote('');
    setSentResult(null);
    setErrorMsg(null);
    setLoadingPreview(true);
    window.sredizemye
      .getDiagnosticsPreview()
      .then((info) => {
        if (!mountedRef.current) return;
        setPreview(info);
        if (info.sparkUrl) {
          setSparkUrl(info.sparkUrl);
        } else {
          setSparkUrl('');
        }
        if (info.hasCrash && initialCategory === 'low-fps') {
          setCategory('crash');
        }
      })
      .catch(() => {
        if (mountedRef.current) setPreview(null);
      })
      .finally(() => {
        if (mountedRef.current) setLoadingPreview(false);
      });
  }, [open, initialCategory]);

  const safeClose = () => {
    if (sending || exporting) return;
    onClose();
  };

  useDialogA11y(open, safeClose, dialogRef);

  if (!open) return null;

  const rawSpark = sparkUrl.trim();
  const extractedSpark = rawSpark.match(/https:\/\/spark\.lucko\.me\/[A-Za-z0-9_-]{4,64}/)?.[0] ?? '';
  const trimmedSpark = extractedSpark || rawSpark;
  const sparkInvalid =
    rawSpark.length > 0 && !extractedSpark;

  const handleSend = async () => {
    if (sending || !preview?.canUpload || sparkInvalid) return;
    setSending(true);
    setErrorMsg(null);
    try {
      const res = await window.sredizemye.submitDiagnosticsReport({
        category,
        note: note.trim(),
        sparkUrl: trimmedSpark || undefined,
        trigger: initialTrigger,
      });
      if (!mountedRef.current) return;
      if (res.ok && res.reportId) {
        setSentResult({ reportId: res.reportId, sizeBytes: res.sizeBytes });
        onToast(`Отчёт ${res.reportId} отправлен разработчику — спасибо за помощь!`);
      } else {
        setErrorMsg(res.error || 'Не удалось отправить отчёт');
      }
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Ошибка отправки отчёта');
      }
    } finally {
      if (mountedRef.current) setSending(false);
    }
  };

  const handleExportZip = async () => {
    if (exporting || sending) return;
    setExporting(true);
    try {
      await onExportDiagnostics();
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  };

  const handleAutoToggle = async (checked: boolean) => {
    try {
      await onToggleAutoSend(checked);
      onToast(
        checked
          ? 'Автоотправка отчётов включена'
          : 'Автоотправка отчётов отключена',
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось сохранить настройку');
    }
  };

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
        aria-labelledby="perf-report-title"
        tabIndex={-1}
        className="mc-panel w-full max-w-xl max-h-[90vh] flex flex-col relative"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 bg-[#2f7d4e]/25 border border-[#64bd86]/45 flex items-center justify-center">
              <Activity className="w-4 h-4 text-[#64bd86]" />
            </div>
            <div>
              <h2 id="perf-report-title" className="text-base font-bold text-white">
                Сообщить о проблеме
              </h2>
              <p className="text-[11px] text-zinc-400">
                Помоги нам оптимизировать Средиземье под слабые ПК
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={sending || exporting}
            onClick={safeClose}
            aria-label="Закрыть"
            className="text-zinc-400 hover:text-white disabled:opacity-40 p-1 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {sentResult ? (
            <div className="bg-[#132118] border border-[#64bd86]/50 p-5 text-center space-y-3">
              <CheckCircle2 className="w-10 h-10 text-[#64bd86] mx-auto" />
              <div className="text-base font-bold text-white">Отчёт успешно отправлен!</div>
              <div className="text-xs text-zinc-300 font-mono">
                ID: {sentResult.reportId}
                {sentResult.sizeBytes ? ` · ${Math.round(sentResult.sizeBytes / 1024)} КБ` : ''}
              </div>
              <p className="text-xs text-zinc-400 max-w-md mx-auto leading-relaxed">
                Разработчик уже видит этот отчёт в админ-панели лаунчера вместе с метриками FPS, конфигами и логами.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="mc-btn-play px-6 py-2 text-xs font-bold text-white mt-2"
              >
                Готово
              </button>
            </div>
          ) : (
            <>
              {errorMsg && (
                <div
                  role="alert"
                  className="flex items-start gap-2 bg-red-950/60 border-l-2 border-red-500 px-3 py-2 text-xs text-red-100"
                >
                  <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {preview && !preview.canUpload && preview.cannotUploadReason && (
                <div className="flex items-start gap-2 bg-amber-950/55 border-l-2 border-amber-400 px-3 py-2 text-xs text-amber-100">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>{preview.cannotUploadReason}</span>
                </div>
              )}

              {/* Collected preview card */}
              <div className="bg-white/[0.03] border border-white/[0.08] p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-zinc-200">
                  <span className="inline-flex items-center gap-1.5">
                    <Cpu className="w-3.5 h-3.5 text-[#dfaa4c]" />
                    Что автоматически прикрепится
                  </span>
                  {loadingPreview && <span className="text-[11px] text-zinc-400">Сбор данных…</span>}
                </div>

                {preview ? (
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] text-zinc-300">
                    <div className="truncate">
                      <span className="text-zinc-500">CPU:</span> {preview.hardware.cpuModel} ({preview.hardware.cpuCores} пот.)
                    </div>
                    <div className="truncate">
                      <span className="text-zinc-500">GPU:</span> {preview.gpuRenderer || 'не определена'}
                    </div>
                    <div>
                      <span className="text-zinc-500">RAM:</span>{' '}
                      {Math.round(preview.hardware.ramAllocatedMb / 1024)} ГБ игре /{' '}
                      {Math.round(preview.hardware.ramTotalMb / 1024)} ГБ на ПК
                    </div>
                    <div>
                      <span className="text-zinc-500">FPS:</span>{' '}
                      {preview.hasTelemetry && preview.avgFps !== null ? (
                        <span className="font-mono text-[#64bd86] font-semibold">
                          {preview.avgFps} avg · {preview.onePercentLowFps ?? '—'} (1% low)
                        </span>
                      ) : (
                        <span className="text-zinc-400">нет замера (зайдите в мир)</span>
                      )}
                    </div>
                    <div>
                      <span className="text-zinc-500">Шейдеры:</span>{' '}
                      {preview.shaderPack || 'выкл'}
                    </div>
                    <div>
                      <span className="text-zinc-500">Логи:</span>{' '}
                      <span className={preview.errorCount > 0 ? 'text-red-300' : 'text-zinc-300'}>
                        {preview.errorCount} ошибок
                      </span>
                      , {preview.warnCount} предупр.
                      {preview.hasCrash ? ' · + краш' : ''}
                    </div>
                    {preview.hasSystemLoad && (
                      <div className="col-span-2 pt-0.5 text-zinc-300">
                        <span className="text-zinc-500">Нагрузка ПК (сессия):</span>{' '}
                        <span className="font-mono text-zinc-200">
                          {[
                            typeof preview.sysCpuAvgPct === 'number' ? `CPU ${preview.sysCpuAvgPct}%` : null,
                            typeof preview.gpuAvgPct === 'number' ? `GPU ${preview.gpuAvgPct}%` : null,
                            typeof preview.sysRamPeakPct === 'number' ? `ОЗУ пик ${preview.sysRamPeakPct}%` : null,
                            typeof preview.mcRssPeakMb === 'number'
                              ? `MC ${(preview.mcRssPeakMb / 1024).toFixed(1)} ГБ`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ') || 'записана'}
                        </span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-[11px] text-zinc-400">
                    Железо, настройки графики, логи Minecraft и телеметрия FPS будут собраны автоматически.
                  </div>
                )}

                {preview && <SessionTiming points={preview.timeline} />}

                <div className="pt-1.5 border-t border-white/[0.06] flex items-center gap-1.5 text-[11px] text-zinc-400">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#64bd86] shrink-0" />
                  Токены Ely.by, пароли и имя пользователя ОС вырезаются; из фона пишутся только имена программ и объём RAM.
                </div>
              </div>

              {/* Problem category */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-zinc-200">Что происходит?</div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {CATEGORIES.map((c) => {
                    const active = category === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setCategory(c.id)}
                        className={`p-2 text-left border transition ${
                          active
                            ? 'bg-[#2f7d4e]/25 border-[#64bd86]/70 text-white'
                            : 'bg-white/[0.03] border-white/[0.08] text-zinc-300 hover:bg-white/[0.06]'
                        }`}
                      >
                        <div className="text-xs font-semibold">{c.label}</div>
                        <div className="text-[10px] text-zinc-400 mt-0.5 leading-snug">{c.hint}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Optional note */}
              <div className="space-y-1.5">
                <label htmlFor="perf-note" className="block text-xs font-semibold text-zinc-200">
                  Коротко опишите ситуацию (необязательно)
                </label>
                <textarea
                  id="perf-note"
                  rows={2}
                  maxLength={500}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Например: падает FPS до 15 в дожде или рядом с большим дирижаблем…"
                  className="w-full bg-[#0c0f0e] border border-white/[0.14] focus:border-[#64bd86] px-3 py-2 text-xs text-white placeholder:text-zinc-500 resize-none"
                />
              </div>

              {/* Optional Spark profiler link */}
              <div className="space-y-1.5">
                <label
                  htmlFor="perf-spark-url"
                  className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200"
                >
                  <Flame className="w-3.5 h-3.5 text-amber-400" />
                  Ссылка Spark-профайла (подставится сама после <code className="text-[#8ad7a7]">/perfreport spark</code>)
                </label>
                <input
                  id="perf-spark-url"
                  type="text"
                  value={sparkUrl}
                  onChange={(e) => setSparkUrl(e.target.value)}
                  placeholder="https://spark.lucko.me/..."
                  className="w-full bg-[#0c0f0e] border border-white/[0.14] focus:border-[#64bd86] px-3 py-1.5 text-xs font-mono text-white placeholder:text-zinc-500"
                />
                {sparkInvalid && (
                  <div className="text-[11px] text-red-300">
                    Ссылка должна начинаться с https://spark.lucko.me/
                  </div>
                )}
              </div>

              {/* Opt-in BT auto telemetry toggle */}
              <label
                htmlFor="perf-autosend-toggle"
                className="flex items-start gap-2.5 text-xs text-zinc-300 cursor-pointer bg-white/[0.02] border border-white/[0.06] p-2.5"
              >
                <input
                  id="perf-autosend-toggle"
                  type="checkbox"
                  checked={autoSendEnabled}
                  onChange={(e) => handleAutoToggle(e.target.checked)}
                  className="accent-[#38945d] w-4 h-4 shrink-0 mt-0.5"
                />
                <span>
                  Отправлять разработчику данные о производительности и сбоях после игры
                </span>
              </label>
            </>
          )}
        </div>

        {/* Footer */}
        {!sentResult && (
          <div className="px-6 py-3.5 border-t border-white/[0.08] bg-[#101d2c] flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              disabled={sending || exporting}
              onClick={handleExportZip}
              className="mc-btn-matte px-3.5 py-2 text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5"
            >
              <FileArchive className="w-3.5 h-3.5 text-zinc-400" />
              {exporting ? 'Сохранение…' : 'Сохранить ZIP'}
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={sending || exporting}
                onClick={safeClose}
                className="mc-btn-matte px-4 py-2 text-xs font-semibold text-zinc-200"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={sending || exporting || !preview?.canUpload || sparkInvalid}
                onClick={handleSend}
                className="mc-btn-play px-5 py-2 text-xs font-bold text-white inline-flex items-center gap-1.5 disabled:opacity-45"
              >
                <Send className="w-3.5 h-3.5" />
                {sending ? 'Отправка…' : 'Отправить разработчику'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
