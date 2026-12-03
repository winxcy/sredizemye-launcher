import React, { useRef, useState } from 'react';
import { X, Cpu, Globe, Wrench, FileArchive, FolderOpen } from 'lucide-react';
import type { LauncherSettings, MirrorMode } from '../../shared/types';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface Props {
  open: boolean;
  onClose: () => void;
  settings: LauncherSettings;
  totalRamMb: number;
  recommendedRamMb: number;
  onSave: (patch: Partial<LauncherSettings>) => Promise<void>;
  onRepair: () => Promise<void>;
  onExportDiagnostics: () => Promise<void>;
  onOpenFolder: () => void;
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
  onSave,
  onRepair,
  onExportDiagnostics,
  onOpenFolder,
}) => {
  const [ramMb, setRamMb] = useState(settings.ramMb);
  const [mirrorMode, setMirrorMode] = useState<MirrorMode>(settings.mirrorMode);
  const [closeOnLaunch, setCloseOnLaunch] = useState(settings.closeOnLaunch);
  const [verifyBeforeLaunch, setVerifyBeforeLaunch] = useState(settings.verifyBeforeLaunch);
  const [customJvmArgs, setCustomJvmArgs] = useState(settings.customJvmArgs);
  const [feedText, setFeedText] = useState(settings.feedBaseUrls.join('\n'));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  useDialogA11y(open, onClose, dialogRef);

  if (!open) return null;

  const maxRamMb = Math.max(4096, Math.floor((totalRamMb - 1536) / 512) * 512);
  const clampedRamMb = Math.min(ramMb, maxRamMb);
  const ramGb = (clampedRamMb / 1024).toFixed(1);
  const recommendedGb = (recommendedRamMb / 1024).toFixed(0);
  const maxRamGb = (maxRamMb / 1024).toFixed(1);

  const isDirty =
    clampedRamMb !== settings.ramMb ||
    mirrorMode !== settings.mirrorMode ||
    closeOnLaunch !== settings.closeOnLaunch ||
    verifyBeforeLaunch !== settings.verifyBeforeLaunch ||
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
      verifyBeforeLaunch,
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
        aria-labelledby="settings-modal-title"
        tabIndex={-1}
        className="mc-panel w-full max-w-xl max-h-[90vh] flex flex-col relative"
      >
        {/* Fixed Header */}
        <div className="px-6 pt-5 pb-4 border-b border-[#243024] flex items-center justify-between shrink-0">
          <h2 id="settings-modal-title" className="text-lg font-extrabold uppercase tracking-wider text-white">
            Настройки лаунчера
          </h2>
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
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* RAM Slider */}
          <div className="p-4 bg-[#121712] border border-[#2b392b]">
            <div className="flex items-center justify-between mb-2">
              <label htmlFor="settings-ram" className="flex items-center gap-2 text-sm font-bold text-white">
                <Cpu className="w-4 h-4 text-emerald-400" />
                Оперативная память (RAM)
              </label>
              <span className="font-mono text-sm font-bold text-emerald-300">{ramGb} ГБ</span>
            </div>
            <input
              id="settings-ram"
              type="range"
              min={2048}
              max={maxRamMb}
              step={512}
              value={clampedRamMb}
              aria-valuetext={`${ramGb} ГБ`}
              onChange={(e) => setRamMb(Number(e.target.value))}
              className="w-full accent-[#3c9e35] cursor-pointer"
            />
            <div className="flex justify-between text-[11px] text-zinc-300 mt-1">
              <span>2 ГБ</span>
              <span className="text-emerald-300">
                {recommendedRamMb <= maxRamMb
                  ? `Рекомендуется: ${recommendedGb} ГБ`
                  : `Рекомендуется ${recommendedGb} ГБ (макс. на ПК: ${maxRamGb} ГБ)`}
              </span>
              <span>{maxRamGb} ГБ</span>
            </div>
          </div>

          {/* Mirror selector */}
          <div className="p-4 bg-[#121712] border border-[#2b392b]">
            <div id="settings-mirror-label" className="flex items-center gap-2 text-sm font-bold text-white mb-2.5">
              <Globe className="w-4 h-4 text-emerald-400" />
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
                  className={`p-2.5 text-left border-2 transition ${
                    mirrorMode === opt.id
                      ? 'bg-[#0e4b11]/70 border-[#4bd442] text-white'
                      : 'bg-[#171e17] border-[#2c3a2c] text-zinc-200 hover:border-[#425842]'
                  }`}
                >
                  <div className="text-xs font-bold">{opt.label}</div>
                  <div className="text-[11px] text-zinc-300 mt-0.5 leading-snug">{opt.hint}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Checkboxes */}
          <div className="space-y-2.5 px-1">
            <label htmlFor="settings-close-launch" className="flex items-center gap-2.5 text-sm text-zinc-200 cursor-pointer">
              <input
                id="settings-close-launch"
                type="checkbox"
                checked={closeOnLaunch}
                onChange={(e) => setCloseOnLaunch(e.target.checked)}
                className="accent-[#3c9e35] w-4 h-4"
              />
              Сворачивать лаунчер после открытия окна Minecraft
            </label>
            <label htmlFor="settings-verify-sha" className="flex items-center gap-2.5 text-sm text-zinc-200 cursor-pointer">
              <input
                id="settings-verify-sha"
                type="checkbox"
                checked={verifyBeforeLaunch}
                onChange={(e) => setVerifyBeforeLaunch(e.target.checked)}
                className="accent-[#3c9e35] w-4 h-4"
              />
              Проверять целостность модов по SHA-256 перед запуском
            </label>
          </div>

          {/* Maintenance actions */}
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={onOpenFolder}
              className="mc-btn-stone py-2 px-3 text-xs font-semibold text-zinc-100 flex items-center justify-center gap-1.5"
            >
              <FolderOpen className="w-3.5 h-3.5 text-emerald-400" />
              Папка игры
            </button>
            <button
              type="button"
              onClick={handleRepairClick}
              title={isDirty ? 'Сохранить настройки и проверить целостность сборки' : 'Проверить и восстановить файлы сборки'}
              className="mc-btn-stone py-2 px-3 text-xs font-semibold text-zinc-100 flex items-center justify-center gap-1.5"
            >
              <Wrench className="w-3.5 h-3.5 text-amber-400" />
              {isDirty ? 'Сохранить и починить' : 'Починить сборку'}
            </button>
            <button
              type="button"
              onClick={onExportDiagnostics}
              className="mc-btn-stone py-2 px-3 text-xs font-semibold text-zinc-100 flex items-center justify-center gap-1.5"
            >
              <FileArchive className="w-3.5 h-3.5 text-sky-400" />
              Диагностика ZIP
            </button>
          </div>

          {/* Collapsible advanced */}
          <div>
            <button
              type="button"
              aria-expanded={showAdvanced}
              onClick={() => setShowAdvanced((v) => !v)}
              className="text-xs text-zinc-300 hover:text-white underline"
            >
              {showAdvanced ? 'Скрыть расширенные параметры' : 'Расширенные параметры (JVM и адреса обновлений)'}
            </button>

            {showAdvanced && (
              <div className="mt-3 space-y-3 p-3.5 bg-[#101510] border border-[#2c3a2c]">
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
                    className="w-full bg-[#0b0f0b] border border-[#3c4f3c] focus:border-[#62cf55] px-3 py-1.5 text-xs font-mono text-white placeholder:text-zinc-500"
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
                    className="w-full bg-[#0b0f0b] border border-[#3c4f3c] focus:border-[#62cf55] px-3 py-1.5 text-xs font-mono text-zinc-100"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="px-6 py-4 border-t border-[#243024] bg-[#141a14] flex justify-end gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="mc-btn-stone px-4 py-2 text-xs font-bold uppercase tracking-wider text-zinc-200"
          >
            Отмена
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="mc-btn-play px-5 py-2 text-xs font-extrabold uppercase tracking-wider text-white"
          >
            {saving ? 'Сохранение…' : 'Сохранить'}
          </button>
        </div>
      </div>
    </div>
  );
};
