import { GRAPHICS } from '../shared/graphics';
import { isMapLocked } from '../shared/map-access';
import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, Bell, Cpu, Download, ExternalLink, Map as MapIcon, RefreshCw, WifiOff, X } from 'lucide-react';
import { LauncherHeader, type QuickPanel, type Workspace } from './components/LauncherHeader';
import { AccountPanel, HelpPanel, Panel, SkinViewer3D } from './components/QuickPanels';
import { LaunchControls, ServerLine } from './components/LaunchControls';
import type { SettingsSection } from './components/SettingsModal';
import { PackChanges } from './components/PackChanges';
import { SessionReview } from './components/SessionReview';
import { WorldBar } from './components/WorldBar';
import './navigation.css';
import type {
  AdminBridgeState,
  AppBootstrapState,
  CrashQuickFixId,
  DiagReportCategory,
  DiagReportTrigger,
  LaunchProgress,
  LaunchDestination,
  MapViewState,
  VoiceBridgeState,
} from '../shared/types';
import {
  APP_NAME,
  DEFAULT_SERVER,
  isAdminAccount,
  isVoiceBridgeAllowedAccount,
} from '../shared/constants';
import logoImg from './assets/logo.png';
import { ErrorBoundary } from './components/ErrorBoundary';
import { launchSummary } from './utils/launch-summary';
import { Airship, Foothills, ForestSymbols, Snowfall } from './components/ForestVignette';
import { useServerStatus } from './hooks/useServerStatus';
import { useWindowActive } from './hooks/useWindowActive';
import { HeroBackground, usesFortressScene } from './components/HeroBackground';
import { lightingMode, resolveLighting } from './utils/lighting';
import { WinterWordmark } from './components/WinterWordmark';
import { FriendsDialog, type PeopleView } from './components/FriendsDialog';
import { TelegramLinks } from './components/TelegramLinks';

// Keep workspace panels outside the startup bundle.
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
const ScreenshotGallery = React.lazy(() =>
  import('./components/ScreenshotGallery').then((m) => ({
    default: m.ScreenshotGallery,
  })),
);

function isDefaultBundledWordmark(url?: string): boolean {
  return !url || /\/wordmark-moss\.(png|webp)(\?.*|#.*)?$/i.test(url.trim());
}

function Wordmark({
  className,
  src,
  alt = 'СРЕДИЗЕМЬЕ',
  home = false,
}: {
  home?: boolean;
  className: string;
  src?: string;
  alt?: string;
}) {
  const [failed, setFailed] = useState<string>();
  if (!src || isDefaultBundledWordmark(src) || src === failed) return <WinterWordmark label={alt} home={home} />;
  return (
    <img
      src={src.trim()}
      alt={alt}
      className={`block object-contain object-left max-h-16 w-auto ${className}`}
      onError={() => setFailed(src)}
    />
  );
}

const PanelLoadingFallback: React.FC<{ label?: string }> = ({ label = 'Загрузка…' }) => (
  <div role="status" className="flex-1 flex items-center justify-center bg-[#0d1927] text-sm text-zinc-400">
    {label}
  </div>
);

function formatLoaderLabel(type?: string, version?: string): string {
  if (!type || type === 'vanilla') return 'Vanilla';
  const pretty =
    type === 'neoforge' ? 'NeoForge' : type === 'fabric' ? 'Fabric' : type === 'forge' ? 'Forge' : type;
  return version ? `${pretty} ${version}` : pretty;
}

export const App: React.FC = () => {
  const windowActive = useWindowActive();
  const [state, setState] = useState<AppBootstrapState | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [progress, setProgress] = useState<LaunchProgress>({
    stage: 'idle',
    message: 'Готов к запуску',
    percent: 0,
  });
  const [newsOpen, setNewsOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginInitialUser, setLoginInitialUser] = useState('');
  const [loginInitialNotice, setLoginInitialNotice] = useState<string | null>(null);
  const [settingsPage, setSettingsPage] = useState<SettingsSection | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [people, setPeople] = useState<PeopleView | null>(null);
  const [panel, setPanel] = useState<QuickPanel | null>(null);
  const [workspace, setWorkspace] = useState<Workspace>('home');
  const mapLocked = isMapLocked(progress, state?.isGameRunning);
  const mapSelected = workspace === 'map';
  const mapOpen = mapSelected && !mapLocked;
  const onHome = workspace === 'home';
  const closePanel = () => setPanel(null);
  const home = () => setWorkspace('home');
  useEffect(() => {
    setPeople(null);
    setPanel(null);
    setNewsOpen(false);
  }, [state?.account?.uuid, state?.activeManifest?.profileId]);
  // A refresh may remove the last news item while the history dialog is open.
  const hasNews = Boolean(state?.activeManifest?.changelog?.length || state?.activeManifest?.announcement);
  useEffect(() => {
    if (!hasNews) setNewsOpen(false);
  }, [hasNews]);
  useEffect(() => {
    if (!state?.lastSession && panel === 'session') setPanel(null);
    if ((!state?.updateDiff?.available || state.packProblem) && panel === 'changes') setPanel(null);
  }, [state?.lastSession, state?.updateDiff?.available, state?.packProblem, panel]);
  const [perfReportOpen, setPerfReportOpen] = useState(false);
  const [perfReportPreset, setPerfReportPreset] = useState<{
    category: DiagReportCategory;
    trigger: DiagReportTrigger;
  }>({ category: 'low-fps', trigger: 'manual' });
  const [refreshingSkin, setRefreshingSkin] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [applyingWeakPreset, setApplyingWeakPreset] = useState(false);
  const [confirmKill, setConfirmKill] = useState(false);
  const [displacedExpanded, setDisplacedExpanded] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [mapState, setMapState] = useState<MapViewState>({ loading: false, error: null });
  const heroRef = useRef<HTMLDivElement>(null);
  const [runOrigin, setRunOrigin] = useState<DOMRect | null>(null);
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
  const playRequested = useRef(false);
  const pendingPlayAfterLoginRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const pendingDestination = useRef<LaunchDestination | undefined>(undefined);
  const bootstrapVersion = useRef(0);
  const [toast, setToast] = useState<string | null>(null);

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
    };
  }, []);

  const fetchBootstrap = useCallback(async () => {
    const api = window.sredizemye;
    if (!api) {
      setBootstrapError('Мост IPC лаунчера недоступен. Перезапустите приложение.');
      return;
    }
    const version = ++bootstrapVersion.current;
    setBootstrapError(null);
    try {
      const st = await api.getBootstrapState();
      if (!mountedRef.current || bootstrapVersion.current !== version) return;
      setState(st);
      setProgress(st.progress);
      if (typeof st.isWindowMaximized === 'boolean') {
        setIsMaximized(st.isWindowMaximized);
      }
      wasGameRunningRef.current = st.isGameRunning;
      wasWindowReadyRef.current = st.isGameWindowReady;
    } catch (err) {
      if (!mountedRef.current || bootstrapVersion.current !== version) return;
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

    void fetchBootstrap();
    const offProg = api.onProgress((p) => {
      if (p.stage === 'error') setRunOrigin(null);
      setProgress(p);
    });
    const offState = api.onStateChanged((st) => {
      bootstrapVersion.current++;
      setState(st);
      setProgress(st.progress);
      if (typeof st.isWindowMaximized === 'boolean') {
        setIsMaximized(st.isWindowMaximized);
      }
      if (!st.isGameRunning) {
        setConfirmKill(false);
      }
      const started = st.isGameRunning && !wasGameRunningRef.current;
      if (st.lastCrash || (st.isGameWindowReady && !wasWindowReadyRef.current)) setRunOrigin(null);
      setWorkspace(page => {
        if (started && page === 'voice') return 'home';
        if (page === 'voice' && !isVoiceBridgeAllowedAccount(st.account)) return 'home';
        if (page === 'admin' && !isAdminAccount(st.account)) return 'home';
        return page;
      });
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
      bootstrapVersion.current++;
      offProg();
      offState();
      offMap();
      offVoice();
      offAdmin();
      offWinState?.();
    };
  }, [fetchBootstrap]);

  const activeServer = state?.activeManifest?.server ?? DEFAULT_SERVER;
  const canUseVoiceBridge = isVoiceBridgeAllowedAccount(state?.account);
  const canAccessAdmin = isAdminAccount(state?.account);
  useEffect(()=>{
    if (!canAccessAdmin || workspace!=='admin') setAdminState({status:'disconnected',error:null,snapshot:null});
  },[canAccessAdmin,workspace,state?.account?.uuid,state?.activeManifest?.profileId]);
  const canOpenInstanceFolder = canAccessAdmin;
  const activeBluemapUrl = activeServer.bluemapUrl;

  useEffect(() => {
    document.title = state?.activeManifest?.displayName || APP_NAME;
  }, [state?.activeManifest?.displayName]);

  useEffect(() => {
    const api = window.sredizemye;
    if (!api) return;
    if (!mapOpen || !activeBluemapUrl) {
      if (mapSelected) setWorkspace('home');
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
  }, [mapSelected, mapOpen, activeBluemapUrl]);

  const theme = lightingMode(state?.settings);
  const [hour, setHour] = useState(() => new Date().getHours());
  const lighting = resolveLighting(theme, hour);
  useEffect(() => {
    if (theme !== 'auto') return;
    const sync = () => setHour(new Date().getHours());
    sync();
    const timer = window.setInterval(sync, 60_000);
    window.addEventListener('focus', sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', sync);
    };
  }, [theme]);
  const playerDialogOpen =
    newsOpen ||
    Boolean(settingsPage || panel) ||
    logsOpen ||
    Boolean(people) ||
    perfReportOpen ||
    loginOpen ||
    Boolean(runOrigin);
  // Let the player finish editing before presenting a crash. Only one dialog should own Escape.
  const anyModalOpen = playerDialogOpen || Boolean(state?.lastCrash);

  const { ping, refresh: refreshServer, checking: checkingServer } = useServerStatus(
    state ? JSON.stringify([state.account?.uuid, state.activeManifest?.profileId, state.activeManifest?.instanceId, activeServer.host, activeServer.port, state.isGameRunning]) : '',
    windowActive && (Boolean(people) || (onHome && !anyModalOpen && !state?.isGameRunning)),
    state?.serverPing ?? null,
  );
  const hasMapOverlay = anyModalOpen || Boolean(mapState.error);

  useEffect(() => {
    if (!mapOpen) return;
    window.sredizemye?.setMapViewVisible(!hasMapOverlay).catch(() => {});
  }, [mapOpen, hasMapOverlay]);

  useEffect(() => {
    if (!state || anyModalOpen) return;
    const keydown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      if (e.key === 'Escape' && confirmKill) {
        e.preventDefault();
        setConfirmKill(false);
      } else if (e.key === 'Escape' && !onHome && !(e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]'))) {
        e.preventDefault();
        setWorkspace('home');
      } else if ((e.ctrlKey || e.metaKey) && e.code === 'Comma') {
        e.preventDefault();
        setSettingsPage('Графика');
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [Boolean(state), anyModalOpen, onHome, confirmKill]);
  const isBusy =
    applyingUpdate ||
    (progress.stage !== 'idle' && progress.stage !== 'error' && progress.stage !== 'running');
  const isPreparingGame = isBusy || (Boolean(state?.isGameRunning) && !state?.isGameWindowReady);

  const openLoginDialog = useCallback(
    (opts?: { continueToPlay?: boolean; destination?: LaunchDestination; username?: string; notice?: string | null }) => {
      pendingPlayAfterLoginRef.current = Boolean(opts?.continueToPlay);
      pendingDestination.current = opts?.destination;
      setLoginInitialUser(opts?.username ?? '');
      setLoginInitialNotice(opts?.notice ?? null);
      setLoginOpen(true);
    },
    [],
  );

  const executePlay = useCallback(async (destination?: LaunchDestination) => {
    if (playRequested.current) return;
    playRequested.current = true;
    try {
      const res = await window.sredizemye.play(destination);
      if (!mountedRef.current) return;
      if (res.sessionExpired) {
        openLoginDialog({
          continueToPlay: true, destination,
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
    } finally {
      playRequested.current = false;
    }
  }, [openLoginDialog, showToast, state?.account?.username]);

  const handlePlayClick = async (destination?: LaunchDestination) => {
    if (!state || isBusy || state.isGameRunning) return;
    if (!state.account) {
      openLoginDialog({ continueToPlay: true, destination });
      return;
    }
    await executePlay(destination);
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
      const next = await window.sredizemye.checkForUpdates();
      if (mountedRef.current) {
        showToast(next.offlineModeBanner || (next.launcherUpdate?.available
          ? 'Доступно обновление лаунчера'
          : next.updateDiff?.available ? 'Доступна сборка ' + next.updateDiff.latestVersion
          : next.launcherUpdate?.error ? 'Сборка проверена. Версию лаунчера проверить не удалось.'
          : 'Установлены последние версии сборки и лаунчера'));
      }
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'Ошибка проверки обновлений');
      }
    } finally {
      if (mountedRef.current) setCheckingUpdates(false);
    }
  }, [checkingUpdates, showToast]);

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

  const handleApplyWeakPcBanner = useCallback(async () => {
    if (applyingWeakPreset || isBusy || state?.isGameRunning) return;
    setApplyingWeakPreset(true);
    try {
      const preset = state?.weakPcAdvice?.recommendedPreset ?? 'low';
      const res = await window.sredizemye.applyGraphicsPreset(preset);
      if (!mountedRef.current) return;
      if (res.ok) {
        showToast(
          `Включён режим «${GRAPHICS[preset].label}» · ${Math.round(res.ramMb / 1024)} ГБ памяти`,
        );
      } else {
        showToast(res.error || 'Не удалось применить пресет');
      }
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'Ошибка применения пресета');
      }
    } finally {
      if (mountedRef.current) setApplyingWeakPreset(false);
    }
  }, [applyingWeakPreset, isBusy, showToast, state?.isGameRunning, state?.weakPcAdvice]);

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
  // Older signed manifests may still carry the retired default tagline.
  const subtitle = manifest?.subtitle?.trim();
  const { modCount, modsBytes } = manifestStats;
  const diff = state.updateDiff;
  const isMac = state.platform === 'darwin';
  const operationsLocked = isBusy || state.isGameRunning;
  const hasPackUpdate = Boolean(diff?.available && state.installedSequence > 0);
  const isFirstInstall = !state.installedVersion;
  const openingGame = state.isGameRunning && !state.isGameWindowReady;
  const { retry: needsDownloadRetry, status: statusHeadline, action } = launchSummary({
    firstInstall: isFirstInstall,
    packProblem: state.packProblem,
    launcherUpdateAvailable: state.launcherUpdate?.available,
    offline: Boolean(state.offlineModeBanner),
    signedIn: Boolean(state.account),
    packBytes: manifest ? modsBytes : null,
    nextVersion: hasPackUpdate ? diff?.latestVersion : undefined,
    quickConnect: Boolean(state.settings.quickPlayOnLaunch),
    progress,
  });
  const primaryCtaLabel = needsDownloadRetry && checkingUpdates ? 'Проверяем…' : action;
  const packDetails = hasPackUpdate && diff ? [
    diff.loaderChanged && formatLoaderLabel(manifest?.loader.type, manifest?.loader.version),
    diff.addedMods.length > 0 && `Добавлено модов: ${diff.addedMods.length}`,
    diff.updatedMods.length > 0 && `Обновлено: ${diff.updatedMods.length}`,
    diff.removedMods.length > 0 && `Удалено: ${diff.removedMods.length}`,
  ].filter(Boolean).join(' · ') : '';

  const fortressScene = usesFortressScene(manifest?.backgroundUrl, manifest?.backgroundVideoUrl);
  const pauseAnimations = !windowActive || state.isGameRunning;
  const pauseHeavyVisuals = pauseAnimations || anyModalOpen || !onHome;
  const canShowFriends = Boolean(state.account && manifest);
  const notices = [
    state.launcherUpdate?.available && !applyingUpdate && 'Обновление лаунчера',
    state.offlineModeBanner && !needsDownloadRetry && 'Нет связи с обновлениями',
    state.displacedMods.length > 0 && 'Отключённые моды',
    state.weakPcAdvice && !operationsLocked && 'Совет по графике',
  ].filter(Boolean);
  const showNotice = panel === 'notices';
  const ready = !isFirstInstall && !hasPackUpdate && !needsDownloadRetry && state.account && progress.stage === 'idle';
  const needsLauncher = state.packProblem === 'launcher-required' && state.launcherUpdate?.available;
  const launchControls = (
    <LaunchControls progress={progress} opening={openingGame} busy={isBusy} running={state.isGameRunning}
      checking={checkingUpdates} confirmKill={confirmKill} setConfirmKill={setConfirmKill}
      onError={showToast} onLogs={() => setLogsOpen(true)}
      ping={ping} quickConnect={Boolean(state.settings.quickPlayOnLaunch)}
      lastSession={state.lastSession} onSession={() => setPanel('session')}
      onChanges={hasPackUpdate && manifest ? () => setPanel('changes') : undefined}
      onMenuOnce={() => void handlePlayClick('menu')}
      onRun={onHome && !applyingUpdate && !state.isGameRunning ? () => {
        const canvas = heroRef.current?.querySelector('canvas.home-avatar');
        if (canvas) setRunOrigin(canvas.getBoundingClientRect());
      } : undefined}
      onPlay={needsLauncher ? () => setPanel('notices') : needsDownloadRetry ? handleCheckUpdates : () => void handlePlayClick()}
      retry={needsDownloadRetry} action={primaryCtaLabel} headline={statusHeadline}
      mode={ready ? (state.settings.quickPlayOnLaunch ? 'server' : 'menu') : undefined}
      detail={needsDownloadRetry ? state.offlineModeBanner : progress.stage === 'error' ? progress.detail : packDetails}/>
  );

  return (
    <div className="winter-launcher" data-light={lighting} data-resting={pauseAnimations}>
      <ForestSymbols/>
      <div className="launch-scene" data-run={Boolean(runOrigin)} data-quiet={Boolean(state.settings.reduceEffects)} data-paused={pauseHeavyVisuals} data-launching={operationsLocked}>
        {onHome && (
          <div className="landscape" aria-hidden="true">
            <div className={fortressScene ? 'fortress-film' : 'absolute inset-0'}>
              <HeroBackground
                phase={lighting}
                imageUrl={manifest?.backgroundUrl}
                videoUrl={manifest?.backgroundVideoUrl}
                paused={pauseHeavyVisuals}
                unmountVideo={state.isGameRunning || state.settings.reduceEffects}
              />
            </div>
            <div className="winter-shade" />
            {fortressScene && <>
              <div className="polar-sky"/>
              <Foothills/>
              <Airship/>
              {!state.settings.reduceEffects && <Snowfall/>}
            </>}
          </div>
        )}
        <LauncherHeader isMac={isMac} maximized={isMaximized} workspace={workspace} account={state.account}
          hasMap={Boolean(activeBluemapUrl)} mapLocked={mapLocked} navigate={setWorkspace} toggleMaximize={handleToggleMaximize}
          showSettings={() => setSettingsPage('Графика')} showHelp={() => setPanel('help')}
          showAccount={() => state.account ? setPanel('profile') : openLoginDialog()}/>
        <main className="launch-workspace" data-page={workspace}>
          {workspace === 'admin' && canAccessAdmin ? (
            <ErrorBoundary scope="panel" onReset={home}>
              <Suspense fallback={<PanelLoadingFallback label="Загрузка админ-панели…" />}>
                <AdminPanel
                  key={JSON.stringify([state.account?.uuid,manifest?.profileId,manifest?.instanceId])}
                  active={windowActive && !anyModalOpen}
                  adminState={adminState}
                  activeProfileId={manifest?.profileId}
                  onBack={home}
                  onToast={showToast}
                  onRefreshLauncherUpdates={handleCheckUpdates}
                />
              </Suspense>
            </ErrorBoundary>
          ) : workspace === 'gallery' ? (
            <ErrorBoundary scope="panel" onReset={home}>
              <Suspense fallback={<PanelLoadingFallback label="Загрузка галереи…" />}>
                <ScreenshotGallery key={manifest?.instanceId ?? 'default'} profileId={manifest?.profileId}
                  onToast={showToast} isMac={isMac} active={!anyModalOpen} />
              </Suspense>
            </ErrorBoundary>
          ) : workspace === 'content' ? (
            <ErrorBoundary scope="panel" onReset={home}>
              <Suspense fallback={<PanelLoadingFallback label="Загрузка каталога…" />}>
                <ContentBrowserPanel
                  key={`${manifest?.instanceId ?? 'sredizemye-s1-1.21.1'}:${manifest?.minecraft ?? '1.21.1'}`}
                  instanceId={manifest?.instanceId ?? 'sredizemye-s1-1.21.1'}
                  minecraftVersion={manifest?.minecraft ?? '1.21.1'}
                  locked={operationsLocked}
                  onToast={showToast}
                />
              </Suspense>
            </ErrorBoundary>
          ) : workspace === 'voice' && canUseVoiceBridge ? (
            <ErrorBoundary scope="panel" onReset={home}>
              <Suspense fallback={<PanelLoadingFallback label="Загрузка голосового чата…" />}>
                <VoiceChatPanel voiceState={voiceState} onBack={home} />
              </Suspense>
            </ErrorBoundary>
          ) : mapOpen ? (
            <div className="workspace-panel flex-1 flex flex-col min-h-0">
              <div className="workspace-toolbar px-4 border-b border-white/[0.08] flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <button
                    type="button"
                    onClick={home}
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
                </div>
              </div>

              <div ref={mapHostRef} className="flex-1 relative min-h-0">
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
                  {mapState.error ? (
                    <div className="mc-panel max-w-md space-y-3 p-6">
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
            <div className="home-page">
              {notices.length > 0 && <button type="button" className="notice-link" onClick={() => setPanel('notices')} aria-haspopup="dialog">
                <Bell size={15}/> {notices[0]}{notices.length > 1 && ' +' + (notices.length - 1)}
              </button>}
              <div ref={heroRef} className="hero-content">
                <div className="hero-copy">
                  <div className="hero-heading">
                    {manifest?.wordmarkUrl === '' ||
                    (!manifest?.wordmarkUrl &&
                      manifest?.displayName &&
                      manifest.displayName !== 'Средиземье') ? (
                      <h1 className="text-4xl font-black tracking-tight text-white drop-shadow-[0_3px_12px_rgba(0,0,0,0.92)]">
                        {manifest?.displayName || 'Средиземье'}
                      </h1>
                    ) : (
                      <h1>
                        <Wordmark home
                          src={manifest?.wordmarkUrl}
                          alt={manifest?.displayName || 'СРЕДИЗЕМЬЕ'}
                          className="max-w-[25rem] w-full drop-shadow-lg"
                        />
                      </h1>
                    )}
                    {subtitle && subtitle !== 'Дирижабли, заводы Create, 3D-карта и голосовой чат' && <p>{subtitle}</p>}
                    <TelegramLinks onError={showToast}/>
                  </div>
                  <ServerLine ping={ping} checking={checkingServer} onRefresh={refreshServer} showServer={() => setPeople('server')}
                    showFriends={canShowFriends ? () => setPeople('friends') : undefined}/>
                  {launchControls}
                </div>
                <Suspense fallback={null}>
                  <SkinViewer3D home width={500} height={500}
                    paused={anyModalOpen || !windowActive || applyingUpdate || (state.isGameRunning && !openingGame)}
                    reduceEffects={state.settings.reduceEffects} onRun={setRunOrigin}
                    run={runOrigin ? { origin: runOrigin, onClose: () => setRunOrigin(null),
                      account: state.account,
                      progress: isPreparingGame ? progress : undefined, opening: openingGame, isMac } : undefined}
                    skinDataUrl={state.account?.skinDataUrl} capeDataUrl={state.account?.capeDataUrl}
                    model={state.account?.skinModel ?? 'classic'}/>
                </Suspense>
              </div>
              <WorldBar state={state} settingsOpen={Boolean(settingsPage)} newsOpen={newsOpen} setNewsOpen={setNewsOpen}
                onGraphics={() => setSettingsPage('Графика')} onPack={() => setSettingsPage('Сборка')}
                onCheck={handleCheckUpdates} checking={checkingUpdates} locked={operationsLocked}/>
            </div>
          )}
          {!onHome && operationsLocked && <div className="task-strip">{launchControls}</div>}
          {!onHome && !operationsLocked && progress.stage === 'error' && (
            <button type="button" className="task-error" onClick={home}>{statusHeadline} · На главную</button>
          )}
        </main>
      </div>

      {panel === 'changes' && manifest && diff?.available && (
        <PackChanges diff={diff} minecraft={manifest.minecraft}
          loader={formatLoaderLabel(manifest.loader.type, manifest.loader.version)}
          onClose={closePanel} action={primaryCtaLabel}
          onPlay={operationsLocked ? undefined : () => { closePanel(); void handlePlayClick(); }}/>
      )}
      {panel === 'session' && state.lastSession && <SessionReview summary={state.lastSession}
        onClose={closePanel} onGraphics={() => { closePanel(); setSettingsPage('Графика'); }}/>}
      {panel === 'profile' && state.account && (
        <AccountPanel account={state.account} locked={operationsLocked} refreshing={refreshingSkin}
          paused={pauseAnimations} reduceEffects={state.settings.reduceEffects} onClose={closePanel} onRefresh={handleRefreshSkin} onLogout={handleLogout}
          onError={showToast}/>
      )}
      {panel === 'help' && (
        <HelpPanel locked={operationsLocked} version={state.appVersion} checking={checkingUpdates}
          onClose={closePanel} onCheck={async () => { closePanel(); home(); await handleCheckUpdates(); }}
          onReport={() => {
            closePanel();
            setPerfReportPreset({ category: 'low-fps', trigger: 'manual' });
            setPerfReportOpen(true);
          }}
          onExport={() => { closePanel(); void handleExportDiagnostics(); }}
          onRepair={() => { closePanel(); setSettingsPage('Сборка'); }}
          onLogs={() => { closePanel(); setLogsOpen(true); }}
          onFolder={canOpenInstanceFolder ? () => {
            closePanel();
            window.sredizemye.openInstanceFolder().catch(() => showToast('Не удалось открыть папку'));
          } : undefined}/>
      )}
      {showNotice && <Panel name="notices" title="Уведомления" onClose={closePanel}>
        {notices.length === 0 && <p className="panel-footnote">Новых уведомлений нет.</p>}
        <div className="space-y-2">
          {state.launcherUpdate?.available && !applyingUpdate && (
            <div className="bg-[#121915]/90 backdrop-blur-md border-l-2 border-[#64bd86] px-3.5 py-2.5 flex items-center justify-between gap-3 shadow-lg">
              <div className="flex items-center gap-2 text-xs text-zinc-100">
                <Download className="w-4 h-4 text-[#64bd86] shrink-0" />
                <span>
                  Доступно обновление лаунчера{' '}
                  <strong className="text-white">v{state.launcherUpdate.latestVersion}</strong>
                </span>
              </div>
              {operationsLocked ? (
                <span className="text-xs text-zinc-400 shrink-0">Обновление доступно после выхода из игры</span>
              ) : (
                <button
                  type="button"
                  onClick={() => { closePanel(); void handleApplyLauncherUpdate(); }}
                  className="mc-btn-play px-3 py-1 text-xs font-bold text-white shrink-0"
                >
                  Установить
                </button>
              )}
            </div>
          )}

          {state.weakPcAdvice && !operationsLocked && (
            <div className="bg-[#181611]/92 backdrop-blur-md border-l-2 border-[#dfaa4c] px-3.5 py-2.5 flex items-center justify-between gap-3 shadow-lg">
              <div className="flex items-start gap-2.5 min-w-0 text-xs text-zinc-100">
                <Cpu className="w-4 h-4 text-[#dfaa4c] shrink-0 mt-0.5" />
                <div className="min-w-0 leading-snug">
                  <div className="font-semibold text-white">
                    {state.weakPcAdvice.reason}
                    {state.weakPcAdvice.gpuName ? ` (${state.weakPcAdvice.gpuName})` : ''}
                  </div>
                  <div className="text-[11px] text-zinc-300 mt-0.5">
                    Режим «{GRAPHICS[state.weakPcAdvice.recommendedPreset].label}» снизит нагрузку и отключит шейдеры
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
                  {applyingWeakPreset ? 'Применение…' : `Включить «${GRAPHICS[state.weakPcAdvice.recommendedPreset].label}»`}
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

          {state.offlineModeBanner && !needsDownloadRetry && (
            <div className="bg-[#141716]/88 backdrop-blur-md border-l-2 border-amber-400/80 px-3.5 py-2 flex items-center justify-between gap-3 text-xs text-zinc-200">
              <div className="flex items-center gap-2 min-w-0">
                <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>{state.offlineModeBanner}</span>
              </div>
              <button
                type="button"
                onClick={handleCheckUpdates}
                disabled={checkingUpdates || operationsLocked}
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
      </Panel>}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`launcher-toast fixed z-[80] mc-panel border-l-2 border-l-[#64bd86] px-3.5 py-2.5 text-xs font-semibold text-zinc-100 ${
            mapOpen && !hasMapOverlay ? 'top-3 left-1/2 -translate-x-1/2 max-w-md truncate' : 'bottom-24 right-6 max-w-md break-words'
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
            nextAction={pendingPlayAfterLoginRef.current
              ? isFirstInstall ? 'После входа начнётся установка игры'
              : (pendingDestination.current ?? (state.settings.quickPlayOnLaunch ? 'server' : 'menu')) === 'server'
                ? 'После входа подключимся к серверу' : 'После входа откроем меню Minecraft'
              : undefined}
            initialUsername={loginInitialUser}
            initialNotice={loginInitialNotice}
            onClose={() => {
              setLoginOpen(false);
              pendingPlayAfterLoginRef.current = false;
              pendingDestination.current = undefined;
            }}
            onSuccess={() => {
              if (pendingPlayAfterLoginRef.current) {
                pendingPlayAfterLoginRef.current = false;
                void executePlay(pendingDestination.current);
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

      {settingsPage && (
        <Suspense fallback={null}>
          <SettingsModal
            open initialSection={settingsPage}
            onOpenShaders={() => {
              setSettingsPage(null);
              setWorkspace('content');
            }}
            onClose={() => setSettingsPage(null)}
            settings={state.settings}
            totalRamMb={state.totalRamMb}
            recommendedRamMb={manifest?.recommendedRamMb ?? 6144}
            locked={operationsLocked}
            canUseVoiceBridge={canUseVoiceBridge}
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
            onRepair={handleRepairPack}
            onExportDiagnostics={handleExportDiagnostics}
            canOpenInstanceFolder={canOpenInstanceFolder}
            onOpenFolder={() => window.sredizemye.openInstanceFolder().catch(() => {})}
            onOpenScreenshotsGallery={() => setWorkspace('gallery')}
            seasons={state.channel?.profiles}
            onSelectSeason={handleSelectProfile}
            onToast={showToast}
          />
        </Suspense>
      )}

      {logsOpen && (
        <Suspense fallback={null}>
          <LogsDrawer
            open={logsOpen}
            onClose={() => setLogsOpen(false)}
            onExportDiagnostics={handleExportDiagnostics}
            onOpenPerfReport={() => {
              setPerfReportPreset({ category: 'low-fps', trigger: 'manual' });
              setPerfReportOpen(true);
            }}
            onToast={showToast}
          />
        </Suspense>
      )}

      {state.lastCrash && !playerDialogOpen && (
        <Suspense fallback={null}>
          <CrashModal
            crash={state.lastCrash}
            onOpenSettings={() => setSettingsPage('Графика')}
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

      {people && (
        <FriendsDialog
          key={[state.account?.uuid, manifest?.profileId, manifest?.instanceId, activeServer.host, activeServer.port].join(':')}
          initial={people} onClose={() => setPeople(null)} canShowFriends={canShowFriends}
          refreshing={checkingServer} onRefresh={refreshServer} signedIn={Boolean(state.account)}
          onJoin={operationsLocked || needsDownloadRetry ? undefined : () => { setPeople(null); void handlePlayClick('server'); }}
          lastPing={ping} address={activeServer.host + ':' + activeServer.port}/>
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

    </div>
  );
};
