import React, { useEffect, useMemo, useState } from 'react';
import {
  Play,
  Settings,
  Terminal,
  Map as MapIcon,
  FolderOpen,
  RefreshCw,
  LogOut,
  LogIn,
  Palette,
  Copy,
  Check,
  Download,
  Square,
  X,
  Minus,
  Maximize2,
  Minimize2,
  AlertTriangle,
  WifiOff,
  Sparkles,
  Layers,
  ShieldCheck,
  Gamepad2,
} from 'lucide-react';
import type { AppBootstrapState, LaunchProgress, LogEntry } from '../shared/types';
import { DEFAULT_SERVER, ELY_BY } from '../shared/constants';
import logoImg from './assets/logo.png';
import heroBgImg from './assets/hero-bg.jpg';
import { SkinViewer3D } from './components/SkinViewer3D';
import { LoginModal } from './components/LoginModal';
import { SettingsModal } from './components/SettingsModal';
import { LogsDrawer } from './components/LogsDrawer';

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 МБ';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${(bytes / 1024).toFixed(0)} КБ`;
}

function formatLoaderLabel(type?: string, version?: string): string {
  if (!type || type === 'vanilla') return 'Vanilla';
  const pretty =
    type === 'neoforge' ? 'NeoForge' : type === 'fabric' ? 'Fabric' : type === 'forge' ? 'Forge' : type;
  return version ? `${pretty} ${version}` : pretty;
}

function pluralizeMods(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} мод`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} мода`;
  return `${count} модов`;
}

export const App: React.FC = () => {
  const [state, setState] = useState<AppBootstrapState | null>(null);
  const [progress, setProgress] = useState<LaunchProgress>({
    stage: 'idle',
    message: 'Готов к запуску',
    percent: 0,
  });
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginInitialUser, setLoginInitialUser] = useState('');
  const [loginInitialNotice, setLoginInitialNotice] = useState<string | null>(null);
  const [pendingPlayAfterLogin, setPendingPlayAfterLogin] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [copiedIp, setCopiedIp] = useState(false);
  const [refreshingSkin, setRefreshingSkin] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [pingingServer, setPingingServer] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [confirmKill, setConfirmKill] = useState(false);
  const [displacedExpanded, setDisplacedExpanded] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 4500);
  };

  useEffect(() => {
    const api = window.sredizemye;
    if (!api) return;

    api.getBootstrapState().then((st) => {
      setState(st);
      setProgress(st.progress);
    });
    api.getRecentLogs().then(setLogs);

    const offProg = api.onProgress((p) => setProgress(p));
    const offLog = api.onLog((entry) => {
      setLogs((prev) => {
        const next = [...prev, entry];
        return next.length > 500 ? next.slice(next.length - 500) : next;
      });
    });
    const offState = api.onStateChanged((st) => {
      setState(st);
      setProgress(st.progress);
      if (!st.isGameRunning) {
        setConfirmKill(false);
      }
    });

    return () => {
      offProg();
      offLog();
      offState();
    };
  }, []);

  const activeServer = state?.activeManifest?.server ?? DEFAULT_SERVER;
  const profiles = useMemo(() => state?.channel?.profiles ?? [], [state?.channel]);
  const isBusy =
    applyingUpdate ||
    (progress.stage !== 'idle' && progress.stage !== 'error' && progress.stage !== 'running');

  const openLoginDialog = (opts?: {
    continueToPlay?: boolean;
    username?: string;
    notice?: string | null;
  }) => {
    setPendingPlayAfterLogin(Boolean(opts?.continueToPlay));
    setLoginInitialUser(opts?.username ?? '');
    setLoginInitialNotice(opts?.notice ?? null);
    setLoginOpen(true);
  };

  const executePlay = async () => {
    const res = await window.sredizemye.play();
    if (res.sessionExpired) {
      openLoginDialog({
        continueToPlay: true,
        username: state?.account?.username ?? '',
        notice: res.error || 'Сессия Ely.by истекла — введите пароль заново.',
      });
      return;
    }
    if (!res.ok && !res.cancelled && res.error) {
      showToast(res.error);
    }
  };

  const handlePlayClick = async () => {
    if (!state || isBusy) return;
    if (!state.account) {
      openLoginDialog({ continueToPlay: true });
      return;
    }
    await executePlay();
  };

  const handleCopyIp = async () => {
    await navigator.clipboard.writeText(`${activeServer.host}:${activeServer.port}`);
    setCopiedIp(true);
    setTimeout(() => setCopiedIp(false), 1600);
  };

  const handleRefreshSkin = async () => {
    setRefreshingSkin(true);
    const res = await window.sredizemye.refreshSkin();
    setRefreshingSkin(false);
    if (res?.ok) {
      showToast('Скин обновлён с Ely.by');
    } else {
      showToast('Нет связи с Ely.by — показан сохранённый скин');
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdates(true);
    await window.sredizemye.checkForUpdates();
    await window.sredizemye.pingServer();
    setCheckingUpdates(false);
  };

  const handlePingRetry = async () => {
    setPingingServer(true);
    await window.sredizemye.pingServer();
    setPingingServer(false);
  };

  const handleExportDiagnostics = async () => {
    const res = await window.sredizemye.exportDiagnostics();
    if (res.ok) {
      showToast('Архив диагностики сохранён');
    } else if (res.error) {
      showToast(res.error);
    }
  };

  const handleApplyLauncherUpdate = async () => {
    if (applyingUpdate || isBusy || state?.isGameRunning) return;
    setApplyingUpdate(true);
    try {
      const res = await window.sredizemye.applyLauncherUpdate();
      if (res.message) showToast(res.message);
      if (res.error) showToast(res.error);
    } finally {
      setApplyingUpdate(false);
    }
  };

  const handleToggleMaximize = async () => {
    const next = await window.sredizemye.windowToggleMaximize();
    setIsMaximized(Boolean(next));
  };

  if (!state) {
    return (
      <div className="h-screen w-screen bg-[#111611] flex flex-col items-center justify-center gap-4">
        <img src={logoImg} alt="СРЕДИЗЕМЬЕ" className="w-16 h-16 border-2 border-[#3c9e35]" />
        <div className="mc-title text-xl text-white">СРЕДИЗЕМЬЕ</div>
        <div className="text-xs text-zinc-300">Загрузка лаунчера…</div>
      </div>
    );
  }

  const manifest = state.activeManifest;
  const modCount = manifest ? manifest.files.filter((f) => f.path.startsWith('mods/')).length : null;
  const ping = state.serverPing;
  const diff = state.updateDiff;
  const isMac = state.platform === 'darwin';
  const heroBg = manifest?.backgroundUrl || heroBgImg;
  const operationsLocked = isBusy || state.isGameRunning;
  const hasPackUpdate = Boolean(diff?.available && state.installedSequence > 0);
  const showProgressBar = progress.stage !== 'idle' || progress.percent > 0;

  const primaryCtaLabel = isBusy
    ? 'Подготовка…'
    : !state.account
      ? 'Войти и играть'
      : hasPackUpdate
        ? 'Обновить и играть'
        : !state.installedVersion
          ? 'Скачать и играть'
          : 'Играть';

  const idleStatusText =
    progress.stage === 'idle' && progress.message === 'Готов к запуску'
      ? !state.account
        ? 'Войдите в Ely.by, чтобы запустить игру'
        : !state.installedVersion && !manifest
          ? 'Для первой установки нужен интернет'
          : !state.installedVersion
            ? 'Сборка готова к первой загрузке'
            : hasPackUpdate
              ? `Доступно обновление сборки v${diff!.latestVersion}`
              : 'Готов к запуску'
      : progress.message;

  const progressPercent =
    progress.stage === 'running' ? 100 : progress.percent > 0 ? Math.min(100, progress.percent) : 0;

  return (
    <div className="h-screen w-screen flex flex-col bg-[#111611] text-[#eef4ee] overflow-hidden border border-[#243024]">
      {/* Custom Frameless Minecraft Titlebar */}
      <header
        className={`drag-region h-10 bg-[#0d120d] border-b-2 border-[#232f23] flex items-center justify-between px-3 shrink-0 ${
          isMac ? 'pl-20' : ''
        }`}
      >
        <div className="flex items-center gap-2.5">
          <img
            src={logoImg}
            alt="Логотип СРЕДИЗЕМЬЕ"
            className="w-5 h-5 border border-[#3c9e35] object-cover"
          />
          <span className="font-black text-xs tracking-[0.2em] uppercase text-white">
            СРЕДИЗЕМЬЕ
          </span>
          <span className="text-[10px] font-mono px-1.5 py-0.5 bg-[#192319] border border-[#2a392a] text-emerald-300">
            v{state.appVersion}
          </span>
        </div>

        <div className="no-drag flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleCheckUpdates}
            disabled={checkingUpdates || isBusy}
            title="Проверить обновления сборки и статус сервера"
            aria-label="Проверить обновления"
            className="p-1.5 text-zinc-300 hover:text-emerald-300 hover:bg-[#1a241a] disabled:opacity-50 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setLogsOpen(true)}
            title="Консоль и логи"
            aria-label="Консоль и логи"
            className="p-1.5 text-zinc-300 hover:text-white hover:bg-[#1a241a] transition"
          >
            <Terminal className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            title="Настройки"
            aria-label="Настройки"
            className="p-1.5 text-zinc-300 hover:text-white hover:bg-[#1a241a] transition"
          >
            <Settings className="w-3.5 h-3.5" />
          </button>

          {!isMac && (
            <>
              <div className="w-px h-4 bg-[#263226] mx-1" />
              <button
                type="button"
                onClick={() => window.sredizemye.windowMinimize()}
                className="p-1.5 text-zinc-300 hover:text-white hover:bg-[#1f291f] transition"
                aria-label="Свернуть"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleToggleMaximize}
                className="p-1.5 text-zinc-300 hover:text-white hover:bg-[#1f291f] transition"
                aria-label={isMaximized ? 'Восстановить размер окна' : 'Развернуть окно'}
              >
                {isMaximized ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => window.sredizemye.windowClose()}
                className="p-1.5 text-zinc-300 hover:text-white hover:bg-red-800/80 transition"
                aria-label="Закрыть"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex-1 flex min-h-0">
        {/* Left Sidebar — Account, 3D Skin, Profiles, Quick Actions */}
        <aside className="w-64 bg-[#141a14] border-r-2 border-[#253225] flex flex-col justify-between p-3.5 shrink-0 overflow-y-auto">
          <div className="space-y-4">
            {/* Account + 3D Skin Card */}
            <div className="bg-[#101510] border-2 border-[#253325] p-3">
              <div className="bg-[radial-gradient(circle_at_center,_rgba(28,107,32,0.28)_0%,_rgba(12,16,12,0.95)_75%)] border border-[#223022] mb-2.5 flex justify-center">
                <SkinViewer3D
                  skinDataUrl={state.account?.skinDataUrl}
                  capeDataUrl={state.account?.capeDataUrl}
                  model={state.account?.skinModel ?? 'classic'}
                  width={184}
                  height={178}
                />
              </div>

              {state.account ? (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-white truncate">
                        {state.account.username}
                      </div>
                      <div className="flex items-center gap-1 text-[11px] text-emerald-300 font-semibold">
                        <ShieldCheck className="w-3 h-3 shrink-0" />
                        {state.account.type === 'ely' ? 'Аккаунт Ely.by' : 'Оффлайн-профиль'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => window.sredizemye.logout()}
                      disabled={operationsLocked}
                      title={
                        operationsLocked
                          ? 'Дождитесь завершения загрузки или закройте игру'
                          : 'Выйти из аккаунта'
                      }
                      aria-label="Выйти из аккаунта"
                      className="p-1.5 text-zinc-300 hover:text-red-300 hover:bg-[#1e261e] border border-transparent hover:border-red-900/60 disabled:opacity-40 transition"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => window.sredizemye.openExternal(ELY_BY.skinsPageUrl)}
                      className="mc-btn-stone flex-1 py-1.5 px-2.5 text-[11px] font-bold text-zinc-100 flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <Palette className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      Сменить скин
                    </button>
                    <button
                      type="button"
                      onClick={handleRefreshSkin}
                      disabled={refreshingSkin}
                      title="Обновить скин с Ely.by"
                      aria-label="Обновить скин с Ely.by"
                      className="mc-btn-stone py-1.5 px-2.5 text-zinc-100 flex items-center justify-center shrink-0"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 text-emerald-400 ${refreshingSkin ? 'animate-spin' : ''}`}
                      />
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => openLoginDialog({ continueToPlay: false })}
                  className="mc-btn-stone w-full py-2 text-xs font-extrabold uppercase tracking-wider text-emerald-200 border-[#3c9e35] flex items-center justify-center gap-1.5"
                >
                  <LogIn className="w-3.5 h-3.5 text-emerald-400" />
                  Войти через Ely.by
                </button>
              )}
            </div>

            {/* Profile / Season Switcher */}
            <div>
              <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-zinc-300 mb-2 px-1">
                <Layers className="w-3 h-3 text-emerald-400" />
                {profiles.length > 1 ? 'Сборки и сезоны' : 'Активная сборка'}
              </div>

              <div className="space-y-1.5">
                {profiles.length > 0 ? (
                  profiles.map((prof) => {
                    const selected =
                      (manifest?.profileId ?? state.settings.selectedProfileId) === prof.profileId;
                    return (
                      <button
                        key={prof.profileId}
                        type="button"
                        disabled={operationsLocked && !selected}
                        title={
                          operationsLocked && !selected
                            ? 'Переключение сборки недоступно во время загрузки или игры'
                            : undefined
                        }
                        onClick={() => {
                          if (!operationsLocked && !selected) {
                            window.sredizemye.selectProfile(prof.profileId);
                          }
                        }}
                        className={`w-full text-left p-2.5 border-2 transition ${
                          selected
                            ? 'bg-[#0e4b11]/55 border-[#4bd442] text-white'
                            : operationsLocked
                              ? 'bg-[#101510] border-[#222d22] text-zinc-500 cursor-not-allowed opacity-60'
                              : 'bg-[#101510] border-[#263326] text-zinc-200 hover:border-[#3c523c]'
                        }`}
                      >
                        <div className="text-xs font-extrabold truncate">{prof.displayName}</div>
                        <div className="text-[10px] text-zinc-300 mt-0.5 font-mono">
                          MC {prof.minecraft} · {formatLoaderLabel(prof.loader.type, prof.loader.version)}
                        </div>
                      </button>
                    );
                  })
                ) : (
                  <div className="p-2.5 border-2 bg-[#0e4b11]/50 border-[#3c9e35]">
                    <div className="text-xs font-extrabold text-white">Create: Aeronautics</div>
                    <div className="text-[10px] text-zinc-200 mt-0.5 font-mono">
                      MC 1.21.1 · NeoForge 21.1.268
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Sidebar Bottom Utilities */}
          <div className="space-y-1.5 pt-3 border-t border-[#222d22] mt-4">
            {activeServer.bluemapUrl && (
              <button
                type="button"
                onClick={() => window.sredizemye.openExternal(activeServer.bluemapUrl!)}
                className="mc-btn-stone w-full py-2 px-3 text-xs font-bold text-zinc-100 flex items-center gap-2"
              >
                <MapIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                3D-карта мира (BlueMap)
              </button>
            )}
            <button
              type="button"
              onClick={() => window.sredizemye.openInstanceFolder()}
              className="mc-btn-stone w-full py-2 px-3 text-xs font-bold text-zinc-200 flex items-center gap-2"
            >
              <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              Папка сборки
            </button>
          </div>
        </aside>

        {/* Right Hero Canvas & Action Dock */}
        <main className="flex-1 flex flex-col min-w-0 relative">
          {/* Voxel Hero Backdrop */}
          <div className="flex-1 relative overflow-hidden">
            <img
              src={heroBg}
              alt="Средиземье — фон"
              className="absolute inset-0 w-full h-full object-cover object-center scale-[1.01]"
            />
            {/* Multi-layer directional dark pine vignette for crisp readability */}
            <div className="absolute inset-0 bg-gradient-to-r from-[#0c120c]/92 via-[#0e150e]/55 to-[#0c120c]/30" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#111611] via-transparent to-[#0c120c]/60" />

            {/* Foreground Content */}
            <div className="relative z-10 h-full flex flex-col justify-between p-6 overflow-y-auto">
              {/* Top Notification Banners (compact & non-overlapping) */}
              <div className="space-y-2 max-w-2xl">
                {state.launcherUpdate?.available && (
                  <div className="bg-[#0e4b11]/95 border-2 border-[#62cf55] px-3.5 py-2 flex items-center justify-between gap-3 shadow-lg">
                    <div className="flex items-center gap-2 text-xs text-white">
                      <Download className="w-4 h-4 text-[#8ef081] shrink-0" />
                      <span>
                        Доступно обновление лаунчера <strong>v{state.launcherUpdate.latestVersion}</strong>
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={operationsLocked || applyingUpdate}
                      title={
                        operationsLocked
                          ? 'Можно установить после завершения текущей загрузки или закрытия игры'
                          : undefined
                      }
                      onClick={handleApplyLauncherUpdate}
                      className="mc-btn-play px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider text-white shrink-0"
                    >
                      {applyingUpdate
                        ? 'Загрузка…'
                        : operationsLocked
                          ? 'После загрузки'
                          : 'Установить'}
                    </button>
                  </div>
                )}

                {hasPackUpdate && !isBusy && (
                  <div className="bg-[#292111]/95 border-2 border-[#e5a93c] px-3.5 py-2 flex items-center gap-2.5 text-xs text-amber-100 shadow-lg">
                    <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                    <div>
                      <strong>Обновление сборки v{diff!.latestVersion}</strong>:{' '}
                      {diff!.minecraftChanged && `MC ${manifest?.minecraft} · `}
                      {diff!.loaderChanged &&
                        `${formatLoaderLabel(manifest?.loader.type, manifest?.loader.version)} · `}
                      {diff!.addedMods.length > 0 && `+${diff!.addedMods.length} мод. `}
                      {diff!.updatedMods.length > 0 && `обновлено ${diff!.updatedMods.length} `}
                      {diff!.removedMods.length > 0 && `удалено ${diff!.removedMods.length} `}
                      — установится при нажатии «Обновить и играть».
                    </div>
                  </div>
                )}

                {state.offlineModeBanner && (
                  <div className="bg-[#1b221b]/95 border border-[#425442] px-3 py-1.5 flex items-center justify-between gap-2 text-xs text-zinc-200">
                    <div className="flex items-center gap-2 min-w-0">
                      <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span>{state.offlineModeBanner}</span>
                    </div>
                    <button
                      type="button"
                      onClick={handleCheckUpdates}
                      disabled={checkingUpdates || isBusy}
                      className="text-[11px] font-bold text-emerald-300 hover:text-emerald-200 underline shrink-0"
                    >
                      Проверить снова
                    </button>
                  </div>
                )}

                {state.displacedMods.length > 0 && (
                  <div className="bg-amber-950/88 border border-amber-600/80 px-3 py-1.5 text-xs text-amber-100">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span className="truncate">
                          {state.displacedMods.length === 1
                            ? `Перемещён сторонний мод в папку mods-disabled/: ${state.displacedMods[0]}`
                            : `Перемещено сторонних модов в mods-disabled/: ${state.displacedMods.length}`}
                        </span>
                      </div>
                      {state.displacedMods.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setDisplacedExpanded((v) => !v)}
                          aria-expanded={displacedExpanded}
                          className="text-[11px] font-bold text-amber-300 hover:text-amber-100 underline shrink-0"
                        >
                          {displacedExpanded ? 'Скрыть' : 'Подробнее'}
                        </button>
                      )}
                    </div>
                    {displacedExpanded && state.displacedMods.length > 1 && (
                      <div className="mt-1.5 pt-1.5 border-t border-amber-800/70 font-mono text-[11px] text-amber-200/90">
                        {state.displacedMods.join(', ')}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Center Hero Title & Live Server Card */}
              <div className="my-auto py-4 max-w-xl space-y-5">
                <div className="flex items-center gap-4">
                  <img
                    src={logoImg}
                    alt="СРЕДИЗЕМЬЕ"
                    className="w-16 h-16 border-2 border-[#4bd442] shadow-[0_6px_20px_rgba(14,75,17,0.75)] shrink-0"
                  />
                  <div>
                    <h1 className="mc-title text-4xl text-white leading-none">СРЕДИЗЕМЬЕ</h1>
                    <p className="text-sm text-emerald-200/95 font-semibold mt-1.5">
                      {manifest?.subtitle || 'Дирижабли, заводы Create, 3D-карта и голосовой чат'}
                    </p>
                  </div>
                </div>

                {/* Spec Badges */}
                <div className="flex flex-wrap gap-2 text-[11px] font-mono font-bold">
                  <span className="px-2.5 py-1 bg-[#0f160f]/90 border border-[#334933] text-emerald-300">
                    Minecraft {manifest?.minecraft ?? '1.21.1'}
                  </span>
                  <span className="px-2.5 py-1 bg-[#0f160f]/90 border border-[#334933] text-zinc-100">
                    {formatLoaderLabel(manifest?.loader.type ?? 'neoforge', manifest?.loader.version ?? '21.1.268')}
                  </span>
                  <span className="px-2.5 py-1 bg-[#0f160f]/90 border border-[#334933] text-zinc-100">
                    Java {manifest?.javaMajor ?? 21}
                  </span>
                  {modCount !== null && (
                    <span className="px-2.5 py-1 bg-[#0f160f]/90 border border-[#334933] text-amber-300">
                      {pluralizeMods(modCount)}
                    </span>
                  )}
                </div>

                {/* Live Server Status Card */}
                <div className="mc-panel p-4 max-w-md space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-3 h-3 rounded-none border border-black shrink-0 ${
                          ping?.online
                            ? 'bg-[#4bd442] shadow-[0_0_10px_#4bd442]'
                            : 'bg-zinc-500'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold uppercase tracking-wider text-white">
                          {ping?.online ? 'Сервер онлайн' : 'Сервер недоступен'}
                        </div>
                        {ping?.online ? (
                          <div className="text-xs text-zinc-200 mt-0.5 flex items-center gap-1.5">
                            <span>
                              Игроков:{' '}
                              <strong className="text-emerald-300 font-extrabold">
                                {ping.playersOnline} / {ping.playersMax}
                              </strong>
                            </span>
                            {ping.latencyMs !== undefined && (
                              <span className="text-zinc-400">· {ping.latencyMs} мс</span>
                            )}
                          </div>
                        ) : (
                          <div className="text-xs text-zinc-300 mt-0.5 space-y-0.5">
                            <div>{ping?.error || 'Проверка доступности…'}</div>
                            <button
                              type="button"
                              onClick={handlePingRetry}
                              disabled={pingingServer}
                              className="text-[11px] font-semibold text-emerald-300 hover:text-emerald-200 underline"
                            >
                              {pingingServer ? 'Проверка…' : 'Проверить снова'}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleCopyIp}
                      className="mc-btn-stone px-2.5 py-1.5 text-[11px] font-mono text-zinc-300 hover:text-white flex items-center gap-1.5 shrink-0"
                      title="Скопировать адрес сервера"
                    >
                      {copiedIp ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-zinc-400" />
                      )}
                      {activeServer.host}:{activeServer.port}
                    </button>
                  </div>

                  {manifest?.announcement && (
                    <div className="text-xs text-emerald-100/90 bg-[#0e4b11]/35 border-l-4 border-[#4bd442] px-3 py-2">
                      {manifest.announcement}
                    </div>
                  )}
                </div>
              </div>

              {/* Bottom subtle info row */}
              <div className="flex items-center justify-between text-[11px] text-zinc-300">
                <span>
                  RAM: <strong className="text-white">{(state.settings.ramMb / 1024).toFixed(1)} ГБ</strong> ·
                  Зеркало:{' '}
                  <strong className="text-white">
                    {state.settings.mirrorMode === 'china'
                      ? 'Китай (BMCLAPI)'
                      : state.settings.mirrorMode === 'official'
                        ? 'Официальные'
                        : 'Авто'}
                  </strong>
                </span>
                <span>
                  {state.installedVersion
                    ? `Установлена сборка v${state.installedVersion}`
                    : 'Сборка ещё не скачана'}
                </span>
              </div>
            </div>
          </div>

          {/* Bottom Minecraft Launch Dock */}
          <footer className="bg-[#121812] border-t-2 border-[#2a382a] px-6 py-3.5 flex items-center gap-5 shrink-0">
            {/* Progress & Status Column */}
            <div className="flex-1 min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-3 text-xs">
                <span
                  className={`font-bold ${
                    progress.stage === 'error'
                      ? 'text-red-300'
                      : progress.stage === 'running'
                        ? 'text-emerald-300'
                        : 'text-zinc-100'
                  }`}
                >
                  {idleStatusText}
                </span>

                {progress.stage === 'error' && (
                  <button
                    type="button"
                    onClick={() => setLogsOpen(true)}
                    className="text-xs font-bold text-amber-300 hover:text-amber-200 underline shrink-0"
                  >
                    Открыть журнал
                  </button>
                )}
              </div>

              {showProgressBar && (
                <div
                  role="progressbar"
                  aria-label={progress.message}
                  aria-valuenow={progressPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  className="mc-xp-track h-3.5 w-full overflow-hidden"
                >
                  <div
                    className={`h-full transition-all duration-150 ${
                      progress.stage === 'error' ? 'bg-red-600' : 'mc-xp-fill'
                    }`}
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              )}

              {(progress.detail || progress.source || progress.bytesTotal || progress.speedBps) && (
                <div className="flex items-center justify-between gap-3 text-[11px] text-zinc-300">
                  <span
                    className={
                      progress.stage === 'error'
                        ? 'text-red-200 whitespace-normal break-words'
                        : 'truncate'
                    }
                  >
                    {progress.detail ?? ''}
                  </span>
                  <div className="flex items-center gap-2 font-mono text-zinc-300 shrink-0">
                    {progress.source && (
                      <span className="px-1.5 py-0.5 bg-[#1b241b] border border-[#344634] text-emerald-300">
                        {progress.source}
                      </span>
                    )}
                    {progress.bytesTotal ? (
                      <span>
                        {formatBytes(progress.bytesDownloaded)} / {formatBytes(progress.bytesTotal)}
                      </span>
                    ) : null}
                    {progress.speedBps && progress.speedBps > 0 ? (
                      <span>{(progress.speedBps / (1024 * 1024)).toFixed(1)} МБ/с</span>
                    ) : null}
                  </div>
                </div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="flex items-center gap-2.5 shrink-0">
              {isBusy && progress.cancellable && (
                <button
                  type="button"
                  onClick={() => window.sredizemye.cancelLaunch()}
                  className="mc-btn-stone px-4 py-3 text-xs font-extrabold uppercase tracking-wider text-zinc-100"
                >
                  Отмена
                </button>
              )}

              {state.isGameRunning ? (
                confirmKill ? (
                  <div className="flex items-center gap-2 bg-[#1c1414] border border-red-800/80 px-3 py-2">
                    <span className="text-xs text-red-200 font-semibold">Закрыть принудительно?</span>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmKill(false);
                        window.sredizemye.killGame();
                      }}
                      className="mc-btn-danger px-3 py-1.5 text-xs font-extrabold uppercase text-white"
                    >
                      Да
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmKill(false)}
                      className="mc-btn-stone px-3 py-1.5 text-xs font-bold uppercase text-zinc-200"
                    >
                      Нет
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <div className="px-5 py-3 bg-[#152416] border-2 border-[#3c9e35] text-sm font-extrabold uppercase tracking-wider text-emerald-300 flex items-center gap-2">
                      <Gamepad2 className="w-4 h-4" />
                      Игра запущена
                    </div>
                    <button
                      type="button"
                      onClick={() => setConfirmKill(true)}
                      title="Принудительно завершить процесс Minecraft"
                      className="mc-btn-stone px-3.5 py-3 text-xs font-bold uppercase tracking-wider text-red-300 hover:text-red-200 flex items-center gap-1.5"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                      Завершить
                    </button>
                  </div>
                )
              ) : (
                <button
                  type="button"
                  onClick={handlePlayClick}
                  disabled={isBusy}
                  className="mc-btn-play px-7 py-3 text-base font-black uppercase tracking-[0.14em] text-white flex items-center gap-2.5 min-w-[225px] justify-center"
                >
                  <Play className="w-5 h-5 fill-current shrink-0" />
                  {primaryCtaLabel}
                </button>
              )}
            </div>
          </footer>
        </main>
      </div>

      {/* Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-24 right-6 z-50 mc-panel px-4 py-2.5 text-xs font-semibold text-emerald-200 border-[#4bd442] shadow-2xl"
        >
          {toast}
        </div>
      )}

      {/* Modals & Drawers (conditionally mounted so closing always clears sensitive state) */}
      {loginOpen && (
        <LoginModal
          open={loginOpen}
          initialUsername={loginInitialUser}
          initialNotice={loginInitialNotice}
          onClose={() => {
            setLoginOpen(false);
            setPendingPlayAfterLogin(false);
          }}
          onSuccess={() => {
            if (pendingPlayAfterLogin) {
              setPendingPlayAfterLogin(false);
              executePlay();
            }
          }}
          onLoginEly={(u, p, t) =>
            window.sredizemye.loginEly({ username: u, password: p, totpToken: t })
          }
          onLoginOffline={(u) => window.sredizemye.loginOffline(u)}
          onOpenExternal={(url) => window.sredizemye.openExternal(url)}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          settings={state.settings}
          totalRamMb={state.totalRamMb}
          recommendedRamMb={manifest?.recommendedRamMb ?? 6144}
          onSave={async (patch) => {
            await window.sredizemye.updateSettings(patch);
            showToast('Настройки сохранены');
          }}
          onRepair={async () => {
            const res = await window.sredizemye.repairPack();
            if (res.ok) showToast('Проверка и починка сборки завершены');
            else if (!res.cancelled && res.error) showToast(res.error);
          }}
          onExportDiagnostics={handleExportDiagnostics}
          onOpenFolder={() => window.sredizemye.openInstanceFolder()}
        />
      )}

      {logsOpen && (
        <LogsDrawer
          open={logsOpen}
          onClose={() => setLogsOpen(false)}
          logs={logs}
          onExportDiagnostics={handleExportDiagnostics}
        />
      )}
    </div>
  );
};
