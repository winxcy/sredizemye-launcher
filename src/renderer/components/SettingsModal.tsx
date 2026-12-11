import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Copy,
  Cpu,
  FileArchive,
  FolderOpen,
  Globe,
  Server,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type {
  GraphicsPreset,
  GraphicsPresetResult,
  GraphicsPresetSetting,
  LauncherSettings,
  MirrorMode,
  WeakPcAdvice,
} from '../../shared/types';
import { useDialogA11y } from '../hooks/useDialogA11y';

export interface SettingsTechnicalInfo {
  profileName: string;
  minecraft: string;
  loaderLabel: string;
  javaMajor: number;
  modCount: number | null;
  installedVersion: string | null;
  serverHost: string;
  serverPort: number;
  appVersion: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  settings: LauncherSettings;
  totalRamMb: number;
  recommendedRamMb: number;
  isGameRunning?: boolean;
  weakPcAdvice?: WeakPcAdvice | null;
  technicalInfo: SettingsTechnicalInfo;
  onSave: (patch: Partial<LauncherSettings>) => Promise<void>;
  onApplyGraphicsPreset: (preset: GraphicsPreset) => Promise<GraphicsPresetResult>;
  onRepair: () => Promise<void>;
  onExportDiagnostics: () => Promise<void>;
  canOpenInstanceFolder: boolean;
  onOpenFolder: () => void;
  onOpenScreenshotsGallery: () => void;
  onToast: (msg: string) => void;
}

const MIRROR_OPTIONS: Array<{ id: MirrorMode; label: string; hint: string }> = [
  { id: 'auto', label: 'Авто', hint: 'Умный выбор + резерв BMCLAPI' },
  { id: 'china', label: 'Китай (BMCLAPI)', hint: 'Ускорение из Китая / Шэньчжэня' },
  { id: 'official', label: 'Официальные', hint: 'Mojang / NeoForge / Modrinth напрямую' },
];

const PRESET_OPTIONS: Array<{ id: GraphicsPreset; label: string; hint: string }> = [
  { id: 'low', label: 'Слабый ПК', hint: 'FPS по герцовке экрана · адаптивно под RAM/CPU · без VSync/шейдеров' },
  { id: 'balanced', label: 'Баланс', hint: 'Оптимум · RD 10 · FPS по экрану · SSRD 48 · оптимиз. моды' },
  { id: 'shaders', label: 'Шейдеры', hint: 'Больше RAM · RD 12 · FPS по экрану · шейдеры Iris' },
];

const DANGEROUS_JVM_FLAG_RE =
  /(?:^|\s)(?:-javaagent\b|-agentlib\b|-agentpath\b|-XX:OnOutOfMemoryError\b|-XX:OnError\b|-XX:StartFlightRecording\b)/i;
const HEAP_JVM_FLAG_RE = /(?:^|\s)-Xm[sx]\S*/i;

function formatModCountRu(count: number): string {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${count} модов`;
  if (mod10 === 1) return `${count} мод`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} мода`;
  return `${count} модов`;
}

function hasUnbalancedQuotes(input: string): boolean {
  let activeQuote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (activeQuote) {
      if (ch === activeQuote) activeQuote = null;
    } else if (ch === '"' || ch === "'") {
      activeQuote = ch;
    }
  }
  return activeQuote !== null;
}

function validateFeedUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export const SettingsModal: React.FC<Props> = ({
  open,
  onClose,
  settings,
  totalRamMb,
  recommendedRamMb,
  isGameRunning = false,
  weakPcAdvice = null,
  technicalInfo,
  onSave,
  onApplyGraphicsPreset,
  onRepair,
  onExportDiagnostics,
  canOpenInstanceFolder,
  onOpenFolder,
  onOpenScreenshotsGallery,
  onToast,
}) => {
  // Keep safe headroom for the OS (1 GB reserve on <= 4 GB hosts matching backend, 2 GB on >= 6 GB hosts)
  const reserveMb = totalRamMb >= 6144 ? 2048 : 1024;
  const maxRamMb = Math.max(2048, Math.floor((totalRamMb - reserveMb) / 1024) * 1024);
  const initialSnappedRam = Math.min(
    maxRamMb,
    Math.max(2048, Math.round(settings.ramMb / 1024) * 1024),
  );

  const [ramMb, setRamMb] = useState(initialSnappedRam);
  const [mirrorMode, setMirrorMode] = useState<MirrorMode>(settings.mirrorMode);
  const [closeOnLaunch, setCloseOnLaunch] = useState(settings.closeOnLaunch);
  const [hideToTrayOnLaunch, setHideToTrayOnLaunch] = useState(
    Boolean(settings.hideToTrayOnLaunch),
  );
  const [quickPlayOnLaunch, setQuickPlayOnLaunch] = useState(
    Boolean(settings.quickPlayOnLaunch),
  );
  const [timeOfDayBackground, setTimeOfDayBackground] = useState(
    settings.timeOfDayBackground !== false,
  );
  const [btTelemetryAutoSend, setBtTelemetryAutoSend] = useState(
    Boolean(settings.btTelemetryAutoSend),
  );
  const [keepVoiceBridgeOnLaunch, setKeepVoiceBridgeOnLaunch] = useState(
    Boolean(settings.keepVoiceBridgeOnLaunch),
  );
  const [graphicsPreset, setGraphicsPreset] = useState<GraphicsPresetSetting>(
    settings.graphicsPreset ?? 'balanced',
  );
  const [customJvmArgs, setCustomJvmArgs] = useState(settings.customJvmArgs);
  const [feedText, setFeedText] = useState(settings.feedBaseUrls.join('\n'));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [applyingPreset, setApplyingPreset] = useState<GraphicsPreset | null>(null);
  const [copiedIp, setCopiedIp] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const safeClose = () => {
    if (saving || applyingPreset) return;
    onClose();
  };

  useDialogA11y(open, safeClose, dialogRef);

  if (!open) return null;

  const clampedRamMb = Math.min(ramMb, maxRamMb);
  const ramGb = Math.round(clampedRamMb / 1024);
  const isTightRamPc = totalRamMb > 0 && totalRamMb <= 9500;
  const effectiveRecommendedMb = isTightRamPc ? Math.min(recommendedRamMb, 3072) : recommendedRamMb;
  const recommendedGb = Math.round(effectiveRecommendedMb / 1024);
  const maxRamGb = Math.round(maxRamMb / 1024);
  const ramTooHigh = isTightRamPc
    ? clampedRamMb >= 4096
    : clampedRamMb > Math.max(8192, recommendedRamMb);

  const optimalRamText = isTightRamPc
    ? `Оптимально для 8 ГБ ПК: ${recommendedGb} ГБ`
    : recommendedRamMb <= maxRamMb
      ? recommendedGb < 8
        ? `Оптимально: ${recommendedGb}–8 ГБ`
        : `Оптимально: ${recommendedGb} ГБ`
      : `Рекомендуется ${recommendedGb} ГБ (макс. на ПК: ${maxRamGb} ГБ)`;

  const trimmedJvmArgs = customJvmArgs.trim();
  const jvmDangerousError = DANGEROUS_JVM_FLAG_RE.test(trimmedJvmArgs)
    ? 'Флаги -javaagent / -agentlib / -XX:OnOutOfMemoryError / -XX:OnError запрещены из соображений безопасности.'
    : hasUnbalancedQuotes(trimmedJvmArgs)
      ? 'Незакрытая кавычка в дополнительных аргументах JVM.'
      : null;
  const jvmHeapWarning =
    !jvmDangerousError && HEAP_JVM_FLAG_RE.test(trimmedJvmArgs)
      ? 'Флаги -Xmx / -Xms лучше не дублировать — память уже задаётся ползунком выше.'
      : null;

  const parsedFeedUrls = feedText
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const invalidFeedUrls = parsedFeedUrls.filter((u) => !validateFeedUrl(u));
  const feedUrlError =
    parsedFeedUrls.length === 0
      ? 'Укажите хотя бы один HTTPS-адрес сервера обновлений.'
      : invalidFeedUrls.length > 0
        ? `Некорректный адрес обновления: ${invalidFeedUrls[0]} (нужен https://…)`
        : null;

  const isDirty =
    clampedRamMb !== initialSnappedRam ||
    mirrorMode !== settings.mirrorMode ||
    closeOnLaunch !== settings.closeOnLaunch ||
    hideToTrayOnLaunch !== Boolean(settings.hideToTrayOnLaunch) ||
    quickPlayOnLaunch !== Boolean(settings.quickPlayOnLaunch) ||
    timeOfDayBackground !== (settings.timeOfDayBackground !== false) ||
    btTelemetryAutoSend !== Boolean(settings.btTelemetryAutoSend) ||
    keepVoiceBridgeOnLaunch !== Boolean(settings.keepVoiceBridgeOnLaunch) ||
    graphicsPreset !== (settings.graphicsPreset ?? 'balanced') ||
    trimmedJvmArgs !== settings.customJvmArgs ||
    feedText.trim() !== settings.feedBaseUrls.join('\n').trim();

  const validateBeforeSave = (): boolean => {
    if (jvmDangerousError) {
      setShowAdvanced(true);
      setValidationError(jvmDangerousError);
      return false;
    }
    if (feedUrlError) {
      setShowAdvanced(true);
      setValidationError(feedUrlError);
      return false;
    }
    setValidationError(null);
    return true;
  };

  const buildPatch = (): Partial<LauncherSettings> => ({
    ramMb: clampedRamMb,
    mirrorMode,
    closeOnLaunch,
    hideToTrayOnLaunch,
    quickPlayOnLaunch,
    timeOfDayBackground,
    btTelemetryAutoSend,
    keepVoiceBridgeOnLaunch,
    graphicsPreset,
    verifyBeforeLaunch: true,
    customJvmArgs: trimmedJvmArgs,
    feedBaseUrls: parsedFeedUrls,
  });

  const handleSave = async () => {
    if (saving || applyingPreset) return;
    if (!validateBeforeSave()) return;
    setSaving(true);
    try {
      await onSave(buildPatch());
      if (mountedRef.current) onClose();
    } catch (err) {
      if (mountedRef.current) {
        const msg = err instanceof Error ? err.message : 'Не удалось сохранить настройки';
        setValidationError(msg);
        onToast(msg);
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handlePresetClick = async (preset: GraphicsPreset) => {
    if (isGameRunning || applyingPreset || saving) return;
    setApplyingPreset(preset);
    setValidationError(null);
    try {
      const res = await onApplyGraphicsPreset(preset);
      if (!mountedRef.current) return;
      if (res.ok) {
        const snapped = Math.min(maxRamMb, Math.max(2048, Math.round(res.ramMb / 1024) * 1024));
        setRamMb(snapped);
        setGraphicsPreset(preset);
        const label = PRESET_OPTIONS.find((o) => o.id === preset)?.label ?? preset;
        const details = [
          `RAM ${Math.round(res.ramMb / 1024)} ГБ`,
          `SSRD ${res.ssrdDistance} чанков`,
          res.maxFps ? `лимит ${res.maxFps} FPS` : null,
          res.shadersChanged,
        ]
          .filter(Boolean)
          .join(' · ');
        onToast(`Пресет «${label}» применён (${details})`);
      } else {
        onToast(res.error || 'Не удалось применить пресет графики');
      }
    } catch (err) {
      if (mountedRef.current) {
        onToast(err instanceof Error ? err.message : 'Ошибка применения пресета графики');
      }
    } finally {
      if (mountedRef.current) setApplyingPreset(null);
    }
  };

  const handleRepairClick = async () => {
    if (saving || applyingPreset) return;
    if (isDirty) {
      if (!validateBeforeSave()) return;
      setSaving(true);
      try {
        await onSave(buildPatch());
      } catch (err) {
        if (mountedRef.current) {
          const msg = err instanceof Error ? err.message : 'Не удалось сохранить настройки';
          setValidationError(msg);
          onToast(msg);
        }
        return;
      } finally {
        if (mountedRef.current) setSaving(false);
      }
    }
    onClose();
    try {
      await onRepair();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка проверки и починки сборки');
    }
  };

  const handleExportClick = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await onExportDiagnostics();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось сохранить диагностику');
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  };

  const handleCopyIp = async () => {
    try {
      await navigator.clipboard.writeText(`${technicalInfo.serverHost}:${technicalInfo.serverPort}`);
      if (!mountedRef.current) return;
      setCopiedIp(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopiedIp(false);
      }, 1800);
    } catch {
      onToast('Не удалось скопировать адрес сервера');
    }
  };

  const handleMirrorRadioKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const idx = MIRROR_OPTIONS.findIndex((opt) => opt.id === mirrorMode);
    const nextIdx = (idx + (e.key === 'ArrowRight' ? 1 : -1) + MIRROR_OPTIONS.length) % MIRROR_OPTIONS.length;
    setMirrorMode(MIRROR_OPTIONS[nextIdx].id);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/72 backdrop-blur-xs p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) safeClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        tabIndex={-1}
        className="mc-panel w-full max-w-xl max-h-[90vh] flex flex-col relative"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between shrink-0">
          <div>
            <h2 id="settings-modal-title" className="text-lg font-bold text-white">
              Настройки лаунчера
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">Средиземье v{technicalInfo.appVersion}</p>
          </div>
          <button
            type="button"
            disabled={saving || applyingPreset !== null}
            onClick={safeClose}
            className="text-zinc-400 hover:text-white disabled:opacity-40 transition p-1"
            aria-label="Закрыть"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {validationError && (
            <div
              role="alert"
              className="flex items-start gap-2 bg-red-950/60 border-l-2 border-red-500 px-3 py-2 text-xs text-red-100"
            >
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{validationError}</span>
            </div>
          )}

          {/* Technical Pack & Server Details */}
          <div className="bg-white/[0.03] px-3.5 py-2.5 space-y-1.5 border-l-2 border-[#dfaa4c]/70">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#e9c473]">
                <Server className="w-3.5 h-3.5" />
                Сборка и сервер
              </div>
              <button
                type="button"
                onClick={handleCopyIp}
                className="mc-btn-matte px-2.5 py-1 text-[11px] font-mono text-zinc-200 hover:text-white flex items-center gap-1.5"
                title="Скопировать адрес сервера"
              >
                {copiedIp ? (
                  <Check className="w-3 h-3 text-[#64bd86]" />
                ) : (
                  <Copy className="w-3 h-3 text-zinc-400" />
                )}
                {copiedIp ? 'Скопировано' : `${technicalInfo.serverHost}:${technicalInfo.serverPort}`}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-300 font-mono">
              <span className="text-white font-sans font-semibold">{technicalInfo.profileName}</span>
              <span className="text-zinc-600">·</span>
              <span>MC {technicalInfo.minecraft}</span>
              <span className="text-zinc-600">·</span>
              <span>{technicalInfo.loaderLabel}</span>
              <span className="text-zinc-600">·</span>
              <span>Java {technicalInfo.javaMajor} (авто)</span>
              {technicalInfo.modCount !== null && (
                <>
                  <span className="text-zinc-600">·</span>
                  <span>{formatModCountRu(technicalInfo.modCount)}</span>
                </>
              )}
              {technicalInfo.installedVersion && (
                <>
                  <span className="text-zinc-600">·</span>
                  <span className="text-[#64bd86]">v{technicalInfo.installedVersion}</span>
                </>
              )}
            </div>
          </div>

          {/* 1-Click Graphics Presets */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div id="settings-preset-label" className="flex items-center gap-2 text-sm font-semibold text-white">
                <Sparkles className="w-4 h-4 text-[#dfaa4c]" />
                Пресет графики (в 1 клик)
              </div>
              {graphicsPreset === 'custom' && (
                <span className="text-[11px] text-zinc-400">Свои настройки</span>
              )}
            </div>
            <div
              role="group"
              aria-labelledby="settings-preset-label"
              className="grid grid-cols-3 gap-2"
            >
              {PRESET_OPTIONS.map((opt) => {
                const selected = graphicsPreset === opt.id;
                const busy = applyingPreset === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isGameRunning || applyingPreset !== null || saving}
                    onClick={() => handlePresetClick(opt.id)}
                    className={`p-2.5 text-left border transition disabled:opacity-50 ${
                      selected
                        ? 'bg-[#2f7d4e]/25 border-[#64bd86]/70 text-white'
                        : 'bg-white/[0.03] border-white/[0.08] text-zinc-300 hover:bg-white/[0.06]'
                    }`}
                  >
                    <div className="text-xs font-semibold flex items-center justify-between gap-1">
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <span>{busy ? 'Применение…' : opt.label}</span>
                        {weakPcAdvice?.recommendedPreset === opt.id && !selected && (
                          <span className="px-1 py-0.2 text-[9px] font-bold uppercase tracking-wide bg-[#dfaa4c]/20 border border-[#dfaa4c]/50 text-[#f3cf7a]">
                            Рек.
                          </span>
                        )}
                      </span>
                      {selected && !busy && <Check className="w-3.5 h-3.5 text-[#64bd86] shrink-0" />}
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5 leading-snug">{opt.hint}</div>
                  </button>
                );
              })}
            </div>
            {isGameRunning && (
              <div className="text-[11px] text-zinc-400">
                Смена пресета графики недоступна во время работы Minecraft.
              </div>
            )}
          </div>

          <div className="h-px bg-white/[0.07]" />

          {/* RAM Slider (1 GB steps + amber warning zone) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label htmlFor="settings-ram" className="flex items-center gap-2 text-sm font-semibold text-white">
                <Cpu className="w-4 h-4 text-zinc-400" />
                Оперативная память (RAM)
              </label>
              <span
                className={`font-mono text-sm font-bold ${
                  ramTooHigh ? 'text-amber-300' : 'text-[#64bd86]'
                }`}
              >
                {ramGb} ГБ
              </span>
            </div>
            <input
              id="settings-ram"
              type="range"
              min={2048}
              max={maxRamMb}
              step={1024}
              value={clampedRamMb}
              aria-valuetext={`${ramGb} ГБ`}
              onChange={(e) => {
                setRamMb(Number(e.target.value));
                setGraphicsPreset('custom');
              }}
              className={`w-full cursor-pointer ${ramTooHigh ? 'accent-amber-400' : 'accent-[#38945d]'}`}
            />
            <div className="flex justify-between text-[11px] text-zinc-400">
              <span>2 ГБ</span>
              <span className="text-[#64bd86]">{optimalRamText}</span>
              <span>{maxRamGb} ГБ</span>
            </div>
            {ramTooHigh && (
              <div className="flex items-start gap-2 bg-amber-950/55 border-l-2 border-amber-400 px-3 py-2 text-xs text-amber-200">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  {isTightRamPc
                    ? 'На ПК с 8 ГБ ОЗУ выделение 4–5 ГБ вызывает свопинг Windows и жёсткие фризы — оставьте 3 ГБ (или нажмите «Слабый ПК»).'
                    : 'Больше 8 ГБ в Minecraft обычно только вредит (микрофризы из-за длинных пауз памяти). Оптимально: 6–8 ГБ.'}
                </span>
              </div>
            )}
          </div>

          <div className="h-px bg-white/[0.07]" />

          {/* Mirror selector */}
          <div className="space-y-2">
            <div id="settings-mirror-label" className="flex items-center gap-2 text-sm font-semibold text-white">
              <Globe className="w-4 h-4 text-zinc-400" />
              Зеркала загрузки (РФ / Китай)
            </div>
            <div
              role="radiogroup"
              aria-labelledby="settings-mirror-label"
              onKeyDown={handleMirrorRadioKeyDown}
              className="grid grid-cols-3 gap-2"
            >
              {MIRROR_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={mirrorMode === opt.id}
                  tabIndex={mirrorMode === opt.id ? 0 : -1}
                  onClick={() => setMirrorMode(opt.id)}
                  className={`p-2.5 text-left border transition ${
                    mirrorMode === opt.id
                      ? 'bg-[#2f7d4e]/25 border-[#64bd86]/70 text-white'
                      : 'bg-white/[0.03] border-white/[0.08] text-zinc-300 hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="text-xs font-semibold">{opt.label}</div>
                  <div className="text-[11px] text-zinc-400 mt-0.5 leading-snug">{opt.hint}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="h-px bg-white/[0.07]" />

          {/* Launch & Appearance Behavior Toggles */}
          <div className="space-y-2.5">
            <label htmlFor="settings-quick-play" className="flex items-center gap-2.5 text-xs text-zinc-200 cursor-pointer">
              <input
                id="settings-quick-play"
                type="checkbox"
                checked={quickPlayOnLaunch}
                onChange={(e) => setQuickPlayOnLaunch(e.target.checked)}
                className="accent-[#38945d] w-4 h-4 shrink-0"
              />
              Сразу заходить на сервер после запуска Minecraft
            </label>

            <label htmlFor="settings-hide-tray" className="flex items-center gap-2.5 text-xs text-zinc-200 cursor-pointer">
              <input
                id="settings-hide-tray"
                type="checkbox"
                checked={hideToTrayOnLaunch}
                onChange={(e) => setHideToTrayOnLaunch(e.target.checked)}
                className="accent-[#38945d] w-4 h-4 shrink-0"
              />
              Сворачивать в трей во время игры (вернётся после выхода)
            </label>

            <label htmlFor="settings-close-launch" className="flex items-center gap-2.5 text-xs text-zinc-200 cursor-pointer">
              <input
                id="settings-close-launch"
                type="checkbox"
                checked={closeOnLaunch}
                onChange={(e) => setCloseOnLaunch(e.target.checked)}
                className="accent-[#38945d] w-4 h-4 shrink-0"
              />
              Сворачивать лаунчер после открытия окна Minecraft
            </label>

            <label htmlFor="settings-tod-bg" className="flex items-center gap-2.5 text-xs text-zinc-200 cursor-pointer">
              <input
                id="settings-tod-bg"
                type="checkbox"
                checked={timeOfDayBackground}
                onChange={(e) => setTimeOfDayBackground(e.target.checked)}
                className="accent-[#38945d] w-4 h-4 shrink-0"
              />
              Фон по времени суток (рассвет, день, закат и ночь)
            </label>

            <label htmlFor="settings-bt-telemetry" className="flex items-center gap-2.5 text-xs text-zinc-200 cursor-pointer">
              <input
                id="settings-bt-telemetry"
                type="checkbox"
                checked={btTelemetryAutoSend}
                onChange={(e) => setBtTelemetryAutoSend(e.target.checked)}
                className="accent-[#38945d] w-4 h-4 shrink-0"
              />
              БТ-телеметрия: автоматически отправлять сводку FPS и краш-логи после выхода из игры
            </label>

            <label htmlFor="settings-keep-voice-bridge" className="flex items-center gap-2.5 text-xs text-zinc-200 cursor-pointer">
              <input
                id="settings-keep-voice-bridge"
                type="checkbox"
                checked={keepVoiceBridgeOnLaunch}
                onChange={(e) => setKeepVoiceBridgeOnLaunch(e.target.checked)}
                className="accent-[#38945d] w-4 h-4 shrink-0"
              />
              Не отключать войс лаунчера при запуске игры (TCP-резерв, если VPN/сеть режет UDP)
            </label>
          </div>

          {/* Maintenance actions (Screenshots always available, plus Folder for admins) */}
          <div className={`grid gap-2 ${canOpenInstanceFolder ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenScreenshotsGallery();
              }}
              className="mc-btn-matte py-2 px-3 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
            >
              <Camera className="w-3.5 h-3.5 text-[#64bd86]" />
              Скриншоты
            </button>
            {canOpenInstanceFolder && (
              <button
                type="button"
                onClick={onOpenFolder}
                className="mc-btn-matte py-2 px-3 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5 text-zinc-300" />
                Папка игры
              </button>
            )}
            <button
              type="button"
              disabled={saving || applyingPreset !== null}
              onClick={handleRepairClick}
              title={isDirty ? 'Сохранить настройки и проверить целостность сборки' : 'Проверить и восстановить файлы сборки'}
              className="mc-btn-matte py-2 px-3 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
            >
              <Wrench className="w-3.5 h-3.5 text-[#64bd86]" />
              {isDirty ? 'Сохранить и починить' : 'Починить сборку'}
            </button>
            <button
              type="button"
              disabled={exporting}
              onClick={handleExportClick}
              className="mc-btn-matte py-2 px-3 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
            >
              <FileArchive className="w-3.5 h-3.5 text-zinc-300" />
              {exporting ? 'Сохранение…' : 'Диагностика ZIP'}
            </button>
          </div>

          {/* Collapsible advanced */}
          <div>
            <button
              type="button"
              aria-expanded={showAdvanced}
              onClick={() => setShowAdvanced((v) => !v)}
              className="text-xs text-zinc-400 hover:text-zinc-200 underline transition"
            >
              {showAdvanced ? 'Скрыть расширенные параметры' : 'Расширенные параметры (JVM и адреса обновлений)'}
            </button>

            {showAdvanced && (
              <div className="mt-3 space-y-3 p-3.5 bg-black/30 border border-white/[0.07]">
                <div>
                  <label htmlFor="settings-jvm-args" className="block text-xs font-semibold text-zinc-200 mb-1">
                    Дополнительные аргументы JVM
                  </label>
                  <input
                    id="settings-jvm-args"
                    type="text"
                    value={customJvmArgs}
                    onChange={(e) => {
                      setCustomJvmArgs(e.target.value);
                      setValidationError(null);
                    }}
                    placeholder="Например: -XX:+UseG1GC"
                    className="w-full bg-[#0c0f0e] border border-white/[0.15] focus:border-[#64bd86] px-3 py-1.5 text-xs font-mono text-white placeholder:text-zinc-500"
                  />
                  {jvmDangerousError && (
                    <p className="text-[11px] text-red-300 mt-1">{jvmDangerousError}</p>
                  )}
                  {jvmHeapWarning && (
                    <p className="text-[11px] text-amber-300 mt-1">{jvmHeapWarning}</p>
                  )}
                </div>
                <div>
                  <label htmlFor="settings-feed-urls" className="block text-xs font-semibold text-zinc-200 mb-1">
                    Адреса сервера обновлений (HTTPS, по одному в строке)
                  </label>
                  <textarea
                    id="settings-feed-urls"
                    rows={3}
                    value={feedText}
                    onChange={(e) => {
                      setFeedText(e.target.value);
                      setValidationError(null);
                    }}
                    className="w-full bg-[#0c0f0e] border border-white/[0.15] focus:border-[#64bd86] px-3 py-1.5 text-xs font-mono text-zinc-100"
                  />
                  {feedUrlError && (
                    <p className="text-[11px] text-red-300 mt-1">{feedUrlError}</p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="px-6 py-3.5 border-t border-white/[0.08] bg-[#111514] flex justify-end gap-2.5 shrink-0">
          <button
            type="button"
            disabled={saving || applyingPreset !== null}
            onClick={safeClose}
            className="mc-btn-matte px-4 py-2 text-xs font-semibold text-zinc-200"
          >
            Отмена
          </button>
          <button
            type="button"
            disabled={saving || applyingPreset !== null}
            onClick={handleSave}
            className="mc-btn-play px-5 py-2 text-xs font-bold text-white"
          >
            {saving ? 'Сохранение…' : 'Сохранить'}
          </button>
        </div>
      </div>
    </div>
  );
};
