import React, { useEffect, useMemo, useState } from 'react';
import {
  Settings,
  Terminal,
  Map as MapIcon,
  FolderOpen,
  RefreshCw,
  LogOut,
  LogIn,
  Palette,
  Download,
  Square,
  X,
  Minus,
  Maximize2,
  Minimize2,
  AlertTriangle,
  WifiOff,
  Sparkles,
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

/** Iconic Minecraft Dungeons-inspired matte emerald hexagon play emblem */
const HexPlayIcon: React.FC<{ className?: string }> = ({ className = 'w-6 h-6' }) => (
  <svg viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <polygon
      points="14,1.5 25,7.75 25,20.25 14,26.5 3,20.25 3,7.75"
      fill="#1b4d30"
      stroke="#82d19e"
      strokeOpacity="0.45"
      strokeWidth="1.2"
    />
    <polygon points="11.5,9.2 19.8,14 11.5,18.8" fill="#ffffff" />
  </svg>
);

/** Subtle stepped corner ornament inspired by Minecraft Dungeons title framing */
const DungeonsTopOrnament: React.FC = () => (
  <div className="pointer-events-none select-none flex items-center gap-3 opacity-70" aria-hidden="true">
    <svg width="24" height="14" viewBox="0 0 24 14" fill="none">
      <path d="M1 13V5H7V1H24" stroke="#dfaa4c" strokeOpacity="0.55" strokeWidth="1" />
    </svg>
    <div className="flex-1 h-px bg-gradient-to-r from-[#dfaa4c]/50 via-[#dfaa4c]/20 to-[#dfaa4c]/50" />
    <svg width="24" height="14" viewBox="0 0 24 14" fill="none">
      <path d="M23 13V5H17V1H0" stroke="#dfaa4c" strokeOpacity="0.55" strokeWidth="1" />
    </svg>
  </div>
);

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
      <div className="h-screen w-screen bg-[#0d100f] flex flex-col items-center justify-center gap-4">
        <img src={logoImg} alt="СРЕДИЗЕМЬЕ" className="w-14 h-14 object-cover" />
        <div className="mc-title-gold text-2xl">СРЕДИЗЕМЬЕ</div>
        <div className="text-xs text-zinc-400">Загрузка лаунчера…</div>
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
        ? 'Войдите в Ely.by, чтобы начать приключение'
        : !state.installedVersion && !manifest
          ? 'Для первой установки нужен интернет'
          : !state.installedVersion
            ? 'Сборка готова к загрузке'
            : hasPackUpdate
              ? `Доступно обновление сборки v${diff!.latestVersion}`
              : 'Готов к запуску'
      : progress.message;

  const progressPercent =
    progress.stage === 'running' ? 100 : progress.percent > 0 ? Math.min(100, progress.percent) : 0;

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0d100f] text-[#eef1ef] overflow-hidden">
      {/* Slim Obsidian Frameless Titlebar */}
      <header
        className={`drag-region h-9 bg-[#0c0f0e] border-b border-white/[0.06] flex items-center justify-between px-3 shrink-0 ${
          isMac ? 'pl-20' : ''
        }`}
      >
        <div className="flex items-center gap-2">
          <img
            src={logoImg}
            alt="Логотип СРЕДИЗЕМЬЕ"
            className="w-4 h-4 object-cover opacity-90"
          />
          <span className="font-extrabold text-[11px] tracking-[0.22em] uppercase text-zinc-200">
            СРЕДИЗЕМЬЕ
          </span>
        </div>

        <div className="no-drag flex items-center gap-1">
          <button
            type="button"
            onClick={handleCheckUpdates}
            disabled={checkingUpdates || isBusy}
            title="Проверить обновления и статус сервера"
            aria-label="Проверить обновления"
            className="p-1.5 text-zinc-400 hover:text-[#e9c473] hover:bg-white/[0.06] disabled:opacity-40 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setLogsOpen(true)}
            title="Консоль и журнал"
            aria-label="Консоль и журнал"
            className="p-1.5 text-zinc-400 hover:text-white hover:bg-white/[0.06] transition"
          >
            <Terminal className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            title="Настройки, версия и адрес сервера"
            aria-label="Настройки"
            className="p-1.5 text-zinc-400 hover:text-white hover:bg-white/[0.06] transition"
          >
            <Settings className="w-3.5 h-3.5" />
          </button>

          {!isMac && (
            <>
              <div className="w-px h-3.5 bg-white/[0.1] mx-1" />
              <button
                type="button"
                onClick={() => window.sredizemye.windowMinimize()}
                className="p-1.5 text-zinc-400 hover:text-white hover:bg-white/[0.08] transition"
                aria-label="Свернуть"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleToggleMaximize}
                className="p-1.5 text-zinc-400 hover:text-white hover:bg-white/[0.08] transition"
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
                className="p-1.5 text-zinc-400 hover:text-white hover:bg-red-800/80 transition"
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
        {/* Slim Left Sidebar (200px, -22% narrower, frameless open profile stage) */}
        <aside className="w-[200px] bg-[#111514] border-r border-white/[0.07] flex flex-col justify-between px-3 py-4 shrink-0 overflow-y-auto">
          <div className="space-y-4">
            {/* Open 3D Character Spotlight (zero heavy outer boxes!) */}
            <div className="flex flex-col items-center">
              <div className="relative flex items-center justify-center w-full">
                {/* Subtle radial pedestal spotlight */}
                <div
                  className="pointer-events-none absolute inset-x-2 top-3 bottom-1 rounded-full opacity-80"
                  style={{
                    background:
                      'radial-gradient(ellipse at center 58%, rgba(47, 125, 78, 0.22) 0%, rgba(223, 170, 76, 0.07) 42%, transparent 72%)',
                  }}
                />
                <SkinViewer3D
                  skinDataUrl={state.account?.skinDataUrl}
                  capeDataUrl={state.account?.capeDataUrl}
                  model={state.account?.skinModel ?? 'classic'}
                  width={170}
                  height={210}
                />
                {/* Soft pedestal floor shadow */}
                <div
                  className="pointer-events-none absolute bottom-1.5 w-24 h-2.5 rounded-full"
                  style={{
                    background: 'radial-gradient(ellipse at center, rgba(0,0,0,0.65) 0%, transparent 72%)',
                  }}
                />
              </div>

              {state.account ? (
                <div className="w-full mt-1 space-y-2.5">
                  <div className="text-center px-1">
                    <div className="text-sm font-extrabold text-white truncate tracking-wide">
                      {state.account.username}
                    </div>
                    <div className="inline-flex items-center justify-center gap-1 text-[11px] text-[#e9c473]/90 font-medium mt-0.5">
                      <ShieldCheck className="w-3 h-3 text-[#6ec08d] shrink-0" />
                      {state.account.type === 'ely' ? 'Ely.by' : 'Оффлайн'}
                    </div>
                  </div>

                  {/* Convenient Skin / Refresh / Logout controls (all clearly labeled, zero wrapping) */}
                  <div className="space-y-1.5">
                    <button
                      type="button"
                      onClick={() => window.sredizemye.openExternal(ELY_BY.skinsPageUrl)}
                      className="mc-btn-matte w-full py-1.5 px-2.5 text-xs font-semibold text-zinc-100 flex items-center justify-center gap-1.5"
                    >
                      <Palette className="w-3.5 h-3.5 text-[#dfaa4c] shrink-0" />
                      Сменить скин
                    </button>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={handleRefreshSkin}
                        disabled={refreshingSkin}
                        title="Обновить скин с Ely.by"
                        className="mc-btn-matte py-1.5 px-2 text-[11px] font-semibold text-zinc-200 flex items-center justify-center gap-1"
                      >
                        <RefreshCw
                          className={`w-3 h-3 text-[#6ec08d] shrink-0 ${refreshingSkin ? 'animate-spin' : ''}`}
                        />
                        Обновить
                      </button>
                      <button
                        type="button"
                        onClick={() => window.sredizemye.logout()}
                        disabled={operationsLocked}
                        title={
                          operationsLocked
                            ? 'Дождитесь завершения загрузки или закройте игру'
                            : 'Выйти из аккаунта'
                        }
                        className="mc-btn-matte py-1.5 px-2 text-[11px] font-semibold text-zinc-300 hover:text-red-300 flex items-center justify-center gap-1"
                      >
                        <LogOut className="w-3 h-3 shrink-0" />
                        Выйти
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="w-full mt-2 space-y-1.5">
                  <div className="text-center text-xs text-zinc-400 mb-1">Гость</div>
                  <button
                    type="button"
                    onClick={() => openLoginDialog({ continueToPlay: false })}
                    className="mc-btn-matte w-full py-2 px-2.5 text-xs font-bold text-[#f3d691] border-[#dfaa4c]/35 flex items-center justify-center gap-1.5"
                  >
                    <LogIn className="w-3.5 h-3.5 text-[#dfaa4c] shrink-0" />
                    Войти через Ely.by
                  </button>
                </div>
              )}
            </div>

            <div className="h-px bg-white/[0.07]" />

            {/* Frameless Season / Pack List (gold left indicator instead of boxed cards) */}
            <div>
              <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-500 mb-2 px-2">
                {profiles.length > 1 ? 'Сезоны' : 'Сборка'}
              </div>

              <div className="space-y-1">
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
                        className={`w-full text-left px-2.5 py-2 border-l-2 transition ${
                          selected
                            ? 'border-[#dfaa4c] bg-white/[0.05] text-white'
                            : operationsLocked
                              ? 'border-transparent text-zinc-600 cursor-not-allowed opacity-55'
                              : 'border-transparent text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.03]'
                        }`}
                      >
                        <div className="text-xs font-bold truncate">{prof.displayName}</div>
                        {profiles.length > 1 && (
                          <div className="text-[10px] text-zinc-500 mt-0.5">
                            Minecraft {prof.minecraft}
                          </div>
                        )}
                      </button>
                    );
                  })
                ) : (
                  <div className="px-2.5 py-2 border-l-2 border-[#dfaa4c] bg-white/[0.05]">
                    <div className="text-xs font-bold text-white">Create: Aeronautics</div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Frameless Bottom Utilities */}
          <div className="space-y-0.5 pt-3 border-t border-white/[0.07] mt-3">
            {activeServer.bluemapUrl && (
              <button
                type="button"
                onClick={() => window.sredizemye.openExternal(activeServer.bluemapUrl!)}
                className="mc-btn-ghost w-full py-2 px-2 text-xs font-semibold text-zinc-200 hover:text-white flex items-center gap-2"
              >
                <MapIcon className="w-3.5 h-3.5 text-[#6ec08d] shrink-0" />
                3D-карта мира
              </button>
            )}
            <button
              type="button"
              onClick={() => window.sredizemye.openInstanceFolder()}
              className="mc-btn-ghost w-full py-2 px-2 text-xs font-semibold text-zinc-300 hover:text-white flex items-center gap-2"
            >
              <FolderOpen className="w-3.5 h-3.5 text-[#dfaa4c] shrink-0" />
              Папка сборки
            </button>
          </div>
        </aside>

        {/* Right Hero Canvas & Seamless Action Dock */}
        <main className="flex-1 flex flex-col min-w-0 relative overflow-hidden">
          {/* Expressive, Bright Voxel Sunset & Airship Backdrop */}
          <img
            src={heroBg}
            alt="Средиземье — пейзаж с дирижаблем Create"
            className="absolute inset-0 w-full h-full object-cover object-center scale-[1.01] brightness-[1.1] contrast-[1.05] saturate-[1.08]"
          />
          {/* Light surgical edge feathering — keeps the sunset sky, mountains, river & airship vivid! */}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0d100f]/65 via-[#0d100f]/16 to-transparent" />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#0d100f]/45 via-transparent to-[#0b0e0d]/92" />

          {/* Foreground Content */}
          <div className="relative z-10 flex-1 flex flex-col justify-between px-8 pt-5 pb-4 min-h-0 overflow-y-auto">
            {/* Top Dungeons-style geometric frame accent + Notification Banners */}
            <div className="space-y-3">
              <DungeonsTopOrnament />

              <div className="space-y-2 max-w-xl">
                {state.launcherUpdate?.available && (
                  <div className="bg-[#121915]/88 backdrop-blur-md border-l-2 border-[#6ec08d] px-3.5 py-2 flex items-center justify-between gap-3 shadow-lg">
                    <div className="flex items-center gap-2 text-xs text-zinc-100">
                      <Download className="w-4 h-4 text-[#6ec08d] shrink-0" />
                      <span>
                        Доступно обновление лаунчера <strong className="text-white">v{state.launcherUpdate.latestVersion}</strong>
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
                  <div className="bg-[#1a1610]/88 backdrop-blur-md border-l-2 border-[#dfaa4c] px-3.5 py-2 flex items-center gap-2.5 text-xs text-[#f6dfa8] shadow-lg">
                    <Sparkles className="w-4 h-4 text-[#dfaa4c] shrink-0" />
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
                  <div className="bg-[#141716]/85 backdrop-blur-md border-l-2 border-[#dfaa4c]/80 px-3.5 py-2 flex items-center justify-between gap-3 text-xs text-zinc-200">
                    <div className="flex items-center gap-2 min-w-0">
                      <WifiOff className="w-3.5 h-3.5 text-[#dfaa4c] shrink-0" />
                      <span>{state.offlineModeBanner}</span>
                    </div>
                    <button
                      type="button"
                      onClick={handleCheckUpdates}
                      disabled={checkingUpdates || isBusy}
                      className="text-[11px] font-semibold text-[#e9c473] hover:text-[#f6d992] underline shrink-0"
                    >
                      Проверить снова
                    </button>
                  </div>
                )}

                {state.displacedMods.length > 0 && (
                  <div className="bg-[#1d1510]/88 backdrop-blur-md border-l-2 border-amber-500 px-3.5 py-2 text-xs text-amber-100">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span className="truncate">
                          {state.displacedMods.length === 1
                            ? `Перемещён сторонний мод (mods-disabled/): ${state.displacedMods[0]}`
                            : `Перемещено сторонних модов в mods-disabled/: ${state.displacedMods.length}`}
                        </span>
                      </div>
                      {state.displacedMods.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setDisplacedExpanded((v) => !v)}
                          aria-expanded={displacedExpanded}
                          className="text-[11px] font-bold text-[#e9c473] hover:text-white underline shrink-0"
                        >
                          {displacedExpanded ? 'Скрыть' : 'Подробнее'}
                        </button>
                      )}
                    </div>
                    {displacedExpanded && state.displacedMods.length > 1 && (
                      <div className="mt-1.5 pt-1.5 border-t border-white/10 font-mono text-[11px] text-amber-200/90">
                        {state.displacedMods.join(', ')}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Open Hero Emblem + Frameless Floating Social Status */}
            <div className="my-auto py-4 max-w-lg space-y-5">
              {/* Two-tier Minecraft Dungeons-inspired gilded emblem */}
              <div className="space-y-2">
                <div className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.28em] text-[#f0e6d2]/85 drop-shadow-[0_2px_6px_rgba(0,0,0,0.9)]">
                  <img
                    src={logoImg}
                    alt=""
                    className="w-4 h-4 object-cover opacity-95"
                    aria-hidden="true"
                  />
                  <span>{manifest?.displayName || 'Create: Aeronautics'}</span>
                </div>

                <h1 className="mc-title-gold text-[42px] leading-[1.02]">СРЕДИЗЕМЬЕ</h1>

                <p className="text-sm text-[#eef1ef]/90 font-medium drop-shadow-[0_2px_8px_rgba(0,0,0,0.92)] max-w-md">
                  {manifest?.subtitle || 'Дирижабли, заводы Create, 3D-карта и голосовой чат'}
                </p>
              </div>

              {/* Frameless Floating Live Server Status Pill */}
              <div className="space-y-2.5">
                <div className="inline-flex items-center gap-3 bg-[#0d1110]/62 backdrop-blur-md px-3.5 py-2 border border-white/[0.08]">
                  <span
                    className={`w-2.5 h-2.5 rotate-45 shrink-0 ${
                      ping?.online
                        ? 'bg-[#4fb075] shadow-[0_0_10px_rgba(79,176,117,0.85)]'
                        : 'bg-zinc-500'
                    }`}
                  />
                  {ping?.online ? (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-bold uppercase tracking-wider text-zinc-100">
                        Сервер онлайн
                      </span>
                      <span className="text-zinc-500">·</span>
                      <span className="text-zinc-200">
                        Игроков:{' '}
                        <strong className="text-[#f3d691] font-extrabold">
                          {ping.playersOnline} / {ping.playersMax}
                        </strong>
                      </span>
                      {ping.latencyMs !== undefined && (
                        <>
                          <span className="text-zinc-500">·</span>
                          <span className="text-zinc-400 font-mono text-[11px]">{ping.latencyMs} мс</span>
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="flex items-center gap-2.5 text-xs">
                      <span className="font-semibold text-zinc-200">
                        {ping?.error || 'Проверка сервера…'}
                      </span>
                      <button
                        type="button"
                        onClick={handlePingRetry}
                        disabled={pingingServer}
                        className="text-[11px] font-semibold text-[#e9c473] hover:text-[#f6d992] underline"
                      >
                        {pingingServer ? 'Проверка…' : 'Проверить снова'}
                      </button>
                    </div>
                  )}
                </div>

                {manifest?.announcement && (
                  <p className="text-xs text-zinc-200/85 leading-relaxed max-w-md pl-3 border-l-2 border-[#dfaa4c]/60 drop-shadow-[0_1px_6px_rgba(0,0,0,0.95)]">
                    {manifest.announcement}
                  </p>
                )}
              </div>
            </div>

            <div className="h-1" />
          </div>

          {/* Seamless Matte Bottom Action Dock */}
          <footer className="relative z-10 bg-[#0d1110]/82 backdrop-blur-md border-t border-white/[0.08] px-8 py-4 flex items-center gap-5 shrink-0">
            {/* Status & Progress Column */}
            <div className="flex-1 min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-3 text-xs">
                <span
                  className={`font-semibold ${
                    progress.stage === 'error'
                      ? 'text-red-300'
                      : progress.stage === 'running'
                        ? 'text-[#6ec08d]'
                        : 'text-zinc-200'
                  }`}
                >
                  {idleStatusText}
                </span>

                {progress.stage === 'error' && (
                  <button
                    type="button"
                    onClick={() => setLogsOpen(true)}
                    className="text-xs font-bold text-[#e9c473] hover:text-[#f6d992] underline shrink-0"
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
                  className="mc-xp-track h-2.5 w-full overflow-hidden"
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
                        : 'truncate text-zinc-400'
                    }
                  >
                    {progress.detail ?? ''}
                  </span>
                  <div className="flex items-center gap-2 font-mono text-zinc-300 shrink-0">
                    {progress.source && (
                      <span className="text-[#e9c473]">{progress.source}</span>
                    )}
                    {progress.bytesTotal ? (
                      <span>
                        {formatBytes(progress.bytesDownloaded)} / {formatBytes(progress.bytesTotal)}
                      </span>
                    ) : null}
                    {progress.speedBps && progress.speedBps > 0 ? (
                      <span className="text-[#6ec08d]">{(progress.speedBps / (1024 * 1024)).toFixed(1)} МБ/с</span>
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
                  className="mc-btn-matte px-4 py-3 text-xs font-bold uppercase tracking-wider text-zinc-200"
                >
                  Отмена
                </button>
              )}

              {state.isGameRunning ? (
                confirmKill ? (
                  <div className="flex items-center gap-2 bg-[#1a1212] border border-red-800/70 px-3 py-2">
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
                      className="mc-btn-matte px-3 py-1.5 text-xs font-bold uppercase text-zinc-200"
                    >
                      Нет
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <div className="px-5 py-3 bg-[#2f7d4e]/25 border border-[#6ec08d]/40 text-sm font-extrabold uppercase tracking-wider text-[#8ad0a4] flex items-center gap-2">
                      <Gamepad2 className="w-4 h-4" />
                      Игра запущена
                    </div>
                    <button
                      type="button"
                      onClick={() => setConfirmKill(true)}
                      title="Принудительно завершить процесс Minecraft"
                      className="mc-btn-matte px-3.5 py-3 text-xs font-bold uppercase tracking-wider text-red-300 hover:text-red-200 flex items-center gap-1.5"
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
                  className="mc-btn-play px-7 py-3 text-[15px] font-black uppercase tracking-[0.16em] text-white flex items-center gap-3 min-w-[220px] justify-center"
                >
                  <HexPlayIcon className="w-6 h-6 shrink-0" />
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
          className="fixed bottom-24 right-6 z-50 mc-panel border-l-2 border-l-[#dfaa4c] px-4 py-2.5 text-xs font-semibold text-[#f3d691]"
        >
          {toast}
        </div>
      )}

      {/* Modals & Drawers */}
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
          technicalInfo={{
            profileName: manifest?.displayName ?? 'Create: Aeronautics',
            minecraft: manifest?.minecraft ?? '1.21.1',
            loaderLabel: formatLoaderLabel(
              manifest?.loader.type ?? 'neoforge',
              manifest?.loader.version ?? '21.1.268',
            ),
            javaMajor: manifest?.javaMajor ?? 21,
            modCount,
            installedVersion: state.installedVersion,
            serverHost: activeServer.host,
            serverPort: activeServer.port,
            appVersion: state.appVersion,
          }}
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
