import React, { useRef, useState } from 'react';
import { X, Cpu, Globe, Wrench, FileArchive, FolderOpen, Server, Copy, Check, AlertTriangle, Camera } from 'lucide-react';
import type { LauncherSettings, MirrorMode } from '../../shared/types';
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
  technicalInfo: SettingsTechnicalInfo;
  onSave: (patch: Partial<LauncherSettings>) => Promise<void>;
  onRepair: () => Promise<void>;
  onExportDiagnostics: () => Promise<void>;
  canOpenInstanceFolder: boolean;
  onOpenFolder: () => void;
  onOpenScreenshots: () => void;
}

const MIRROR_OPTIONS: Array<{ id: MirrorMode; label: string; hint: string }> = [
  { id: 'auto', label: 'Авто', hint: 'Умный выбор + резерв BMCLAPI' },
  { id: 'china', label: 'Китай (BMCLAPI)', hint: 'Ускорение из Китая / Шэньчжэня' },
  { id: 'official', label: 'Официальные', hint: 'Mojang / NeoForge / Modrinth напрямую' },
];

export const SettingsModal: React.FC<Props> = ({
  open,
  onClose,
  settings,
  totalRamMb,
  recommendedRamMb,
  technicalInfo,
  onSave,
  onRepair,
  onExportDiagnostics,
  canOpenInstanceFolder,
  onOpenFolder,
  onOpenScreenshots,
}) => {
  const maxRamMb = Math.max(4096, Math.floor((totalRamMb - 2048) / 1024) * 1024);
  const initialSnappedRam = Math.min(maxRamMb, Math.max(2048, Math.round(settings.ramMb / 1024) * 1024));

  const [ramMb, setRamMb] = useState(initialSnappedRam);
  const [mirrorMode, setMirrorMode] = useState<MirrorMode>(settings.mirrorMode);
  const [closeOnLaunch, setCloseOnLaunch] = useState(settings.closeOnLaunch);
  const [customJvmArgs, setCustomJvmArgs] = useState(settings.customJvmArgs);
  const [feedText, setFeedText] = useState(settings.feedBaseUrls.join('\n'));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copiedIp, setCopiedIp] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogA11y(open, onClose, dialogRef);

  if (!open) return null;

  const clampedRamMb = Math.min(ramMb, maxRamMb);
  const ramGb = Math.round(clampedRamMb / 1024);
  const recommendedGb = Math.round(recommendedRamMb / 1024);
  const maxRamGb = Math.round(maxRamMb / 1024);
  const ramTooHigh = clampedRamMb > 8192;

  const isDirty =
    clampedRamMb !== initialSnappedRam ||
    mirrorMode !== settings.mirrorMode ||
    closeOnLaunch !== settings.closeOnLaunch ||
    customJvmArgs.trim() !== settings.customJvmArgs ||
    feedText.trim() !== settings.feedBaseUrls.join('\n').trim();

  const buildPatch = (): Partial<LauncherSettings> => {
    const feedBaseUrls = feedText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      ramMb: clampedRamMb,
      mirrorMode,
      closeOnLaunch,
      verifyBeforeLaunch: true,
      customJvmArgs: customJvmArgs.trim(),
      feedBaseUrls: feedBaseUrls.length > 0 ? feedBaseUrls : settings.feedBaseUrls,
    };
  };

  const handleSave = async () => {
    setSaving(true);
    await onSave(buildPatch());
    setSaving(false);
    onClose();
  };

  const handleRepairClick = async () => {
    if (isDirty) {
      setSaving(true);
      await onSave(buildPatch());
      setSaving(false);
    }
    onClose();
    await onRepair();
  };

  const handleCopyIp = async () => {
    await navigator.clipboard.writeText(`${technicalInfo.serverHost}:${technicalInfo.serverPort}`);
    setCopiedIp(true);
    setTimeout(() => setCopiedIp(false), 1800);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/72 backdrop-blur-xs p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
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
            onClick={onClose}
            className="text-zinc-400 hover:text-white transition p-1"
            aria-label="Закрыть"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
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
              <span>Java {technicalInfo.javaMajor}</span>
              {technicalInfo.modCount !== null && (
                <>
                  <span className="text-zinc-600">·</span>
                  <span>{technicalInfo.modCount} модов</span>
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

          {/* RAM Slider (1 GB steps + amber > 8 GB warning zone) */}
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
              onChange={(e) => setRamMb(Number(e.target.value))}
              className={`w-full cursor-pointer ${ramTooHigh ? 'accent-amber-400' : 'accent-[#38945d]'}`}
            />
            <div className="flex justify-between text-[11px] text-zinc-400">
              <span>2 ГБ</span>
              <span className="text-[#64bd86]">
                {recommendedRamMb <= maxRamMb
                  ? `Оптимально: ${recommendedGb}–8 ГБ`
                  : `Рекомендуется ${recommendedGb} ГБ (макс. на ПК: ${maxRamGb} ГБ)`}
              </span>
              <span>{maxRamGb} ГБ</span>
            </div>
            {ramTooHigh && (
              <div className="flex items-start gap-2 bg-amber-950/55 border-l-2 border-amber-400 px-3 py-2 text-xs text-amber-200">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Больше 8 ГБ в Minecraft обычно только вредит (микрофризы из-за длинных пауз памяти). Оптимально: 6–8 ГБ.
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
            <div role="radiogroup" aria-labelledby="settings-mirror-label" className="grid grid-cols-3 gap-2">
              {MIRROR_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={mirrorMode === opt.id}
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

          {/* Single Player-Relevant Checkbox (SHA-256 verification is always on) */}
          <label htmlFor="settings-close-launch" className="flex items-center gap-2.5 text-sm text-zinc-200 cursor-pointer">
            <input
              id="settings-close-launch"
              type="checkbox"
              checked={closeOnLaunch}
              onChange={(e) => setCloseOnLaunch(e.target.checked)}
              className="accent-[#38945d] w-4 h-4"
            />
            Сворачивать лаунчер после открытия окна Minecraft
          </label>

          {/* Maintenance actions */}
          <div className="grid grid-cols-3 gap-2">
            {canOpenInstanceFolder ? (
              <button
                type="button"
                onClick={onOpenFolder}
                className="mc-btn-matte py-2 px-3 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5 text-zinc-300" />
                Папка игры
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenScreenshots}
                className="mc-btn-matte py-2 px-3 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
              >
                <Camera className="w-3.5 h-3.5 text-zinc-300" />
                Скриншоты
              </button>
            )}
            <button
              type="button"
              onClick={handleRepairClick}
              title={isDirty ? 'Сохранить настройки и проверить целостность сборки' : 'Проверить и восстановить файлы сборки'}
              className="mc-btn-matte py-2 px-3 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
            >
              <Wrench className="w-3.5 h-3.5 text-[#64bd86]" />
              {isDirty ? 'Сохранить и починить' : 'Починить сборку'}
            </button>
            <button
              type="button"
              onClick={onExportDiagnostics}
              className="mc-btn-matte py-2 px-3 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
            >
              <FileArchive className="w-3.5 h-3.5 text-zinc-300" />
              Диагностика ZIP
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
                    onChange={(e) => setCustomJvmArgs(e.target.value)}
                    placeholder="Например: -XX:+UseG1GC"
                    className="w-full bg-[#0c0f0e] border border-white/[0.15] focus:border-[#64bd86] px-3 py-1.5 text-xs font-mono text-white placeholder:text-zinc-500"
                  />
                </div>
                <div>
                  <label htmlFor="settings-feed-urls" className="block text-xs font-semibold text-zinc-200 mb-1">
                    Адреса сервера обновлений (по одному в строке)
                  </label>
                  <textarea
                    id="settings-feed-urls"
                    rows={3}
                    value={feedText}
                    onChange={(e) => setFeedText(e.target.value)}
                    className="w-full bg-[#0c0f0e] border border-white/[0.15] focus:border-[#64bd86] px-3 py-1.5 text-xs font-mono text-zinc-100"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="px-6 py-3.5 border-t border-white/[0.08] bg-[#111514] flex justify-end gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="mc-btn-matte px-4 py-2 text-xs font-semibold text-zinc-200"
          >
            Отмена
          </button>
          <button
            type="button"
            disabled={saving}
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
