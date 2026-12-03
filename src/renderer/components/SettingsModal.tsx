import React, { useState } from 'react';
import { X, Cpu, Globe, Wrench, FileArchive, FolderOpen } from 'lucide-react';
import type { LauncherSettings, MirrorMode } from '../../shared/types';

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

  if (!open) return null;

  const maxRamMb = Math.max(4096, Math.floor((totalRamMb - 1536) / 512) * 512);
  const ramGb = (ramMb / 1024).toFixed(1);

  const handleSave = async () => {
    setSaving(true);
    const feedBaseUrls = feedText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    await onSave({
      ramMb,
      mirrorMode,
      closeOnLaunch,
      verifyBeforeLaunch,
      customJvmArgs: customJvmArgs.trim(),
      feedBaseUrls: feedBaseUrls.length > 0 ? feedBaseUrls : settings.feedBaseUrls,
    });
    setSaving(false);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
      <div className="mc-panel w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 relative">
        <button
          onClick={onClose}
          className="absolute right-4 top-4 text-zinc-400 hover:text-white transition"
          aria-label="Закрыть"
        >
          <X className="w-5 h-5" />
        </button>

        <h2 className="text-lg font-extrabold uppercase tracking-wider text-white mb-5">
          Настройки лаунчера
        </h2>

        <div className="space-y-5">
          {/* RAM Slider */}
          <div className="p-4 bg-[#121712] border border-[#283528]">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <Cpu className="w-4 h-4 text-emerald-400" />
                Оперативная память (RAM)
              </div>
              <span className="font-mono text-sm font-bold text-emerald-300">{ramGb} ГБ</span>
            </div>
            <input
              type="range"
              min={2048}
              max={Math.max(4096, maxRamMb)}
              step={512}
              value={ramMb}
              onChange={(e) => setRamMb(Number(e.target.value))}
              className="w-full accent-[#3c9e35] cursor-pointer"
            />
            <div className="flex justify-between text-[11px] text-zinc-400 mt-1">
              <span>2 ГБ</span>
              <span className="text-emerald-400/90">
                Рекомендуется: {(recommendedRamMb / 1024).toFixed(0)} ГБ
              </span>
              <span>{(Math.max(4096, maxRamMb) / 1024).toFixed(1)} ГБ</span>
            </div>
          </div>

          {/* Mirror selector */}
          <div className="p-4 bg-[#121712] border border-[#283528]">
            <div className="flex items-center gap-2 text-sm font-bold text-white mb-2.5">
              <Globe className="w-4 h-4 text-emerald-400" />
              Зеркала загрузки (РФ / Китай)
            </div>
            <div className="grid grid-cols-3 gap-2">
              {MIRROR_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMirrorMode(opt.id)}
                  className={`p-2.5 text-left border-2 transition ${
                    mirrorMode === opt.id
                      ? 'bg-[#0e4b11]/70 border-[#4bd442] text-white'
                      : 'bg-[#171e17] border-[#263226] text-zinc-300 hover:border-[#3b4e3b]'
                  }`}
                >
                  <div className="text-xs font-bold">{opt.label}</div>
                  <div className="text-[10px] text-zinc-400 mt-0.5 leading-snug">{opt.hint}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Checkboxes */}
          <div className="space-y-2.5 px-1">
            <label className="flex items-center gap-2.5 text-sm text-zinc-200 cursor-pointer">
              <input
                type="checkbox"
                checked={closeOnLaunch}
                onChange={(e) => setCloseOnLaunch(e.target.checked)}
                className="accent-[#3c9e35] w-4 h-4"
              />
              Сворачивать лаунчер после открытия окна Minecraft
            </label>
            <label className="flex items-center gap-2.5 text-sm text-zinc-200 cursor-pointer">
              <input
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
              className="mc-btn-stone py-2 px-3 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
            >
              <FolderOpen className="w-3.5 h-3.5 text-emerald-400" />
              Папка игры
            </button>
            <button
              type="button"
              onClick={async () => {
                onClose();
                await onRepair();
              }}
              className="mc-btn-stone py-2 px-3 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
            >
              <Wrench className="w-3.5 h-3.5 text-amber-400" />
              Починить сборку
            </button>
            <button
              type="button"
              onClick={onExportDiagnostics}
              className="mc-btn-stone py-2 px-3 text-xs font-semibold text-zinc-200 flex items-center justify-center gap-1.5"
            >
              <FileArchive className="w-3.5 h-3.5 text-sky-400" />
              Логи (.zip)
            </button>
          </div>

          {/* Collapsible advanced */}
          <div>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="text-xs text-zinc-400 hover:text-zinc-200 underline"
            >
              {showAdvanced ? 'Скрыть расширенные параметры' : 'Расширенные параметры (JVM и зеркала фида)'}
            </button>

            {showAdvanced && (
              <div className="mt-3 space-y-3 p-3.5 bg-[#101510] border border-[#243024]">
                <div>
                  <label className="block text-xs font-semibold text-zinc-300 mb-1">
                    Дополнительные аргументы JVM
                  </label>
                  <input
                    type="text"
                    value={customJvmArgs}
                    onChange={(e) => setCustomJvmArgs(e.target.value)}
                    placeholder="Например: -XX:+UseG1GC"
                    className="w-full bg-[#0b0f0b] border border-[#2b382b] px-3 py-1.5 text-xs font-mono text-white outline-none focus:border-[#4bd442]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-zinc-300 mb-1">
                    URL-адреса канала обновлений (по одному в строке)
                  </label>
                  <textarea
                    rows={3}
                    value={feedText}
                    onChange={(e) => setFeedText(e.target.value)}
                    className="w-full bg-[#0b0f0b] border border-[#2b382b] px-3 py-1.5 text-xs font-mono text-zinc-200 outline-none focus:border-[#4bd442]"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="mt-6 flex justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="mc-btn-stone px-4 py-2 text-xs font-bold uppercase tracking-wider text-zinc-300"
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
