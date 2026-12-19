import { GRAPHICS, GRAPHICS_PRESETS, graphicsAutoEnabled, isGraphicsPreset, presetFps, type GraphicsStatus } from '../../shared/graphics';
import { lightingMode, type LightingMode } from '../utils/lighting';
import { memoryBudget, presetMemoryMb } from '../../shared/memory';
import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Play, Monitor, Package, SlidersHorizontal,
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
import { ForestVignette } from './ForestVignette';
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
  initialSection?: SettingsSection;
  open: boolean;
  onClose: () => void;
  onOpenShaders: () => void;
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
  seasons?: { profileId: string; displayName: string; minecraft: string }[];
  onSelectSeason?: (id: string) => void;
  onToast: (msg: string) => void;
}

const SECTIONS = ['Графика', 'Запуск', 'Лаунчер', 'Сборка'] as const;
export type SettingsSection = typeof SECTIONS[number];
const icons = { Графика: Monitor, Запуск: Play, Лаунчер: SlidersHorizontal, Сборка: Package };

const MIRROR_OPTIONS: Array<{ id: MirrorMode; label: string; hint: string }> = [
  { id: 'auto', label: 'Авто', hint: 'Выбор по доступности' },
  { id: 'china', label: 'Китай', hint: 'Через BMCLAPI' },
  { id: 'official', label: 'Напрямую', hint: 'С серверов авторов' },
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
  initialSection = 'Графика',
  onOpenShaders,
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
  seasons, onSelectSeason,
  onToast,
}) => {
  const budget = memoryBudget(totalRamMb, recommendedRamMb);
  const maxRamMb = budget.maxMb;
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [discard, setDiscard] = useState(false);
  const initialSnappedRam = Math.min(maxRamMb, Math.max(2048, Math.round(settings.ramMb / 1024) * 1024));

  const [ramMb, setRamMb] = useState(initialSnappedRam);
  const [mirrorMode, setMirrorMode] = useState<MirrorMode>(settings.mirrorMode);
  const [windowMode, setWindowMode] = useState(
    settings.hideToTrayOnLaunch ? 'tray' : settings.closeOnLaunch ? 'minimize' : 'open',
  );
  const closeOnLaunch = windowMode === 'minimize';
  const hideToTrayOnLaunch = windowMode === 'tray';
  const [quickPlayOnLaunch, setQuickPlayOnLaunch] = useState(Boolean(settings.quickPlayOnLaunch));
  const [reduceEffects, setReduceEffects] = useState(Boolean(settings.reduceEffects));
  const [theme, setTheme] = useState<LightingMode>(() => lightingMode(settings));
  const [btTelemetryAutoSend, setBtTelemetryAutoSend] = useState(Boolean(settings.btTelemetryAutoSend));
  const [keepVoiceBridgeOnLaunch, setKeepVoiceBridgeOnLaunch] = useState(
    Boolean(settings.keepVoiceBridgeOnLaunch),
  );
  const [pendingPreset, setPendingPreset] = useState<GraphicsPreset | null>(null);
  const [graphicsAuto, setGraphicsAuto] = useState(graphicsAutoEnabled(settings.graphicsAuto));
  const [createOptimized, setCreateOptimized] = useState(Boolean(settings.createOptimized));
  const [status, setStatus] = useState<GraphicsStatus | null>(null);
  const [shader, setShader] = useState('');
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    window.sredizemye.getGraphicsStatus().then(info => {
      if (cancelled) return;
      setStatus(info);
      setShader(info.selectedShader ?? '');
    }).catch(err => {
      if (!cancelled) setValidationError(String(err));
    });
    return () => { cancelled = true; };
  }, [open, locked]);
  const savedPreset = settings.graphicsPreset;
  const differences = status?.differences ?? [];
  const changedPreset = !pendingPreset && differences.length > 0 && isGraphicsPreset(savedPreset) ? savedPreset : null;
  const graphicsPreset =
    pendingPreset ?? (changedPreset || ramMb !== initialSnappedRam ? 'custom' : (savedPreset ?? 'balanced'));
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
    if (isDirty) { setDiscard(value => !value); return; }
    onClose();
  };

  useDialogA11y(open, safeClose, dialogRef);

  if (!open) return null;

  const clampedRamMb = Math.min(ramMb, maxRamMb);
  const ramGb = Math.round(clampedRamMb / 1024);
  const maxRamGb = maxRamMb / 1024;
  const ramTooHigh = clampedRamMb > budget.upperMb;
  const memoryPreset = changedPreset ?? graphicsPreset;
  const optimalRamText = isGraphicsPreset(memoryPreset)
    ? 'Для режима «' + GRAPHICS[memoryPreset].label + '» рекомендуем ' + presetMemoryMb(totalRamMb, memoryPreset) / 1024 + ' ГБ'
    : 'Рекомендуем ' + budget.label;
  const needsShader = pendingPreset === 'shaders' && !shader;
  const createChanged = createOptimized !== Boolean(settings.createOptimized);
  const autoChanged = graphicsAuto !== graphicsAutoEnabled(settings.graphicsAuto);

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
    reduceEffects !== Boolean(settings.reduceEffects) ||
    theme !== lightingMode(settings) ||
    btTelemetryAutoSend !== Boolean(settings.btTelemetryAutoSend) ||
    keepVoiceBridgeOnLaunch !== Boolean(settings.keepVoiceBridgeOnLaunch) ||
    pendingPreset !== null || createChanged || autoChanged ||
    trimmedJvmArgs !== settings.customJvmArgs ||
    feedText.trim() !== settings.feedBaseUrls.join('\n').trim();

  const validateBeforeSave = (): boolean => {
    if (needsShader) {
      setSection('Графика');
      setValidationError('Выберите установленный пакет шейдеров.');
      return false;
    }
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
    reduceEffects,
    timeOfDayBackground: theme === 'auto',
    ...(theme !== 'auto' ? { fixedBackground: theme } : {}),
    btTelemetryAutoSend,
    ...(canUseVoiceBridge ? { keepVoiceBridgeOnLaunch } : {}),
    ...(pendingPreset ? { graphicsPreset: pendingPreset } : {}),
    ...(pendingPreset === 'shaders' ? { shaderChoice: shader } : {}),
    ...(autoChanged || pendingPreset || ramMb !== initialSnappedRam ? { graphicsAuto } : {}),
    ...(createChanged ? { createOptimized } : {}),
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
    setGraphicsAuto(false);
    setRamMb(presetMemoryMb(totalRamMb, preset));
  };

  const restoreGraphics = async () => {
    if (locked || saving || isDirty) return;
    setSaving(true);
    try {
      await window.sredizemye.restoreGraphics();
      if (mountedRef.current) {
        onToast('Предыдущие настройки графики и памяти восстановлены');
        onClose();
      }
    } catch (err) {
      if (mountedRef.current) setValidationError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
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
        className="mc-panel settings-panel relative"
      >
        <nav className="settings-nav" aria-label="Разделы настроек">
          <h2 id="settings-modal-title">Настройки</h2>
          {SECTIONS.map(label => {
            const Icon = icons[label];
            return <button key={label} type="button" aria-pressed={label === section}
              onClick={() => { setSection(label); setDiscard(false); }}>
              <Icon size={17}/>{label}
            </button>;
          })}
          <ForestVignette/>
          <span className="settings-version">Средиземье · {technicalInfo.appVersion}</span>
        </nav>
        <div className="settings-head">
          <h3>{section === 'Графика' ? 'Графика и память' : section === 'Запуск' ? 'Запуск и загрузка'
            : section === 'Сборка' ? 'Сборка и сервер' : 'Лаунчер'}</h3>
          <button type="button" disabled={saving} onClick={safeClose} className="mc-btn-ghost p-1.5" aria-label="Закрыть">
            <X size={19}/>
          </button>
        </div>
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

          {section === 'Графика' && (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div
                    id="settings-preset-label"
                    className="flex items-center gap-2 text-sm font-semibold text-white"
                  >
                    <Sparkles className="w-4 h-4 text-[#dfaa4c]" />
                    Режим графики
                  </div>
                  {status?.canRestore && (
                    <button type="button" disabled={saving || locked || isDirty} onClick={() => void restoreGraphics()}
                      title={isDirty ? 'Сначала сохраните или отмените изменения' : 'Восстановить графику и память до последнего изменения'}
                      className="text-xs text-[#95dbaa] hover:underline disabled:opacity-45">
                      Вернуть предыдущие настройки
                    </button>
                  )}
                </div>
                {status?.warning && <p role="alert" className="text-xs text-amber-200 break-words">{status.warning}</p>}
                <div role="group" aria-labelledby="settings-preset-label" className="grid grid-cols-5 gap-1.5">
                  {GRAPHICS_PRESETS.map(id => {
                    const opt = GRAPHICS[id];
                    const selected = graphicsPreset === id;
                    return (
                      <button key={id} type="button" aria-pressed={selected} disabled={locked || saving}
                        onClick={() => handlePresetClick(id)}
                        className={`min-w-0 items-center py-2 border transition disabled:opacity-50 ${selected
                          ? 'bg-[#2f7d4e]/25 border-[#64bd86]/70 text-white'
                          : 'bg-white/[0.03] border-white/[0.08] text-zinc-300 hover:bg-white/[0.06]'}`}>
                        <span className="block text-xs font-semibold">{opt.label}</span>
                        <span className={`block text-[11px] mt-0.5 ${selected ? 'text-[#9ee6b4]' : 'text-zinc-400'}`}>
                          {opt.distance} чанков
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
                  {isGraphicsPreset(graphicsPreset) && status ? (
                    <span>До {presetFps(graphicsPreset, status.cpuThreads, status.displayHz)} FPS · {
                      graphicsPreset === 'shaders' ? 'Iris' : 'Без шейдеров'
                    } · {ramGb} ГБ</span>
                  ) : <span>Свои настройки</span>}
                  {weakPcAdvice && <span className="text-[#f3cf7a]">Для этого ПК — {GRAPHICS[weakPcAdvice.recommendedPreset].label}</span>}
                </div>
                {changedPreset && (
                  <div className="flex items-center gap-3 border-l-2 border-amber-400 bg-amber-950/40 px-3 py-2 text-xs">
                    <span className="flex-1 text-amber-100">
                      От режима «{GRAPHICS[changedPreset].label}» отличаются {differences.join(', ')}.
                    </span>
                    <button type="button" disabled={locked || saving}
                      onClick={() => setPendingPreset(changedPreset)}
                      className="shrink-0 text-[#95dbaa] hover:underline disabled:opacity-45">
                      Восстановить пресет
                    </button>
                  </div>
                )}
                {pendingPreset && differences.length > 0 && (
                  <p role="status" className="text-xs text-[#95dbaa]">
                    Нажмите «Сохранить», чтобы применить режим «{GRAPHICS[pendingPreset].label}».
                  </p>
                )}
                {graphicsPreset === 'shaders' && status && (status.shaders.length ? (
                  <select aria-label="Пакет шейдеров" value={shader} disabled={locked || saving}
                    className="w-full border border-white/15 bg-[#1c2420] px-2 py-1.5 text-xs"
                    onChange={e => { setShader(e.target.value); handlePresetClick('shaders'); }}>
                    <option disabled value="">Выберите пакет Iris</option>
                    {status.shaders.map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                ) : (
                  <div className="text-xs text-amber-200">
                    Установите пакет в разделе «Шейдеры и текстуры».{' '}
                    <button type="button" className="underline" disabled={locked || saving}
                      onClick={() => {
                        if (isDirty && !window.confirm('Закрыть настройки без сохранения и перейти к выбору шейдеров?')) return;
                        onOpenShaders();
                      }}>
                      Выбрать шейдеры
                    </button>
                  </div>
                ))}
                {!changedPreset && !pendingPreset && status && ((graphicsPreset === 'shaders') !== Boolean(status.activeShader)) && (
                  <p className="break-words text-xs text-amber-200">
                    {status.activeShader ? 'В Iris включён ' + status.activeShader : 'В Iris шейдеры выключены.'} Выберите режим заново для синхронизации.
                  </p>
                )}
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input type="checkbox" role="switch" checked={graphicsAuto} disabled={locked || saving}
                    onChange={e => setGraphicsAuto(e.target.checked)} className="settings-switch shrink-0 mt-0.5" />
                  <span className="text-[13px] text-zinc-200">Автоподбор по FPS
                    <span className="block text-xs text-zinc-400">
                      {graphicsAuto && status && !pendingPreset
                        ? status.decision.reason + (status.decision.shouldApply && status.decision.preset !== graphicsPreset
                          ? ' При запуске — «' + GRAPHICS[status.decision.preset].label + '».' : '')
                        : 'Меняет режим и память перед запуском по замерам в игре.'}
                    </span>
                  </span>
                </label>
                {graphicsAuto && !changedPreset && !pendingPreset && status?.lastAdjustment && (
                  <p className="text-xs text-[#95dbaa] break-words">{status.lastAdjustment}</p>
                )}
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input type="checkbox" role="switch" checked={createOptimized} disabled={locked || saving}
                    onChange={e => setCreateOptimized(e.target.checked)} className="settings-switch shrink-0 mt-0.5" />
                  <span className="text-[13px] text-zinc-200">Оптимизация баз Create
                    <span className="block text-xs text-zinc-400">Меньше частиц вентиляторов, фильтры видны вблизи, проще освещение.</span>
                  </span>
                </label>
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
                  onChange={(e) => { setRamMb(Number(e.target.value)); setGraphicsAuto(false); }}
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

                <label className="flex items-center cursor-pointer text-zinc-200">
                  <input type="checkbox" role="switch" className="settings-switch shrink-0"
                    checked={reduceEffects} onChange={e => setReduceEffects(e.target.checked)}/>
                  <span>Снизить нагрузку на главной
                    <span className="block text-xs text-zinc-400">Статичный фон без снега и видео. Персонаж реагирует на нажатия, забег остаётся доступен.</span>
                  </span>
                </label>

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
              </>
          )}
          {section === 'Запуск' && (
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
              {seasons && seasons.length > 1 && (
                <label className="flex gap-4 items-center text-sm">Сезон
                  <select className="flex-1 py-2 px-3" disabled={saving || locked || isDirty}
                    value={settings.selectedProfileId} onChange={e => { onSelectSeason?.(e.target.value); onClose(); }}>
                    {seasons.map(s => <option key={s.profileId} value={s.profileId}>{s.displayName} · {s.minecraft}</option>)}
                  </select>
                </label>
              )}
              {/* Technical Pack & Server Details */}
              <div className="bg-white/[0.03] px-3.5 py-2.5 space-y-1.5 border-l-2 border-[#dfaa4c]/70">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#e9c473] truncate">
                    <Server className="w-3.5 h-3.5" />
                    {technicalInfo.profileName}
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyIp}
                    className="mc-btn-matte max-w-[68%] break-all px-2.5 py-1 text-xs font-mono text-zinc-200 hover:text-white flex items-center gap-1.5"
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
                      <span className="text-[#64bd86]">Установлена v{technicalInfo.installedVersion}</span>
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
        <div className="settings-footer">
          {discard && isDirty && <span role="alert" className="text-xs text-amber-200 mr-auto">Закрыть без сохранения?</span>}
          {discard && isDirty && <button type="button" className="mc-btn-danger px-3 py-2 text-xs"
            disabled={saving} onClick={onClose}>Не сохранять</button>}
          <button
            type="button"
            disabled={saving}
            onClick={() => { if (discard) setDiscard(false); else onClose(); }}
            className="mc-btn-matte px-4 py-2 text-[13px] font-semibold text-zinc-200"
          >
            {discard && isDirty ? 'Назад' : isDirty ? 'Отмена' : 'Закрыть'}
          </button>
          {isDirty && <button
            type="button"
            disabled={saving || needsShader || (locked && Boolean(pendingPreset || createChanged || autoChanged))}
            onClick={handleSave}
            className="mc-btn-play px-5 py-2 text-[13px] font-bold text-white"
          >
            {saving ? 'Сохранение…' : 'Сохранить'}
          </button>}
        </div>
      </div>
    </div>
  );
};
