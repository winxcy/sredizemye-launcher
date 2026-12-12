import { lightingMode, type LightingMode } from '../utils/lighting';
import { memoryBudget, presetMemoryMb } from '../../shared/memory';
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
  SunMoon,
  Moon,
  Sun,
  Wrench,
  X,
} from 'lucide-react';
import type { GraphicsPreset, LauncherSettings, MirrorMode, WeakPcAdvice } from '../../shared/types';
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
  locked?: boolean;
  weakPcAdvice?: WeakPcAdvice | null;
  technicalInfo: SettingsTechnicalInfo;
  onSave: (patch: Partial<LauncherSettings>) => Promise<void>;
  canUseVoiceBridge: boolean;
  onRepair: () => Promise<void>;
  onExportDiagnostics: () => Promise<void>;
  canOpenInstanceFolder: boolean;
  onOpenFolder: () => void;
  onOpenScreenshotsGallery: () => void;
  onToast: (msg: string) => void;
}

const SECTIONS = ['Игра', 'Лаунчер', 'Сборка'];

const MIRROR_OPTIONS: Array<{ id: MirrorMode; label: string; hint: string }> = [
  { id: 'auto', label: 'Авто', hint: 'Выбор по доступности' },
  { id: 'china', label: 'Китай', hint: 'Через BMCLAPI' },
  { id: 'official', label: 'Напрямую', hint: 'С серверов авторов' },
];

const PRESET_OPTIONS: Array<{ id: GraphicsPreset; label: string; hint: string }> = [
  { id: 'low', label: 'Слабый ПК', hint: 'Меньше эффектов, без шейдеров' },
  { id: 'balanced', label: 'Баланс', hint: 'Средняя дальность, без шейдеров' },
  { id: 'shaders', label: 'Шейдеры', hint: 'Дальний обзор и шейдеры Iris' },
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
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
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
  locked = false,
  weakPcAdvice = null,
  technicalInfo,
  onSave,
  canUseVoiceBridge,
  onRepair,
  onExportDiagnostics,
  canOpenInstanceFolder,
  onOpenFolder,
  onOpenScreenshotsGallery,
  onToast,
}) => {
  const budget = memoryBudget(totalRamMb, recommendedRamMb);
  const maxRamMb = budget.maxMb;
  const [section, setSection] = useState('Игра');
  const initialSnappedRam = Math.min(maxRamMb, Math.max(2048, Math.round(settings.ramMb / 1024) * 1024));

  const [ramMb, setRamMb] = useState(initialSnappedRam);
  const [mirrorMode, setMirrorMode] = useState<MirrorMode>(settings.mirrorMode);
  const [windowMode, setWindowMode] = useState(
    settings.hideToTrayOnLaunch ? 'tray' : settings.closeOnLaunch ? 'minimize' : 'open',
  );
  const closeOnLaunch = windowMode === 'minimize';
  const hideToTrayOnLaunch = windowMode === 'tray';
  const [quickPlayOnLaunch, setQuickPlayOnLaunch] = useState(Boolean(settings.quickPlayOnLaunch));
  const [theme, setTheme] = useState<LightingMode>(() => lightingMode(settings));
  const [btTelemetryAutoSend, setBtTelemetryAutoSend] = useState(Boolean(settings.btTelemetryAutoSend));
  const [keepVoiceBridgeOnLaunch, setKeepVoiceBridgeOnLaunch] = useState(
    Boolean(settings.keepVoiceBridgeOnLaunch),
  );
  const [pendingPreset, setPendingPreset] = useState<GraphicsPreset | null>(null);
  const graphicsPreset =
    pendingPreset ?? (ramMb !== initialSnappedRam ? 'custom' : (settings.graphicsPreset ?? 'balanced'));
  const [customJvmArgs, setCustomJvmArgs] = useState(settings.customJvmArgs);
  const [feedText, setFeedText] = useState(settings.feedBaseUrls.join('\n'));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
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
    if (saving) return;
    onClose();
  };

  useDialogA11y(open, safeClose, dialogRef);

  if (!open) return null;

  const clampedRamMb = Math.min(ramMb, maxRamMb);
  const ramGb = Math.round(clampedRamMb / 1024);
  const maxRamGb = maxRamMb / 1024;
  const ramTooHigh = clampedRamMb > budget.upperMb;
  const optimalRamText = `Рекомендуем ${budget.label}`;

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
    theme !== lightingMode(settings) ||
    btTelemetryAutoSend !== Boolean(settings.btTelemetryAutoSend) ||
    keepVoiceBridgeOnLaunch !== Boolean(settings.keepVoiceBridgeOnLaunch) ||
    pendingPreset !== null ||
    trimmedJvmArgs !== settings.customJvmArgs ||
    feedText.trim() !== settings.feedBaseUrls.join('\n').trim();

  const validateBeforeSave = (): boolean => {
    if (jvmDangerousError) {
      setSection('Сборка');
      setShowAdvanced(true);
      setValidationError(jvmDangerousError);
      return false;
    }
    if (feedUrlError) {
      setSection('Сборка');
      setShowAdvanced(true);
      setValidationError(feedUrlError);
      return false;
    }
    setValidationError(null);
    return true;
  };

  const buildPatch = (): Partial<LauncherSettings> => ({
    ...(pendingPreset || ramMb !== initialSnappedRam ? { ramMb: clampedRamMb } : {}),
    mirrorMode,
    closeOnLaunch,
    hideToTrayOnLaunch,
    quickPlayOnLaunch,
    timeOfDayBackground: theme === 'auto',
    ...(theme !== 'auto' ? { fixedBackground: theme } : {}),
    btTelemetryAutoSend,
    ...(canUseVoiceBridge ? { keepVoiceBridgeOnLaunch } : {}),
    ...(pendingPreset ? { graphicsPreset: pendingPreset } : {}),
    verifyBeforeLaunch: true,
    customJvmArgs: trimmedJvmArgs,
    feedBaseUrls: parsedFeedUrls,
  });

  const handleSave = async () => {
    if (saving) return;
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

  const handlePresetClick = (preset: GraphicsPreset) => {
    setPendingPreset(preset);
    setRamMb(presetMemoryMb(totalRamMb, preset));
  };

  const handleRepairClick = async () => {
    if (saving || locked) return;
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
    e.currentTarget.querySelectorAll<HTMLButtonElement>('button')[nextIdx]?.focus();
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
        className="mc-panel w-full settings-panel overflow-hidden max-w-[600px] h-[min(528px,94vh)] flex flex-col relative"
      >
        {/* Header */}
        <div className="px-6 pt-4 pb-2 flex items-center justify-between shrink-0">
          <div>
            <h2 id="settings-modal-title" className="text-lg font-bold text-white">
              Настройки
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">Средиземье v{technicalInfo.appVersion}</p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={safeClose}
            className="text-zinc-400 hover:text-white disabled:opacity-40 transition p-1"
            aria-label="Закрыть"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="settings-nav" aria-label="Разделы настроек">
          <span
            aria-hidden="true"
            className="settings-indicator"
            style={{ transform: `translateX(${SECTIONS.indexOf(section) * 100}%)` }}
          />
          {SECTIONS.map((label) => (
            <button
              key={label}
              type="button"
              aria-pressed={label === section}
              onClick={() => setSection(label)}
            >
              {label}
            </button>
          ))}
        </nav>
        {/* Scrollable Body */}
        <div key={section} className="settings-body flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {validationError && (
            <div
              role="alert"
              className="flex items-start gap-2 bg-red-950/60 border-l-2 border-red-500 px-3 py-2 text-xs text-red-100"
            >
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{validationError}</span>
            </div>
          )}

          {section === 'Игра' && (
            <>
              {/* Launch & Appearance Behavior Toggles */}
              <div className="space-y-2.5">
                <label
                  htmlFor="settings-quick-play"
                  className="flex items-center gap-2.5 text-[13px] text-zinc-200 cursor-pointer"
                >
                  <input
                    id="settings-quick-play"
                    type="checkbox"
                    checked={quickPlayOnLaunch}
                    onChange={(e) => setQuickPlayOnLaunch(e.target.checked)}
                    role="switch"
                    className="settings-switch shrink-0"
                  />
                  Сразу заходить на сервер после запуска Minecraft
                </label>

                <label className="flex items-center justify-between gap-3 text-sm">
                  Окно лаунчера во время игры
                  <select
                    value={windowMode}
                    onChange={(e) => setWindowMode(e.target.value)}
                    className="border border-white/15 bg-[#1c2420] py-1.5 px-2 text-[13px]"
                  >
                    <option value="open">Оставить открытым</option>
                    <option value="minimize">Свернуть</option>
                    <option value="tray">Скрыть в трей</option>
                  </select>
                </label>
              </div>
              <div className="h-px bg-white/[0.07]" />

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div
                    id="settings-preset-label"
                    className="flex items-center gap-2 text-sm font-semibold text-white"
                  >
                    <Sparkles className="w-4 h-4 text-[#dfaa4c]" />
                    Графика
                  </div>
                  {graphicsPreset === 'custom' && (
                    <span className="text-xs text-zinc-400">Свои настройки</span>
                  )}
                </div>
                <div role="group" aria-labelledby="settings-preset-label" className="grid grid-cols-3 gap-2">
                  {PRESET_OPTIONS.map((opt) => {
                    const selected = graphicsPreset === opt.id;

                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={selected}
                        disabled={locked || saving}
                        onClick={() => handlePresetClick(opt.id)}
                        className={`p-2.5 text-left border transition disabled:opacity-50 ${
                          selected
                            ? 'bg-[#2f7d4e]/25 border-[#64bd86]/70 text-white'
                            : 'bg-white/[0.03] border-white/[0.08] text-zinc-300 hover:bg-white/[0.06]'
                        }`}
                      >
                        <div className="text-xs font-semibold flex items-center justify-between gap-1">
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            <span>{opt.label}</span>
                            {weakPcAdvice?.recommendedPreset === opt.id && !selected && (
                              <span className="px-1 py-0.2 text-[9px] font-bold uppercase tracking-wide bg-[#dfaa4c]/20 border border-[#dfaa4c]/50 text-[#f3cf7a]">
                                Рек.
                              </span>
                            )}
                          </span>
                          {selected && <Check className="w-3.5 h-3.5 text-[#64bd86] shrink-0" />}
                        </div>
                        <div className="text-xs text-zinc-400 mt-0.5 leading-snug">{opt.hint}</div>
                      </button>
                    );
                  })}
                </div>
                {locked && (
                  <div className="text-xs text-zinc-400">
                    Графику и память можно изменить после выхода из игры.
                  </div>
                )}
              </div>

              <div className="h-px bg-white/[0.07]" />

              {/* RAM Slider (1 GB steps + amber warning zone) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="settings-ram"
                    className="flex items-center gap-2 text-sm font-semibold text-white"
                  >
                    <Cpu className="w-4 h-4 text-zinc-400" />
                    Память для игры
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
                  style={
                    {
                      '--level': `${(100 * (clampedRamMb - 2048)) / Math.max(1, maxRamMb - 2048)}%`,
                    } as React.CSSProperties
                  }
                  value={clampedRamMb}
                  aria-valuetext={`${ramGb} ГБ`}
                  disabled={locked || saving || maxRamMb === 2048}
                  onChange={(e) => setRamMb(Number(e.target.value))}
                  className={`w-full cursor-pointer ${ramTooHigh ? 'ram-warning' : ''}`}
                />
                <div className="flex justify-between text-xs text-zinc-400">
                  <span>2 ГБ</span>
                  <span className="text-[#8cd7a5]">{optimalRamText}</span>
                  <span>{maxRamGb} ГБ</span>
                </div>
                {ramTooHigh && (
                  <div className="flex items-start gap-2 bg-amber-950/55 border-l-2 border-amber-400 px-3 py-2 text-xs text-amber-200">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                    <span>Системе может не хватить памяти. Рекомендуем выделить игре {budget.label}.</span>
                  </div>
                )}
              </div>
            </>
          )}
          {section === 'Лаунчер' && (
            <>
              <div className="space-y-4">
                <fieldset className="space-y-2">
                  <legend className="text-sm font-semibold text-white">Оформление</legend>
                  <div className="theme-picker">
                    {([
                      ['auto', 'Авто', SunMoon],
                      ['day', 'День', Sun],
                      ['night', 'Ночь', Moon],
                    ] as const).map(([mode, label, Icon]) => (
                      <label key={mode}>
                        <input className="sr-only" type="radio" name="lighting"
                          checked={theme === mode} onChange={() => setTheme(mode)} />
                        <Icon size={16} aria-hidden="true" />
                        {label}
                      </label>
                    ))}
                  </div>
                  <p className="text-xs text-zinc-400">В режиме «Авто» день начинается в 05:00, ночь — в 20:00 по местному времени.</p>
                </fieldset>

                <label
                  htmlFor="settings-bt-telemetry"
                  className="flex items-center gap-2.5 text-[13px] text-zinc-200 cursor-pointer"
                >
                  <input
                    id="settings-bt-telemetry"
                    type="checkbox"
                    checked={btTelemetryAutoSend}
                    onChange={(e) => setBtTelemetryAutoSend(e.target.checked)}
                    role="switch"
                    className="settings-switch shrink-0"
                  />
                  После игры отправлять разработчику сводку FPS и отчёты о сбоях
                </label>

                {canUseVoiceBridge && (
                  <label
                    htmlFor="settings-keep-voice-bridge"
                    className="flex items-center gap-2.5 text-[13px] text-zinc-200 cursor-pointer"
                  >
                    <input
                      id="settings-keep-voice-bridge"
                      type="checkbox"
                      checked={keepVoiceBridgeOnLaunch}
                      onChange={(e) => setKeepVoiceBridgeOnLaunch(e.target.checked)}
                      role="switch"
                      className="settings-switch shrink-0"
                    />
                    Оставлять голосовой чат лаунчера включённым во время игры
                  </label>
                )}
              </div>
              <div className="h-px bg-white/[0.07]" />
              {/* Mirror selector */}
              <div className="space-y-2">
                <div
                  id="settings-mirror-label"
                  className="flex items-center gap-2 text-sm font-semibold text-white"
                >
                  <Globe className="w-4 h-4 text-zinc-400" />
                  Источник загрузки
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
                      <div className="text-xs text-zinc-400 mt-0.5 leading-snug">{opt.hint}</div>
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
          {section === 'Сборка' && (
            <>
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
                    className="mc-btn-matte px-2.5 py-1 text-xs font-mono text-zinc-200 hover:text-white flex items-center gap-1.5"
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

              {/* Maintenance actions (Screenshots always available, plus Folder for admins) */}
              <div
                className={`grid gap-2 ${canOpenInstanceFolder ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}
              >
                <button
                  type="button"
                  disabled={saving || isDirty}
                  title={isDirty ? 'Сначала сохраните изменения' : undefined}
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
                  disabled={saving || locked}
                  onClick={handleRepairClick}
                  title={
                    isDirty
                      ? 'Сохранить настройки и проверить целостность сборки'
                      : 'Проверить и восстановить файлы сборки'
                  }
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
                  {showAdvanced ? 'Скрыть расширенные параметры' : 'Параметры Java и адреса обновлений'}
                </button>

                {showAdvanced && (
                  <div className="mt-3 space-y-3 p-3.5 bg-black/30 border border-white/[0.07]">
                    <div>
                      <label
                        htmlFor="settings-jvm-args"
                        className="block text-xs font-semibold text-zinc-200 mb-1"
                      >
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
                      {jvmDangerousError && <p className="text-xs text-red-300 mt-1">{jvmDangerousError}</p>}
                      {jvmHeapWarning && <p className="text-xs text-amber-300 mt-1">{jvmHeapWarning}</p>}
                    </div>
                    <div>
                      <label
                        htmlFor="settings-feed-urls"
                        className="block text-xs font-semibold text-zinc-200 mb-1"
                      >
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
                      {feedUrlError && <p className="text-xs text-red-300 mt-1">{feedUrlError}</p>}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="px-6 py-3.5 border-t border-white/[0.08] bg-[#111514] flex justify-end gap-2.5 shrink-0">
          <button
            type="button"
            disabled={saving}
            onClick={safeClose}
            className="mc-btn-matte px-4 py-2 text-[13px] font-semibold text-zinc-200"
          >
            Отмена
          </button>
          <button
            type="button"
            disabled={saving || !isDirty || (locked && Boolean(pendingPreset))}
            onClick={handleSave}
            className="mc-btn-play px-5 py-2 text-[13px] font-bold text-white"
          >
            {saving ? 'Сохранение…' : 'Сохранить'}
          </button>
        </div>
      </div>
    </div>
  );
};
