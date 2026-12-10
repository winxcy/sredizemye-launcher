import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Camera,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  Gamepad2,
  Headphones,
  Layers,
  LogIn,
  LogOut,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  Minus,
  Palette,
  RefreshCw,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  AdminBridgeState,
  AppBootstrapState,
  CrashQuickFixId,
  DiagReportCategory,
  DiagReportTrigger,
  GraphicsPreset,
  LaunchProgress,
  LogEntry,
  MapViewState,
  VoiceBridgeState,
} from '../shared/types';
import {
  APP_NAME,
  DEFAULT_FEED_BASE_URLS,
  DEFAULT_SERVER,
  ELY_BY,
  isAdminAccount,
  isVoiceBridgeAllowedAccount,
} from '../shared/constants';
import logoImg from './assets/logo.png';
import wordmarkImg from '../../pack/branding/wordmark-moss.png';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HeroBackground } from './components/HeroBackground';
import { PlayerHeadAvatar } from './components/PlayerHeadAvatar';

// Code-split Three.js SkinViewer3D (~530 KB) and conditional modals/panels so cold startup stays lean
const SkinViewer3D = React.lazy(() =>
  import('./components/SkinViewer3D').then((m) => ({ default: m.SkinViewer3D })),
);
const LoginModal = React.lazy(() =>
  import('./components/LoginModal').then((m) => ({ default: m.LoginModal })),
);
const SettingsModal = React.lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal })),
);
const LogsDrawer = React.lazy(() =>
  import('./components/LogsDrawer').then((m) => ({ default: m.LogsDrawer })),
);
const CrashModal = React.lazy(() =>
  import('./components/CrashModal').then((m) => ({ default: m.CrashModal })),
);
const PerfReportModal = React.lazy(() =>
  import('./components/PerfReportModal').then((m) => ({ default: m.PerfReportModal })),
);

// Code-split heavy/optional panels so initial launcher startup stays lean for all players
const VoiceChatPanel = React.lazy(() =>
  import('./components/VoiceChatPanel').then((m) => ({ default: m.VoiceChatPanel })),
);
const ContentBrowserPanel = React.lazy(() =>
  import('./components/ContentBrowserPanel').then((m) => ({ default: m.ContentBrowserPanel })),
);
const AdminPanel = React.lazy(() =>
  import('./components/AdminPanel').then((m) => ({ default: m.AdminPanel })),
);
const BlockExpressModal = React.lazy(() =>
  import('./components/BlockExpressModal').then((m) => ({ default: m.BlockExpressModal })),
);
const ScreenshotGalleryModal = React.lazy(() =>
  import('./components/ScreenshotGalleryModal').then((m) => ({
    default: m.ScreenshotGalleryModal,
  })),
);

function isDefaultBundledWordmark(url?: string): boolean {
  return !url || /\/wordmark-moss\.(png|webp)(\?.*|#.*)?$/i.test(url.trim());
}

function Wordmark({
  className,
  src,
  alt = 'СРЕДИЗЕМЬЕ',
}: {
  className: string;
  src?: string;
  alt?: string;
}) {
  const resolvedSrc = isDefaultBundledWordmark(src) ? wordmarkImg : src!.trim();
  return (
    <img
      src={resolvedSrc}
      alt={alt}
      className={`block object-contain object-left max-h-16 w-auto ${className}`}
      onError={(event) => {
        if (event.currentTarget.getAttribute('src') !== wordmarkImg) {
          event.currentTarget.src = wordmarkImg;
        }
      }}
    />
  );
}

const PanelLoadingFallback: React.FC<{ label?: string }> = ({ label = 'Загрузка…' }) => (
  <div className="flex-1 flex items-center justify-center bg-[#0d1110] text-xs text-zinc-400">
    {label}
  </div>
);

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 МБ';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} ГБ`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${(bytes / 1024).toFixed(0)} КБ`;
}

function formatEta(bytesDownloaded?: number, bytesTotal?: number, speedBps?: number): string | null {
  if (!bytesTotal || !speedBps || speedBps <= 0) return null;
  const remaining = Math.max(0, bytesTotal - (bytesDownloaded ?? 0));
  if (remaining <= 0) return null;
  const secs = Math.ceil(remaining / speedBps);
  if (secs < 60) return `≈ ${secs} сек`;
  const mins = Math.ceil(secs / 60);
  return `≈ ${mins} мин`;
}

function formatLoaderLabel(type?: string, version?: string): string {
  if (!type || type === 'vanilla') return 'Vanilla';
  const pretty =
    type === 'neoforge' ? 'NeoForge' : type === 'fabric' ? 'Fabric' : type === 'forge' ? 'Forge' : type;
  return version ? `${pretty} ${version}` : pretty;
}

/** Iconic Minecraft Dungeons-inspired matte emerald hexagon play emblem */
const HexPlayIcon: React.FC<{ className?: string }> = ({ className = 'w-7 h-7' }) => (
  <svg viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <polygon
      points="14,1.5 25,7.75 25,20.25 14,26.5 3,20.25 3,7.75"
      fill="#1b4d30"
      stroke="#8ad7a7"
      strokeOpacity="0.55"
      strokeWidth="1.2"
    />
    <polygon points="11.5,9 20,14 11.5,19" fill="#ffffff" />
  </svg>
);

export const App: React.FC = () => {
  const [state, setState] = useState<AppBootstrapState | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [progress, setProgress] = useState<LaunchProgress>({
    stage: 'idle',
    message: 'Готов к запуску',
    percent: 0,
  });
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginInitialUser, setLoginInitialUser] = useState('');
  const [loginInitialNotice, setLoginInitialNotice] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [perfReportOpen, setPerfReportOpen] = useState(false);
  const [perfReportPreset, setPerfReportPreset] = useState<{
    category: DiagReportCategory;
    trigger: DiagReportTrigger;
  }>({ category: 'low-fps', trigger: 'manual' });
  const [screenshotsOpen, setScreenshotsOpen] = useState(false);
  const [refreshingSkin, setRefreshingSkin] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [pingingServer, setPingingServer] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [applyingWeakPreset, setApplyingWeakPreset] = useState(false);
  const [confirmKill, setConfirmKill] = useState(false);
  const [displacedExpanded, setDisplacedExpanded] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [mapState, setMapState] = useState<MapViewState>({ loading: false, error: null });
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [contentOpen, setContentOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [miniGameOpen, setMiniGameOpen] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceBridgeState>({
    status: 'disconnected',
    error: null,
    joinedGroupId: null,
    groups: [],
  });
  const [adminState, setAdminState] = useState<AdminBridgeState>({
    status: 'disconnected',
    error: null,
    snapshot: null,
  });
  const mapHostRef = useRef<HTMLDivElement | null>(null);
  const wasGameRunningRef = useRef(false);
  const wasWindowReadyRef = useRef(false);
  const pendingPlayAfterLoginRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const logsBufRef = useRef<LogEntry[]>([]);
  const logsOpenRef = useRef(false);
  const logsFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const handleOpenMiniGame = useCallback(() => setMiniGameOpen(true), []);

  const manifestStats = useMemo(() => {
    const m = state?.activeManifest;
    if (!m) return { modCount: null as number | null, modsBytes: 0 };
    let count = 0;
    let bytes = 0;
    for (const f of m.files) {
      if (f.path.startsWith('mods/')) count++;
      bytes += f.size || 0;
    }
    return { modCount: count, modsBytes: bytes };
  }, [state?.activeManifest]);

  // Keep logsOpenRef synced and hydrate LogsDrawer state only when open (0 App re-renders while closed!)
  useEffect(() => {
    logsOpenRef.current = logsOpen;
    if (logsOpen) {
      setLogs([...logsBufRef.current]);
    }
  }, [logsOpen]);

  const showToast = useCallback((msg: string) => {
    if (!mountedRef.current) return;
    setToast(msg);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setToast(null);
      toastTimerRef.current = null;
    }, 4500);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      if (logsFlushTimerRef.current) {
        clearTimeout(logsFlushTimerRef.current);
        logsFlushTimerRef.current = null;
      }
    };
  }, []);

  const fetchBootstrap = useCallback(async () => {
    const api = window.sredizemye;
    if (!api) {
      setBootstrapError('Мост IPC лаунчера недоступен. Перезапустите приложение.');
      return;
    }
    setBootstrapError(null);
    try {
      const st = await api.getBootstrapState();
      if (!mountedRef.current) return;
      setState(st);
      setProgress(st.progress);
      if (typeof st.isWindowMaximized === 'boolean') {
        setIsMaximized(st.isWindowMaximized);
      }
      wasGameRunningRef.current = st.isGameRunning;
      wasWindowReadyRef.current = st.isGameWindowReady;
    } catch (err) {
      if (!mountedRef.current) return;
      setBootstrapError(
        err instanceof Error ? err.message : 'Не удалось инициализировать состояние лаунчера.',
      );
    }
  }, []);

  useEffect(() => {
    const api = window.sredizemye;
    if (!api) {
      setBootstrapError('Мост IPC лаунчера недоступен. Перезапустите приложение.');
      return;
    }

    let cancelled = false;
    fetchBootstrap();
    api
      .getRecentLogs()
      .then((entries) => {
        if (!cancelled) {
          logsBufRef.current = entries.length > 500 ? entries.slice(entries.length - 500) : entries;
          if (logsOpenRef.current) {
            setLogs([...logsBufRef.current]);
          }
        }
      })
      .catch(() => {});
    api
      .getWindowMaximized?.()
      .then((maximized) => {
        if (!cancelled) setIsMaximized(Boolean(maximized));
      })
      .catch(() => {});

    const offProg = api.onProgress((p) => setProgress(p));
    const offLog = api.onLog((entry) => {
      const buf = logsBufRef.current;
      buf.push(entry);
      if (buf.length > 500) {
        logsBufRef.current = buf.slice(buf.length - 500);
      }
      if (logsOpenRef.current && !logsFlushTimerRef.current) {
        logsFlushTimerRef.current = setTimeout(() => {
          logsFlushTimerRef.current = null;
          if (mountedRef.current && logsOpenRef.current) {
            setLogs([...logsBufRef.current]);
          }
        }, 150);
      }
    });
    const offState = api.onStateChanged((st) => {
      setState(st);
      setProgress(st.progress);
      if (typeof st.isWindowMaximized === 'boolean') {
        setIsMaximized(st.isWindowMaximized);
      }
      if (!st.isGameRunning) {
        setConfirmKill(false);
      }
      if (st.isGameRunning && !wasGameRunningRef.current) {
        setMapOpen(false);
        setVoiceOpen(false);
      }
      if (st.isGameWindowReady && !wasWindowReadyRef.current) {
        setMiniGameOpen(false);
      }
      if (!isVoiceBridgeAllowedAccount(st.account)) {
        setVoiceOpen(false);
      }
      if (!isAdminAccount(st.account)) {
        setAdminOpen(false);
      }
      wasGameRunningRef.current = st.isGameRunning;
      wasWindowReadyRef.current = st.isGameWindowReady;
    });
    const offMap = api.onMapState((ms) => setMapState(ms));
    const offVoice = api.onVoiceState((vs) => setVoiceState(vs));
    const offAdmin = api.onAdminState((ast) => setAdminState(ast));
    const offWinState = api.onWindowStateChanged?.((ws) => {
      setIsMaximized(Boolean(ws.maximized));
    });

    return () => {
      cancelled = true;
      offProg();
      offLog();
      offState();
      offMap();
      offVoice();
      offAdmin();
      offWinState?.();
    };
  }, [fetchBootstrap]);

  const activeServer = state?.activeManifest?.server ?? DEFAULT_SERVER;
  const canUseVoiceBridge = isVoiceBridgeAllowedAccount(state?.account);
  const canOpenInstanceFolder = isAdminAccount(state?.account);
  const canAccessAdmin = isAdminAccount(state?.account);
  const activeBluemapUrl = activeServer.bluemapUrl;

  useEffect(() => {
    document.title = state?.activeManifest?.displayName || APP_NAME;
  }, [state?.activeManifest?.displayName]);

  useEffect(() => {
    const api = window.sredizemye;
    if (!api) return;
    if (!mapOpen || !activeBluemapUrl) {
      if (mapOpen && !activeBluemapUrl) setMapOpen(false);
      api.closeMapView().catch(() => {});
      return;
    }

    const getBounds = () => {
      const rect = mapHostRef.current?.getBoundingClientRect();
      return rect
        ? {
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            width: Math.max(0, Math.round(rect.width)),
            height: Math.max(0, Math.round(rect.height)),
          }
        : { x: 200, y: 80, width: 800, height: 500 };
    };

    let cancelled = false;
    api
      .openMapView(getBounds())
      .then((res) => {
        if (!cancelled && !res.ok && res.error) {
          setMapState({ loading: false, error: res.error });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setMapState({
            loading: false,
            error: err instanceof Error ? err.message : 'Не удалось открыть 3D-карту',
          });
        }
      });

    const syncBounds = () => {
      api.setMapViewBounds(getBounds()).catch(() => {});
    };
    const ro = mapHostRef.current ? new ResizeObserver(syncBounds) : null;
    if (ro && mapHostRef.current) ro.observe(mapHostRef.current);
    window.addEventListener('resize', syncBounds);

    return () => {
      cancelled = true;
      ro?.disconnect();
      window.removeEventListener('resize', syncBounds);
      api.closeMapView().catch(() => {});
    };
  }, [mapOpen, activeBluemapUrl]);

  const anyModalOpen =
    settingsOpen ||
    logsOpen ||
    perfReportOpen ||
    loginOpen ||
    miniGameOpen ||
    screenshotsOpen ||
    Boolean(state?.lastCrash);

  const hasMapOverlay = anyModalOpen || Boolean(mapState.error);

  useEffect(() => {
    if (!mapOpen) return;
    window.sredizemye?.setMapViewVisible(!hasMapOverlay).catch(() => {});
  }, [mapOpen, hasMapOverlay]);

  const profiles = useMemo(() => state?.channel?.profiles ?? [], [state?.channel]);
  const isBusy =
    applyingUpdate ||
    (progress.stage !== 'idle' && progress.stage !== 'error' && progress.stage !== 'running');
  const isPreparingGame = isBusy || (Boolean(state?.isGameRunning) && !state?.isGameWindowReady);
  const showSkinGameHint = isPreparingGame && !miniGameOpen;

  const openLoginDialog = useCallback(
    (opts?: { continueToPlay?: boolean; username?: string; notice?: string | null }) => {
      pendingPlayAfterLoginRef.current = Boolean(opts?.continueToPlay);
      setLoginInitialUser(opts?.username ?? '');
      setLoginInitialNotice(opts?.notice ?? null);
      setLoginOpen(true);
    },
    [],
  );

  const executePlay = useCallback(async () => {
    try {
      const res = await window.sredizemye.play();
      if (!mountedRef.current) return;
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
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'Ошибка запуска игры');
      }
    }
  }, [openLoginDialog, showToast, state?.account?.username]);

  const handlePlayClick = async () => {
    if (!state || isBusy) return;
    if (!state.account) {
      openLoginDialog({ continueToPlay: true });
      return;
    }
    await executePlay();
  };

  const handleRefreshSkin = async () => {
    if (refreshingSkin) return;
    setRefreshingSkin(true);
    try {
      const res = await window.sredizemye.refreshSkin();
      if (!mountedRef.current) return;
      if (res?.ok) {
        showToast('Скин обновлён с Ely.by');
      } else {
        showToast('Нет связи с Ely.by — показан сохранённый скин');
      }
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'Не удалось обновить скин');
      }
    } finally {
      if (mountedRef.current) setRefreshingSkin(false);
    }
  };

  const handleCheckUpdates = useCallback(async () => {
    if (checkingUpdates) return;
    setCheckingUpdates(true);
    try {
      await window.sredizemye.checkForUpdates();
      await window.sredizemye.pingServer();
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'Ошибка проверки обновлений');
      }
    } finally {
      if (mountedRef.current) setCheckingUpdates(false);
    }
  }, [checkingUpdates, showToast]);

  const handlePingRetry = async () => {
    if (pingingServer) return;
    setPingingServer(true);
    try {
      await window.sredizemye.pingServer();
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'Не удалось опросить сервер');
      }
    } finally {
      if (mountedRef.current) setPingingServer(false);
    }
  };

  const handleExportDiagnostics = useCallback(async () => {
    try {
      const res = await window.sredizemye.exportDiagnostics();
      if (!mountedRef.current) return;
      if (res.ok) {
        showToast('Архив диагностики сохранён');
      } else if (res.error) {
        showToast(res.error);
      }
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'Не удалось сохранить архив диагностики');
      }
    }
  }, [showToast]);

  const handleRepairPack = useCallback(async () => {
    try {
      const res = await window.sredizemye.repairPack();
      if (!mountedRef.current) return;
      if (res.ok) showToast('Проверка и починка сборки завершены');
      else if (!res.cancelled && res.error) showToast(res.error);
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'Ошибка починки сборки');
      }
    }
  }, [showToast]);

  const handleApplyCrashQuickFix = useCallback(
    async (fixId: CrashQuickFixId, targetRamMb?: number) => {
      const res = await window.sredizemye.applyCrashQuickFix(fixId, targetRamMb);
      if (!mountedRef.current) return;
      if (res.ok) {
        await window.sredizemye.clearCrash().catch(() => {});
        showToast(
          fixId === 'raise-ram' && targetRamMb
            ? `Память увеличена до ${Math.round(targetRamMb / 1024)} ГБ — можно запускать игру`
            : 'Исправление применено',
        );
      } else {
        showToast(res.error || 'Не удалось применить исправление');
      }
    },
    [showToast],
  );

  const handleApplyGraphicsPreset = useCallback(
    async (preset: GraphicsPreset) => window.sredizemye.applyGraphicsPreset(preset),
    [],
  );

  const handleApplyWeakPcBanner = useCallback(async () => {
    if (applyingWeakPreset || isBusy || state?.isGameRunning) return;
    setApplyingWeakPreset(true);
    try {
      const res = await window.sredizemye.applyGraphicsPreset('low');
      if (!mountedRef.current) return;
      if (res.ok) {
        showToast(
          `Пресет «Слабый ПК» применён (${Math.round(res.ramMb / 1024)} ГБ RAM, без VSync/шейдеров)`,
        );
      } else {
        showToast(res.error || 'Не удалось применить пресет «Слабый ПК»');
      }
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'Ошибка применения пресета');
      }
    } finally {
      if (mountedRef.current) setApplyingWeakPreset(false);
    }
  }, [applyingWeakPreset, isBusy, showToast, state?.isGameRunning]);

  const handleDismissWeakPcBanner = useCallback(async () => {
    try {
      await window.sredizemye.updateSettings({ weakPcAdviceDismissed: true });
    } catch {
      // ignore
    }
  }, []);

  const handleApplyLauncherUpdate = async () => {
    if (applyingUpdate || isBusy || state?.isGameRunning) return;
    setApplyingUpdate(true);
    try {
      const res = await window.sredizemye.applyLauncherUpdate();
      if (!mountedRef.current) return;
      if (res.message) showToast(res.message);
      if (res.error) showToast(res.error);
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'Ошибка обновления лаунчера');
      }
    } finally {
      if (mountedRef.current) setApplyingUpdate(false);
    }
  };

  const handleToggleMaximize = async () => {
    try {
      const next = await window.sredizemye.windowToggleMaximize();
      if (mountedRef.current) setIsMaximized(Boolean(next));
    } catch {
      // ignore window maximize errors
    }
  };

  const handleClearCrash = useCallback(async () => {
    try {
      await window.sredizemye.clearCrash();
    } catch {
      // ignore
    }
  }, []);

  const handleLogout = async () => {
    try {
      await window.sredizemye.logout();
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'Не удалось выйти из аккаунта');
      }
    }
  };

  const handleSelectProfile = async (profileId: string) => {
    try {
      await window.sredizemye.selectProfile(profileId);
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'Не удалось переключить сезон');
      }
    }
  };

  if (!state) {
    return (
      <div className="h-screen w-screen bg-[#0d100f] text-[#eef1ef] flex flex-col">
        <header className="drag-region h-9 bg-[#0c0f0e] border-b border-white/[0.06] flex items-center justify-between px-3 shrink-0">
          <div className="flex items-center gap-2">
            <img src={logoImg} alt="" className="w-4 h-4 object-cover opacity-90" />
            <span className="font-bold text-xs text-zinc-200">Средиземье</span>
          </div>
          <button
            type="button"
            onClick={() => window.sredizemye?.windowClose()}
            aria-label="Закрыть"
            className="no-drag p-1.5 text-zinc-300 hover:text-white hover:bg-red-800/80 transition"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </header>

        <div className="flex-1 flex flex-col items-center justify-center gap-4 p-6 text-center">
          <img src={logoImg} alt="" className="w-14 h-14 object-cover" />
          <Wordmark className="w-64 max-w-full" />
          {bootstrapError ? (
            <div className="mc-panel max-w-md w-full p-5 space-y-3 text-left">
              <div className="flex items-center gap-2 text-sm font-bold text-red-300">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                Не удалось запустить интерфейс
              </div>
              <p className="text-xs text-zinc-300 break-words">{bootstrapError}</p>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={fetchBootstrap}
                  className="mc-btn-play px-4 py-1.5 text-xs font-bold text-white inline-flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Повторить
                </button>
                <button
                  type="button"
                  onClick={handleExportDiagnostics}
                  className="mc-btn-matte px-3.5 py-1.5 text-xs font-semibold text-zinc-200"
                >
                  Диагностика ZIP
                </button>
              </div>
            </div>
          ) : (
            <div className="text-xs text-zinc-400">Загрузка лаунчера…</div>
          )}
        </div>
      </div>
    );
  }

  const manifest = state.activeManifest;
  const { modCount, modsBytes } = manifestStats;
  const ping = state.serverPing;
  const diff = state.updateDiff;
  const isMac = state.platform === 'darwin';
  const operationsLocked = isBusy || state.isGameRunning;
  const hasPackUpdate = Boolean(diff?.available && state.installedSequence > 0);
  const isIndeterminate =
    progress.percent < 0 &&
    progress.stage !== 'running' &&
    progress.stage !== 'idle' &&
    progress.stage !== 'error';
  const showProgressBar = progress.stage !== 'idle' || progress.percent !== 0;
  const isFirstInstall = !state.installedVersion;

  // Estimate total initial download (mods + Minecraft assets + Java 21 runtime)
  const estimatedFirstInstallBytes = modsBytes + 560 * 1024 * 1024;
  const estimatedFirstInstallLabel = formatBytes(estimatedFirstInstallBytes);

  const etaText = formatEta(progress.bytesDownloaded, progress.bytesTotal, progress.speedBps);

  const primaryCtaLabel = isBusy
    ? 'ПОДГОТОВКА…'
    : !state.account
      ? 'ВОЙТИ И ИГРАТЬ'
      : hasPackUpdate
        ? 'ОБНОВИТЬ И ИГРАТЬ'
        : isFirstInstall
          ? 'СКАЧАТЬ И ИГРАТЬ'
          : 'ИГРАТЬ';

  const statusHeadline =
    progress.stage === 'idle' && progress.message === 'Готов к запуску'
      ? !state.account && isFirstInstall
        ? `Первая установка: скачаем ~${estimatedFirstInstallLabel} (≈ 3–5 мин)`
        : !state.account
          ? 'Войдите через Ely.by, чтобы запустить игру'
          : isFirstInstall && !manifest
            ? 'Для первой установки нужен интернет'
            : isFirstInstall
              ? `Первая установка: скачаем ~${estimatedFirstInstallLabel} (≈ 3–5 мин)`
              : hasPackUpdate
                ? `Доступно обновление сборки v${diff!.latestVersion}`
                : 'Сборка готова к запуску'
      : progress.message;

  const progressPercent =
    progress.stage === 'running' ? 100 : progress.percent > 0 ? Math.min(100, progress.percent) : 0;

  const changelogItems =
    manifest?.changelog && manifest.changelog.length > 0 ? manifest.changelog : null;

  const shownSamplePlayers = ping?.playersSample ? ping.playersSample.slice(0, 6) : [];
  const hiddenOnlineCount =
    ping?.online && shownSamplePlayers.length > 0
      ? Math.max(0, ping.playersOnline - shownSamplePlayers.length)
      : 0;

  const primaryFeedBaseUrl = state.settings.feedBaseUrls[0] ?? DEFAULT_FEED_BASE_URLS[0];
  const pauseHeavyVisuals = state.isGameRunning || anyModalOpen;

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
            alt="Логотип Средиземье"
            className="w-4 h-4 object-cover opacity-90"
          />
          <span className="font-bold text-xs text-zinc-200">{manifest?.displayName || 'Средиземье'}</span>
        </div>

        <div className="no-drag flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setPerfReportPreset({ category: 'low-fps', trigger: 'manual' });
              setPerfReportOpen(true);
            }}
            title="Отправить БТ-отчёт о производительности / лагах"
            aria-label="Отправить БТ-отчёт"
            className="px-2 py-1 text-[11px] font-semibold text-[#8ad7a7] hover:text-white hover:bg-[#2f7d4e]/25 border border-[#64bd86]/30 inline-flex items-center gap-1 transition mr-0.5"
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Отчёт БТ</span>
          </button>
          <button
            type="button"
            onClick={handleCheckUpdates}
            disabled={checkingUpdates || isBusy}
            title="Проверить обновления сборки и статус сервера"
            aria-label="Проверить обновления"
            className="p-1.5 text-zinc-400 hover:text-white hover:bg-white/[0.06] disabled:opacity-40 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setScreenshotsOpen(true)}
            title="Галерея скриншотов"
            aria-label="Галерея скриншотов"
            className="p-1.5 text-zinc-400 hover:text-white hover:bg-white/[0.06] transition"
          >
            <Camera className="w-3.5 h-3.5" />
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
                onClick={() => window.sredizemye.windowMinimize().catch(() => {})}
                className="p-1.5 text-zinc-300 hover:text-white hover:bg-white/[0.08] transition"
                aria-label="Свернуть"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleToggleMaximize}
                className="p-1.5 text-zinc-300 hover:text-white hover:bg-white/[0.08] transition"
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
                onClick={() => window.sredizemye.windowClose().catch(() => {})}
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
        {/* Slim Left Sidebar (200px, open 3D skin + compact 1-row account controls) */}
        <aside className="w-[200px] bg-[#111514] border-r border-white/[0.07] flex flex-col justify-between px-3 py-4 shrink-0 overflow-y-auto">
          <div className="space-y-4">
            {/* Open 3D Character Pedestal */}
            <div className="flex flex-col items-center">
              <div className="relative flex items-center justify-center w-full">
                {showSkinGameHint && (
                  <button
                    type="button"
                    onClick={() => setMiniGameOpen(true)}
                    className="absolute -top-1 left-1/2 -translate-x-1/2 z-20 whitespace-nowrap bg-[#141d18]/92 border border-[#64bd86]/55 hover:border-[#8ad7a7] px-2.5 py-1 text-[11px] font-semibold text-white shadow-[0_6px_16px_rgba(0,0,0,0.55)] cursor-pointer transition"
                  >
                    Нажми два раза на скин
                    <span
                      aria-hidden="true"
                      className="absolute left-1/2 -bottom-[5px] -translate-x-1/2 w-2 h-2 rotate-45 bg-[#141d18] border-r border-b border-[#64bd86]/55"
                    />
                  </button>
                )}
                <div
                  className="pointer-events-none absolute inset-x-2 top-3 bottom-1 rounded-full opacity-75"
                  style={{
                    background:
                      'radial-gradient(ellipse at center 58%, rgba(47, 125, 78, 0.2) 0%, rgba(223, 170, 76, 0.05) 45%, transparent 72%)',
                  }}
                />
                <Suspense
                  fallback={
                    <div
                      style={{ width: 170, height: 215 }}
                      className="flex items-center justify-center"
                    >
                      <PlayerHeadAvatar
                        name={state.account?.username ?? 'Player'}
                        size={72}
                      />
                    </div>
                  }
                >
                  <SkinViewer3D
                    skinDataUrl={state.account?.skinDataUrl}
                    capeDataUrl={state.account?.capeDataUrl}
                    model={state.account?.skinModel ?? 'classic'}
                    width={170}
                    height={215}
                    paused={pauseHeavyVisuals || mapOpen}
                    onDoubleClick={handleOpenMiniGame}
                  />
                </Suspense>
                <button
                  type="button"
                  onClick={() => setMiniGameOpen(true)}
                  className="sr-only focus:not-sr-only focus:absolute focus:bottom-1 focus:z-20 mc-btn-matte px-2 py-0.5 text-[11px] text-white"
                >
                  Открыть мини-игру Блок-экспресс
                </button>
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
                    <div className="text-sm font-bold text-white truncate">
                      {state.account.username}
                    </div>
                    <div className="inline-flex items-center justify-center gap-1 text-[11px] text-zinc-400 mt-0.5">
                      <ShieldCheck className="w-3 h-3 text-[#64bd86] shrink-0" />
                      {state.account.type === 'ely' ? 'Аккаунт Ely.by' : 'Оффлайн'}
                    </div>
                  </div>

                  {/* Single compact 1-click row: Change Skin + Refresh Skin + Logout */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => window.sredizemye.openExternal(ELY_BY.skinsPageUrl).catch(() => {})}
                      className="mc-btn-matte flex-1 py-1.5 px-2 text-[11px] font-semibold text-zinc-100 flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <Palette className="w-3.5 h-3.5 text-[#dfaa4c] shrink-0" />
                      Скин
                    </button>
                    <button
                      type="button"
                      onClick={handleRefreshSkin}
                      disabled={refreshingSkin}
                      title="Обновить скин с Ely.by"
                      aria-label="Обновить скин с Ely.by"
                      className="mc-btn-matte p-1.5 text-zinc-200 hover:text-white flex items-center justify-center shrink-0"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 text-[#64bd86] ${refreshingSkin ? 'animate-spin' : ''}`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={handleLogout}
                      disabled={operationsLocked}
                      title={
                        operationsLocked
                          ? 'Выход недоступен во время загрузки или игры'
                          : 'Выйти из аккаунта'
                      }
                      aria-label="Выйти из аккаунта"
                      className="mc-btn-matte p-1.5 text-zinc-400 hover:text-red-300 flex items-center justify-center shrink-0"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="w-full mt-2 space-y-1.5">
                  <div className="text-center text-xs text-zinc-400 mb-1">Гость</div>
                  <button
                    type="button"
                    onClick={() => openLoginDialog({ continueToPlay: false })}
                    className="mc-btn-matte w-full py-2 px-2.5 text-xs font-semibold text-zinc-100 flex items-center justify-center gap-1.5"
                  >
                    <LogIn className="w-3.5 h-3.5 text-[#64bd86] shrink-0" />
                    Войти через Ely.by
                  </button>
                </div>
              )}
            </div>

            {/* Seasons section: shown ONLY when there are 2+ seasons/packs! */}
            {profiles.length > 1 && (
              <>
                <div className="h-px bg-white/[0.07]" />
                <div>
                  <div className="flex items-center justify-between px-2 mb-2">
                    <span className="text-xs font-semibold text-zinc-400">Сезоны</span>
                  </div>

                  <div className="space-y-1">
                    {profiles.map((prof) => {
                      const selected =
                        (manifest?.profileId ?? state.settings.selectedProfileId) === prof.profileId;
                      return (
                        <button
                          key={prof.profileId}
                          type="button"
                          disabled={operationsLocked && !selected}
                          title={
                            operationsLocked && !selected
                              ? 'Недоступно во время загрузки или игры'
                              : undefined
                          }
                          onClick={() => {
                            if (!operationsLocked && !selected) {
                              handleSelectProfile(prof.profileId);
                            }
                          }}
                          className={`w-full text-left px-2.5 py-2 border-l-2 transition ${
                            selected
                              ? 'border-[#dfaa4c] bg-white/[0.06] text-white'
                              : operationsLocked
                                ? 'border-transparent text-zinc-300/65 cursor-not-allowed'
                                : 'border-transparent text-zinc-300 hover:text-white hover:bg-white/[0.04]'
                          }`}
                        >
                          <div className="text-xs font-semibold truncate">{prof.displayName}</div>
                          <div className="text-[11px] text-zinc-400 mt-0.5">
                            Minecraft {prof.minecraft}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {operationsLocked && (
                    <div className="px-2.5 mt-2 text-[11px] text-zinc-400 leading-snug">
                      Смена сезона недоступна во время загрузки
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {/* Frameless Bottom Utilities */}
          <div className="space-y-0.5 pt-3 border-t border-white/[0.07] mt-3">
            <button
              type="button"
              onClick={() => {
                setMapOpen(false);
                setVoiceOpen(false);
                setAdminOpen(false);
                setContentOpen((v) => !v);
              }}
              className={`mc-btn-ghost w-full py-2 px-2 text-xs font-medium flex items-center gap-2 ${
                contentOpen
                  ? 'bg-[#2f7d4e]/25 border-l-2 border-[#64bd86] text-white'
                  : 'text-zinc-200 hover:text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5 text-[#64bd86] shrink-0" />
              Шейдеры и текстуры
            </button>
            {canUseVoiceBridge && (
              <button
                type="button"
                onClick={() => {
                  setMapOpen(false);
                  setContentOpen(false);
                  setAdminOpen(false);
                  setVoiceOpen((v) => !v);
                }}
                className={`mc-btn-ghost w-full py-2 px-2 text-xs font-medium flex items-center gap-2 ${
                  voiceOpen
                    ? 'bg-[#2f7d4e]/25 border-l-2 border-[#64bd86] text-white'
                    : 'text-zinc-200 hover:text-white'
                }`}
              >
                <Headphones className="w-3.5 h-3.5 text-[#64bd86] shrink-0" />
                Голосовой чат
              </button>
            )}
            {activeServer.bluemapUrl && (
              <button
                type="button"
                onClick={() => {
                  setVoiceOpen(false);
                  setContentOpen(false);
                  setAdminOpen(false);
                  setMapOpen((v) => !v);
                }}
                className={`mc-btn-ghost w-full py-2 px-2 text-xs font-medium flex items-center gap-2 ${
                  mapOpen
                    ? 'bg-[#2f7d4e]/25 border-l-2 border-[#64bd86] text-white'
                    : 'text-zinc-200 hover:text-white'
                }`}
              >
                <MapIcon className="w-3.5 h-3.5 text-[#64bd86] shrink-0" />
                3D-карта мира
              </button>
            )}
            {canAccessAdmin && (
              <button
                type="button"
                onClick={() => {
                  setMapOpen(false);
                  setVoiceOpen(false);
                  setContentOpen(false);
                  setAdminOpen((v) => !v);
                }}
                className={`mc-btn-ghost w-full py-2 px-2 text-xs font-medium flex items-center gap-2 ${
                  adminOpen
                    ? 'bg-[#dfaa4c]/20 border-l-2 border-[#dfaa4c] text-white'
                    : 'text-amber-200/90 hover:text-white'
                }`}
              >
                <Shield className="w-3.5 h-3.5 text-[#dfaa4c] shrink-0" />
                Админ-панель
              </button>
            )}
            {canOpenInstanceFolder && (
              <button
                type="button"
                onClick={() => window.sredizemye.openInstanceFolder().catch(() => {})}
                className="mc-btn-ghost w-full py-2 px-2 text-xs font-medium text-zinc-300 hover:text-white flex items-center gap-2"
              >
                <FolderOpen className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                Папка сборки
              </button>
            )}
          </div>
        </aside>

        {/* Right Hero Canvas & Seamless Action Dock (or In-Launcher Workspace) */}
        <main className="flex-1 flex flex-col min-w-0 relative overflow-hidden">
          {adminOpen && canAccessAdmin ? (
            <ErrorBoundary scope="panel" onReset={() => setAdminOpen(false)}>
              <Suspense fallback={<PanelLoadingFallback label="Загрузка админ-панели…" />}>
                <AdminPanel
                  adminState={adminState}
                  activeProfileId={manifest?.profileId}
                  onBack={() => setAdminOpen(false)}
                  onToast={showToast}
                  onRefreshLauncherUpdates={handleCheckUpdates}
                />
              </Suspense>
            </ErrorBoundary>
          ) : contentOpen ? (
            <ErrorBoundary scope="panel" onReset={() => setContentOpen(false)}>
              <Suspense fallback={<PanelLoadingFallback label="Загрузка каталога…" />}>
                <ContentBrowserPanel
                  key={`${manifest?.instanceId ?? 'sredizemye-s1-1.21.1'}:${manifest?.minecraft ?? '1.21.1'}`}
                  instanceId={manifest?.instanceId ?? 'sredizemye-s1-1.21.1'}
                  minecraftVersion={manifest?.minecraft ?? '1.21.1'}
                  isGameRunning={state.isGameRunning}
                  onBack={() => setContentOpen(false)}
                  onToast={showToast}
                />
              </Suspense>
            </ErrorBoundary>
          ) : voiceOpen && canUseVoiceBridge ? (
            <ErrorBoundary scope="panel" onReset={() => setVoiceOpen(false)}>
              <Suspense fallback={<PanelLoadingFallback label="Загрузка голосового чата…" />}>
                <VoiceChatPanel voiceState={voiceState} onBack={() => setVoiceOpen(false)} />
              </Suspense>
            </ErrorBoundary>
          ) : mapOpen ? (
            <div className="flex-1 flex flex-col min-h-0 bg-[#0b0e0d]">
              <div className="h-11 px-4 bg-[#111514] border-b border-white/[0.08] flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => setMapOpen(false)}
                    className="mc-btn-matte px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:text-white flex items-center gap-1.5"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Назад
                  </button>
                  <MapIcon className="w-4 h-4 text-[#64bd86] shrink-0" />
                  <span className="text-xs font-bold text-white truncate">3D-карта Средиземья</span>
                  {mapState.loading && (
                    <span className="text-[11px] text-[#64bd86] bg-[#2f7d4e]/20 border border-[#64bd86]/35 px-2 py-0.5 shrink-0">
                      Загрузка…
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => window.sredizemye.reloadMapView().catch(() => {})}
                    className="mc-btn-matte px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:text-white flex items-center gap-1.5"
                    title="Обновить 3D-карту"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${mapState.loading ? 'animate-spin' : ''}`} />
                    Обновить
                  </button>
                  {activeServer.bluemapUrl && (
                    <button
                      type="button"
                      onClick={() =>
                        window.sredizemye.openExternal(activeServer.bluemapUrl!).catch(() => {})
                      }
                      className="mc-btn-matte px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:text-white flex items-center gap-1.5"
                      title="Открыть в системном браузере"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      В браузере
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setMapOpen(false)}
                    aria-label="Закрыть 3D-карту"
                    className="p-1 text-zinc-400 hover:text-white transition"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div ref={mapHostRef} className="flex-1 relative min-h-0 bg-[#0b0e0d]">
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
                  {mapState.error ? (
                    <div className="max-w-md space-y-3 bg-[#141817] border border-white/[0.1] p-5">
                      <AlertTriangle className="w-6 h-6 text-amber-400 mx-auto" />
                      <div className="text-sm font-bold text-white">Карта временно недоступна</div>
                      <p className="text-xs text-zinc-300 leading-relaxed">{mapState.error}</p>
                      <div className="flex items-center justify-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => window.sredizemye.reloadMapView().catch(() => {})}
                          className="mc-btn-play px-4 py-1.5 text-xs font-bold text-white"
                        >
                          Повторить
                        </button>
                        {activeServer.bluemapUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              window.sredizemye.openExternal(activeServer.bluemapUrl!).catch(() => {})
                            }
                            className="mc-btn-matte px-3 py-1.5 text-xs font-semibold text-zinc-200"
                          >
                            Открыть в браузере
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-zinc-400">Загрузка 3D-карты BlueMap…</div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <>
              <HeroBackground
                imageUrl={manifest?.backgroundUrl}
                videoUrl={manifest?.backgroundVideoUrl}
                feedBaseUrl={primaryFeedBaseUrl}
                timeOfDayEnabled={state.settings.timeOfDayBackground !== false}
                paused={pauseHeavyVisuals}
                unmountVideo={state.isGameRunning}
              />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0d100f]/60 via-[#0d100f]/14 to-transparent" />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#0d100f]/25 via-transparent to-[#0b0e0d]/92" />

              {/* Foreground Content — banners at top, hero block anchored bottom-left toward Play CTA */}
              <div className="relative z-10 flex-1 flex flex-col justify-between px-8 pt-5 pb-5 min-h-0 overflow-y-auto">
                {/* Top Notification Banners */}
                <div className="space-y-2 max-w-xl">
                  {state.launcherUpdate?.available && (
                    <div className="bg-[#121915]/90 backdrop-blur-md border-l-2 border-[#64bd86] px-3.5 py-2.5 flex items-center justify-between gap-3 shadow-lg">
                      <div className="flex items-center gap-2 text-xs text-zinc-100">
                        <Download className="w-4 h-4 text-[#64bd86] shrink-0" />
                        <span>
                          Доступно обновление лаунчера{' '}
                          <strong className="text-white">v{state.launcherUpdate.latestVersion}</strong>
                        </span>
                      </div>
                      {operationsLocked ? (
                        <span className="text-xs text-zinc-400 shrink-0">Установится после загрузки</span>
                      ) : (
                        <button
                          type="button"
                          disabled={applyingUpdate}
                          onClick={handleApplyLauncherUpdate}
                          className="mc-btn-play px-3 py-1 text-xs font-bold text-white shrink-0"
                        >
                          {applyingUpdate ? 'Загрузка…' : 'Установить'}
                        </button>
                      )}
                    </div>
                  )}

                  {hasPackUpdate && !isBusy && (
                    <div className="bg-[#141a16]/90 backdrop-blur-md border-l-2 border-[#64bd86] px-3.5 py-2 flex items-center gap-2.5 text-xs text-zinc-100 shadow-lg">
                      <Sparkles className="w-4 h-4 text-[#64bd86] shrink-0" />
                      <div>
                        <strong>Обновление сборки v{diff!.latestVersion}</strong>:{' '}
                        {diff!.minecraftChanged && `MC ${manifest?.minecraft} · `}
                        {diff!.loaderChanged &&
                          `${formatLoaderLabel(manifest?.loader.type, manifest?.loader.version)} · `}
                        {diff!.addedMods.length > 0 && `+${diff!.addedMods.length} мод. `}
                        {diff!.updatedMods.length > 0 && `обновлено ${diff!.updatedMods.length} `}
                        {diff!.removedMods.length > 0 && `удалено ${diff!.removedMods.length} `}
                        — установится при запуске.
                      </div>
                    </div>
                  )}

                  {state.weakPcAdvice && !state.isGameRunning && (
                    <div className="bg-[#181611]/92 backdrop-blur-md border-l-2 border-[#dfaa4c] px-3.5 py-2.5 flex items-center justify-between gap-3 shadow-lg">
                      <div className="flex items-start gap-2.5 min-w-0 text-xs text-zinc-100">
                        <Cpu className="w-4 h-4 text-[#dfaa4c] shrink-0 mt-0.5" />
                        <div className="min-w-0 leading-snug">
                          <div className="font-semibold text-white">
                            {state.weakPcAdvice.reason}
                            {state.weakPcAdvice.gpuName ? ` (${state.weakPcAdvice.gpuName})` : ''}
                          </div>
                          <div className="text-[11px] text-zinc-300 mt-0.5">
                            Рекомендуем пресет «Слабый ПК» — повысит FPS и уберёт фризы
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={applyingWeakPreset || operationsLocked}
                          onClick={handleApplyWeakPcBanner}
                          className="mc-btn-play px-3 py-1 text-xs font-bold text-white disabled:opacity-45"
                        >
                          {applyingWeakPreset ? 'Применение…' : 'Включить «Слабый ПК»'}
                        </button>
                        <button
                          type="button"
                          onClick={handleDismissWeakPcBanner}
                          aria-label="Скрыть рекомендацию"
                          title="Скрыть рекомендацию"
                          className="p-1 text-zinc-400 hover:text-white transition"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {state.offlineModeBanner && (
                    <div className="bg-[#141716]/88 backdrop-blur-md border-l-2 border-amber-400/80 px-3.5 py-2 flex items-center justify-between gap-3 text-xs text-zinc-200">
                      <div className="flex items-center gap-2 min-w-0">
                        <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span>{state.offlineModeBanner}</span>
                      </div>
                      <button
                        type="button"
                        onClick={handleCheckUpdates}
                        disabled={checkingUpdates || isBusy}
                        className="text-xs font-semibold text-[#64bd86] hover:text-[#89d6a7] underline shrink-0"
                      >
                        Проверить снова
                      </button>
                    </div>
                  )}

                  {state.displacedMods.length > 0 && (
                    <div className="bg-[#1d1510]/90 backdrop-blur-md border-l-2 border-amber-400 px-3.5 py-2 text-xs text-amber-100">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span className="truncate">
                            {state.displacedMods.length === 1
                              ? `Мод ${state.displacedMods[0]} отключён — его нет на сервере`
                              : `Отключено сторонних модов: ${state.displacedMods.length} — их нет на сервере`}
                          </span>
                        </div>
                        {state.displacedMods.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setDisplacedExpanded((v) => !v)}
                            aria-expanded={displacedExpanded}
                            className="text-xs font-semibold text-amber-300 hover:text-white underline shrink-0"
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

                <div className="mt-auto pt-6 max-w-lg space-y-4">
                  {/* Brand Title + Single Crisp Subtitle */}
                  <div className="space-y-1.5">
                    {manifest?.wordmarkUrl === '' ||
                    (!manifest?.wordmarkUrl &&
                      manifest?.displayName &&
                      manifest.displayName !== 'Средиземье') ? (
                      <h1 className="text-4xl font-black tracking-tight text-white drop-shadow-[0_3px_12px_rgba(0,0,0,0.92)]">
                        {manifest?.displayName || 'Средиземье'}
                      </h1>
                    ) : (
                      <h1>
                        <Wordmark
                          src={manifest?.wordmarkUrl}
                          alt={manifest?.displayName || 'СРЕДИЗЕМЬЕ'}
                          className="max-w-[25rem] w-full drop-shadow-lg"
                        />
                      </h1>
                    )}
                    <p className="text-sm text-[#eef1ef]/90 font-medium drop-shadow-[0_2px_8px_rgba(0,0,0,0.92)]">
                      {manifest?.subtitle || 'Дирижабли, заводы Create, 3D-карта и голосовой чат'}
                    </p>
                  </div>

                  {/* Live Server Status + Online Friend Head Avatars */}
                  <div className="inline-flex flex-wrap items-center gap-3 bg-[#0d1110]/68 backdrop-blur-md px-3.5 py-2 border border-white/[0.08]">
                    <span
                      className={`w-2.5 h-2.5 rotate-45 shrink-0 ${
                        ping?.online
                          ? 'bg-[#4fb075] shadow-[0_0_10px_rgba(79,176,117,0.85)]'
                          : 'bg-zinc-500'
                      }`}
                    />
                    {ping?.online ? (
                      <>
                        <span className="text-xs font-semibold text-white">Сервер онлайн</span>
                        <span className="text-zinc-500">·</span>
                        <span className="text-xs font-semibold text-[#64bd86]">
                          {ping.playersOnline} / {ping.playersMax}
                        </span>
                        {shownSamplePlayers.length > 0 && (
                          <div className="flex items-center gap-1" aria-label="Игроки онлайн">
                            {shownSamplePlayers.map((pl) => (
                              <PlayerHeadAvatar key={pl.id || pl.name} name={pl.name} size={22} />
                            ))}
                            {hiddenOnlineCount > 0 && (
                              <span className="text-[11px] text-zinc-400 pl-0.5">
                                +{hiddenOnlineCount}
                              </span>
                            )}
                          </div>
                        )}
                        {ping.latencyMs !== undefined && (
                          <>
                            <span className="text-zinc-600">·</span>
                            <span className="text-zinc-400 font-mono text-[11px]">{ping.latencyMs} мс</span>
                          </>
                        )}
                      </>
                    ) : (
                      <div className="flex items-center gap-2.5 text-xs">
                        <span className="font-medium text-zinc-200">
                          {ping?.error || 'Проверка сервера…'}
                        </span>
                        <button
                          type="button"
                          onClick={handlePingRetry}
                          disabled={pingingServer}
                          className="text-xs font-semibold text-[#64bd86] hover:text-[#89d6a7] underline"
                        >
                          {pingingServer ? 'Проверка…' : 'Проверить снова'}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Useful "Что нового" Changelog Block */}
                  {changelogItems ? (
                    <div className="pl-3 border-l-2 border-[#dfaa4c]/65 space-y-1 max-w-md drop-shadow-[0_1px_6px_rgba(0,0,0,0.95)]">
                      <div className="text-xs font-semibold text-[#f0cb79]">
                        Что нового · v{manifest?.version ?? state.installedVersion ?? state.appVersion}
                      </div>
                      <ul className="space-y-0.5 text-xs text-zinc-200/90 leading-snug">
                        {changelogItems.slice(0, 3).map((item, idx) => (
                          <li key={idx}>• {item}</li>
                        ))}
                      </ul>
                    </div>
                  ) : manifest?.announcement ? (
                    <p className="text-xs text-zinc-200/85 leading-relaxed max-w-md pl-3 border-l-2 border-[#dfaa4c]/65 drop-shadow-[0_1px_6px_rgba(0,0,0,0.95)]">
                      {manifest.announcement}
                    </p>
                  ) : null}
                </div>
              </div>

              {/* Seamless Matte Bottom Action Dock */}
              <footer className="relative z-10 bg-[#0d1110]/86 backdrop-blur-md border-t border-white/[0.08] px-8 py-4 flex items-center gap-6 shrink-0">
                {/* Status & Progress Column */}
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span
                      className={`font-semibold ${
                        progress.stage === 'error'
                          ? 'text-red-300'
                          : progress.stage === 'running'
                            ? 'text-[#64bd86]'
                            : 'text-zinc-100'
                      }`}
                    >
                      {statusHeadline}
                    </span>

                    <div className="flex items-center gap-2.5 shrink-0">
                      {isBusy && etaText && (
                        <span className="text-xs font-semibold text-[#64bd86] font-mono">{etaText}</span>
                      )}
                      {progress.stage === 'error' && (
                        <button
                          type="button"
                          onClick={() => setLogsOpen(true)}
                          className="text-xs font-semibold text-[#64bd86] hover:text-[#89d6a7] underline"
                        >
                          Открыть журнал
                        </button>
                      )}
                    </div>
                  </div>

                  {showProgressBar && (
                    <div
                      role="progressbar"
                      aria-label={progress.message}
                      aria-valuenow={isIndeterminate ? undefined : progressPercent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="mc-xp-track h-2.5 w-full overflow-hidden"
                    >
                      {isIndeterminate ? (
                        <div className="h-full mc-xp-indeterminate" />
                      ) : (
                        <div
                          className={`h-full transition-all duration-150 ${
                            progress.stage === 'error' ? 'bg-red-600' : 'mc-xp-fill'
                          }`}
                          style={{ width: `${progressPercent}%` }}
                        />
                      )}
                    </div>
                  )}

                  {(progress.detail || progress.source || progress.bytesTotal || progress.speedBps) && (
                    <div className="flex items-center justify-between gap-3 text-[11px] text-zinc-400">
                      <span
                        className={
                          progress.stage === 'error'
                            ? 'text-red-200 whitespace-normal break-words'
                            : 'truncate'
                        }
                      >
                        {progress.detail ?? ''}
                      </span>
                      <div className="flex items-center gap-2 font-mono shrink-0">
                        {progress.source && <span className="text-zinc-300">{progress.source}</span>}
                        {progress.speedBps && progress.speedBps > 0 ? (
                          <span className="text-zinc-300">
                            {(progress.speedBps / (1024 * 1024)).toFixed(1)} МБ/с
                          </span>
                        ) : null}
                        {progress.bytesTotal ? (
                          <span className="text-zinc-500">
                            {formatBytes(progress.bytesDownloaded)} / {formatBytes(progress.bytesTotal)}
                          </span>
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
                      onClick={() => window.sredizemye.cancelLaunch().catch(() => {})}
                      className="mc-btn-matte px-4 py-3.5 text-xs font-semibold text-zinc-200"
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
                            window.sredizemye.killGame().catch(() => {});
                          }}
                          className="mc-btn-danger px-3 py-1.5 text-xs font-bold text-white"
                        >
                          Да
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmKill(false)}
                          className="mc-btn-matte px-3 py-1.5 text-xs font-semibold text-zinc-200"
                        >
                          Нет
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <div className="px-5 py-3.5 bg-[#2f7d4e]/25 border border-[#64bd86]/45 text-sm font-bold text-[#89d6a7] flex items-center gap-2">
                          <Gamepad2 className="w-4 h-4" />
                          Игра запущена
                        </div>
                        <button
                          type="button"
                          onClick={() => setConfirmKill(true)}
                          title="Принудительно завершить процесс Minecraft"
                          className="mc-btn-matte px-3.5 py-3.5 text-xs font-semibold text-red-300 hover:text-red-200 flex items-center gap-1.5"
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
                      className="mc-btn-play px-8 py-3.5 text-base font-black tracking-[0.14em] text-white flex items-center gap-3 min-w-[244px] justify-center"
                    >
                      <HexPlayIcon className="w-7 h-7 shrink-0" />
                      {primaryCtaLabel}
                    </button>
                  )}
                </div>
              </footer>
            </>
          )}
        </main>
      </div>

      {/* Toast (kept inside left sidebar when native WebContentsView map is open so it is never occluded) */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed z-50 mc-panel border-l-2 border-l-[#64bd86] px-3.5 py-2.5 text-xs font-semibold text-zinc-100 ${
            mapOpen ? 'bottom-4 left-3 w-[176px]' : 'bottom-24 right-6'
          }`}
        >
          {toast}
        </div>
      )}

      {/* Modals & Drawers */}
      {loginOpen && (
        <Suspense fallback={null}>
          <LoginModal
            open={loginOpen}
            authMode={manifest?.authMode}
            initialUsername={loginInitialUser}
            initialNotice={loginInitialNotice}
            onClose={() => {
              setLoginOpen(false);
              pendingPlayAfterLoginRef.current = false;
            }}
            onSuccess={() => {
              if (pendingPlayAfterLoginRef.current) {
                pendingPlayAfterLoginRef.current = false;
                executePlay();
              }
            }}
            onLoginEly={(u, p, t) =>
              window.sredizemye.loginEly({ username: u, password: p, totpToken: t })
            }
            onLoginOffline={(u) => window.sredizemye.loginOffline(u)}
            onOpenExternal={(url) => window.sredizemye.openExternal(url).catch(() => {})}
          />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            settings={state.settings}
            totalRamMb={state.totalRamMb}
            recommendedRamMb={manifest?.recommendedRamMb ?? 6144}
            isGameRunning={state.isGameRunning}
            weakPcAdvice={state.weakPcAdvice}
            technicalInfo={{
              profileName: manifest?.displayName ?? 'Средиземье',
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
            onApplyGraphicsPreset={handleApplyGraphicsPreset}
            onRepair={handleRepairPack}
            onExportDiagnostics={handleExportDiagnostics}
            canOpenInstanceFolder={canOpenInstanceFolder}
            onOpenFolder={() => window.sredizemye.openInstanceFolder().catch(() => {})}
            onOpenScreenshotsGallery={() => setScreenshotsOpen(true)}
            onToast={showToast}
          />
        </Suspense>
      )}

      {logsOpen && (
        <Suspense fallback={null}>
          <LogsDrawer
            open={logsOpen}
            onClose={() => setLogsOpen(false)}
            logs={logs}
            onExportDiagnostics={handleExportDiagnostics}
            onOpenPerfReport={() => {
              setPerfReportPreset({ category: 'low-fps', trigger: 'manual' });
              setPerfReportOpen(true);
            }}
            onToast={showToast}
          />
        </Suspense>
      )}

      {state.lastCrash && (
        <Suspense fallback={null}>
          <CrashModal
            crash={state.lastCrash}
            onClose={handleClearCrash}
            onExportDiagnostics={handleExportDiagnostics}
            onSendCrashReport={() => {
              setPerfReportPreset({ category: 'crash', trigger: 'crash' });
              setPerfReportOpen(true);
            }}
            onRepair={handleRepairPack}
            onApplyQuickFix={handleApplyCrashQuickFix}
            onOpenLogs={() => setLogsOpen(true)}
            onToast={showToast}
          />
        </Suspense>
      )}

      {perfReportOpen && (
        <Suspense fallback={null}>
          <PerfReportModal
            open={perfReportOpen}
            onClose={() => setPerfReportOpen(false)}
            initialCategory={perfReportPreset.category}
            initialTrigger={perfReportPreset.trigger}
            autoSendEnabled={Boolean(state.settings.btTelemetryAutoSend)}
            onToggleAutoSend={async (enabled) => {
              await window.sredizemye.updateSettings({ btTelemetryAutoSend: enabled });
            }}
            onExportDiagnostics={handleExportDiagnostics}
            onToast={showToast}
          />
        </Suspense>
      )}

      {miniGameOpen && (
        <ErrorBoundary scope="panel" onReset={() => setMiniGameOpen(false)}>
          <Suspense fallback={null}>
            <BlockExpressModal
              open={miniGameOpen}
              onClose={() => setMiniGameOpen(false)}
              progress={progress}
              isPreparingGame={isPreparingGame}
              skinDataUrl={state.account?.skinDataUrl}
              capeDataUrl={state.account?.capeDataUrl}
              skinModel={state.account?.skinModel ?? 'classic'}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {screenshotsOpen && (
        <ErrorBoundary scope="panel" onReset={() => setScreenshotsOpen(false)}>
          <Suspense fallback={null}>
            <ScreenshotGalleryModal
              open={screenshotsOpen}
              profileId={manifest?.profileId}
              onClose={() => setScreenshotsOpen(false)}
              onOpenFolder={() => window.sredizemye.openScreenshotsFolder()}
              onToast={showToast}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
};
