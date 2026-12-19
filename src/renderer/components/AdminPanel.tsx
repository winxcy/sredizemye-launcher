import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  LayoutDashboard,
  CheckCircle2,
  Database,
  DownloadCloud,
  ExternalLink,
  FolderPlus,
  Image as ImageIcon,
  KeyRound,
  Package,
  Palette,
  Power,
  RefreshCw,
  Rocket,
  Server,
  Shield,
  Terminal,
  Upload,
  UserCheck,
  Users,
  Video,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  AdminBridgeState,
  AdminModrinthModHit,
  AdminModSyncPlan,
  AdminPackEditableConfig,
  AdminPterodactylBackup,
  AdminPterodactylResources,
  AdminSecretsStatus,
  AdminServerModEntry,
  AdminWorkflowRunInfo,
  PackFileEntry,
} from '../../shared/types';
import { reviewMods, type CompatibilityReport } from '../../shared/mod-compatibility';
import { applyModSyncSelections } from '../../shared/admin-mod-plan';
import {ModInventory} from './admin/ModInventory';
import {AdminPlayers} from './admin/AdminPlayers';
import {AdminConsole,useConsoleSession} from './admin/AdminConsole';
import {AdminConfirm,useSnapshotRefresh} from './admin/AdminControls';
import {useMetricHistory} from './admin/MetricHistory';
import {AdminOverview} from './admin/AdminOverview';
import type {AdminTab} from './admin/model';
import './admin/admin.css';
import { AdminDiagnosticsTab } from './AdminDiagnosticsTab';

interface AdminPanelProps {
  adminState: AdminBridgeState;
  active: boolean;
  activeProfileId?: string;
  onBack: () => void;
  onToast: (msg: string) => void;
  onRefreshLauncherUpdates: () => Promise<void>;
}

function formatBytesShort(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 Б';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} ГБ`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${Math.round(bytes / 1024)} КБ`;
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export const AdminPanel: React.FC<AdminPanelProps> = ({
  adminState,
  active,
  activeProfileId,
  onBack,
  onToast,
  onRefreshLauncherUpdates,
}) => {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [secretsStatus, setSecretsStatus] = useState<AdminSecretsStatus | null>(null);

  // Remote GitHub pack state + concurrency guard
  const [remoteLoadStatus, setRemoteLoadStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [remoteLoadError, setRemoteLoadError] = useState<string | null>(null);
  const [baseRevisionSha, setBaseRevisionSha] = useState<string | null>(null);
  const [planBaseSha, setPlanBaseSha] = useState<string | null>(null);
  const [pendingDeploySha, setPendingDeploySha] = useState<string | null>(null);
  const loadGenRef = useRef(0);

  const [broadcastText,setBroadcastText]=useState('');
  const [announce,setAnnounce]=useState(false);
  const [publish,setPublish]=useState<'mods'|'branding'|null>(null);
  const packRequested=useRef(false);
  const [confirmDeleteMod, setConfirmDeleteMod] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const consoleSession=useConsoleSession();
  const mountedRef = useRef(true);

  // Mods & pack tab state
  const [packConfig, setPackConfig] = useState<AdminPackEditableConfig | null>(null);
  const [currentClientMods, setCurrentClientMods] = useState<PackFileEntry[]>([]);
  const [serverInventory, setServerMods] = useState<AdminServerModEntry[]>();
  const serverMods = useMemo(()=>serverInventory??[],[serverInventory]);
  const [blockedRelease, setBlockedRelease] = useState<CompatibilityReport | null>(null);
  const [syncPlan, setSyncPlan] = useState<AdminModSyncPlan | null>(null);
  const [includedOptional, setIncludedOptional] = useState<Record<string, boolean>>({});
  const [addedCustomEntries, setAddedCustomEntries] = useState<Record<string, PackFileEntry>>({});
  const [removedServerMods, setRemovedServerMods] = useState<Record<string, boolean>>({});
  const [modrinthQuery, setModrinthQuery] = useState('');
  const [modrinthHits, setModrinthHits] = useState<AdminModrinthModHit[]>([]);
  const [workflows, setWorkflows] = useState<AdminWorkflowRunInfo[]>([]);
  const [nextVersion, setNextVersion] = useState('');
  const [changelogText, setChangelogText] = useState('');

  // Branding tab state
  const [brandName, setBrandName] = useState('');
  const [brandSubtitle, setBrandSubtitle] = useState('');
  const [brandAnnouncement, setBrandAnnouncement] = useState('');
  const [brandMinLauncher, setBrandMinLauncher] = useState('');
  const [brandServerName, setBrandServerName] = useState('');
  const [brandServerHost, setBrandServerHost] = useState('');
  const [brandServerPort, setBrandServerPort] = useState('27100');
  const [brandBluemapUrl, setBrandBluemapUrl] = useState('');
  const [brandRamMb, setBrandRamMb] = useState('6144');
  const [brandBgUrl, setBrandBgUrl] = useState('');
  const [brandVideoUrl, setBrandVideoUrl] = useState('');
  const [brandWordmarkUrl, setBrandWordmarkUrl] = useState('');
  const [pickedBgFile, setPickedBgFile] = useState<{ handle: string; name: string } | null>(null);
  const [pickedVideoFile, setPickedVideoFile] = useState<{ handle: string; name: string } | null>(null);
  const [pickedWordmarkFile, setPickedWordmarkFile] = useState<{ handle: string; name: string } | null>(null);

  // Console & Pterodactyl tab state
  const [logLines, setLogLines] = useState<string[]>([]);
  const [pteroRes, setPteroRes] = useState<AdminPterodactylResources | null>(null);
  const [pteroBackups, setPteroBackups] = useState<AdminPterodactylBackup[]>([]);
  const [confirmPower, setConfirmPower] = useState<'stop' | 'restart' | null>(null);

  // Setup tab state
  const [ghRepoInput, setGhRepoInput] = useState('winxcy/sredizemye-launcher');
  const [ghTokenInput, setGhTokenInput] = useState('');
  const [pteroUrlInput, setPteroUrlInput] = useState('https://panel.incloudgame.ru');
  const [pteroIdInput, setPteroIdInput] = useState('25717f29');
  const [pteroKeyInput, setPteroKeyInput] = useState('');

  const api = window.sredizemye;

  const resetDrafts = () => {
    setSyncPlan(null);
    setPlanBaseSha(null);
    setIncludedOptional({});
    setAddedCustomEntries({});
    setRemovedServerMods({});
    setModrinthHits([]);
    setPickedBgFile(null);
    setPickedVideoFile(null);
    setPickedWordmarkFile(null);
  };

  const hydratePackConfig = (cfg: AdminPackEditableConfig) => {
    setPackConfig(cfg);
    setNextVersion(cfg.version);
    setChangelogText(cfg.changelog.join('\n'));
    setBrandName(cfg.displayName);
    setBrandSubtitle(cfg.subtitle);
    setBrandAnnouncement(cfg.announcement);
    setBrandMinLauncher(cfg.minLauncher);
    setBrandServerName(cfg.serverName);
    setBrandServerHost(cfg.serverHost);
    setBrandServerPort(String(cfg.serverPort));
    setBrandBluemapUrl(cfg.bluemapUrl);
    setBrandRamMb(String(cfg.recommendedRamMb));
    setBrandBgUrl(cfg.backgroundUrl);
    setBrandVideoUrl(cfg.backgroundVideoUrl);
    setBrandWordmarkUrl(cfg.wordmarkUrl);
  };

  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const onRefreshLauncherUpdatesRef = useRef(onRefreshLauncherUpdates);
  onRefreshLauncherUpdatesRef.current = onRefreshLauncherUpdates;
  const planBaseShaRef = useRef(planBaseSha);
  planBaseShaRef.current = planBaseSha;

  const loadRemotePack = async (targetProfile?: string) => {
    const gen = ++loadGenRef.current;
    setRemoteLoadStatus('loading');
    setRemoteLoadError(null);
    try {
      const res = await api.adminLoadRemotePack(targetProfile);
      if (!mountedRef.current || gen !== loadGenRef.current) return;
      if (res.ok && res.config && res.baseRevisionSha) {
        if (planBaseShaRef.current && planBaseShaRef.current !== res.baseRevisionSha) {
          setSyncPlan(null);
          setPlanBaseSha(null);
          setIncludedOptional({});
          setRemovedServerMods({});
          setAddedCustomEntries({});
          onToastRef.current('Ревизия сборки обновилась — старый план модов сброшен');
        }
        setBaseRevisionSha(res.baseRevisionSha);
        hydratePackConfig(res.config);
        setCurrentClientMods(res.currentMods ?? []);
        if (res.workflows) setWorkflows(res.workflows);
        setRemoteLoadStatus('ready');
      } else {
        setBaseRevisionSha(null);
        setRemoteLoadStatus('error');
        setRemoteLoadError(res.error || 'Не удалось загрузить pack/pack.yaml из репозитория');
      }
    } catch (err) {
      if (!mountedRef.current || gen !== loadGenRef.current) return;
      setBaseRevisionSha(null);
      setRemoteLoadStatus('error');
      setRemoteLoadError(err instanceof Error ? err.message : String(err));
    }
  };
  const loadRemotePackRef = useRef(loadRemotePack);
  loadRemotePackRef.current = loadRemotePack;

  // Track mount status & cleanly disconnect admin bridge on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadGenRef.current++;
      api.adminDisconnectBridge().catch(() => {});
    };
  }, [api]);

  useEffect(() => {
    let cancelled = false;
    api
      .adminGetSecretsStatus()
      .then((st) => {
        if (cancelled) return;
        setSecretsStatus(st);
        setGhRepoInput(st.githubRepo);
        setPteroUrlInput(st.pterodactylUrl);
        setPteroIdInput(st.pterodactylServerId);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api]);

  // Reload remote pack and reset server-derived state cleanly whenever active season/profile changes
  useEffect(() => {
    setPackConfig(null);
    setBaseRevisionSha(null);
    setPendingDeploySha(null);
    setServerMods(undefined);
    setLogLines([]);
    setBroadcastText('');
    setPteroRes(null);
    setPteroBackups([]);
    setPublish(null);
    setConfirmDeleteMod(null);
    setConfirmPower(null);
    resetDrafts();
    packRequested.current=false;
    loadGenRef.current++;
    setRemoteLoadStatus('loading');
    setRemoteLoadError(null);
    void api.adminConnectBridge(activeProfileId).then(result=>{
      if(mountedRef.current&&!result.ok) onToastRef.current(result.error||'Не удалось подключиться к серверу');
    }).catch(()=>{ if(mountedRef.current) onToastRef.current('Не удалось подключиться к серверу'); });
  }, [activeProfileId, api]);

  // Player management and diagnostics need no remote pack, credentials or workflows from GitHub.
  useEffect(()=>{
    if ((tab==='mods' || tab==='branding') && !packRequested.current) {
      packRequested.current=true;
      void loadRemotePackRef.current(activeProfileId);
    }
  },[tab,activeProfileId]);

  const targetProfileMatches =
    !adminState.targetProfileId || !activeProfileId || adminState.targetProfileId === activeProfileId;
  const connection = targetProfileMatches ? adminState.status : 'connecting';
  const connected=connection==='connected';
  const snapshot = connected ? adminState.snapshot : null;
  const history=useMetricHistory(snapshot);
  const live=tab==='overview'||tab==='players'||tab==='console';
  const {loading:refreshing,error:refreshError,refresh}=useSnapshotRefresh(
    activeProfileId,active&&connected&&live&&!busyAction,snapshot?.capturedAt,
  );

  useEffect(() => {
    setLogLines(snapshot?.recentLogs ?? []);
  }, [snapshot]);
  useEffect(() => {
    if (!connected && !secretsStatus?.hasPterodactylKey) setConfirmPower(null);
  }, [connected, secretsStatus?.hasPterodactylKey]);

  // Track exact published commit SHA through GitHub Actions deployment completion (sequential, cancelled-safe)
  useEffect(() => {
    if (!pendingDeploySha) return;
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;

    const pollOnce = async () => {
      if (cancelled) return;
      attempts++;
      try {
        const res = await api.adminGetWorkflows();
        if (cancelled) return;
        if (res.ok && res.runs) {
          setWorkflows(res.runs);
          const match = res.runs.find(
            (r) => r.workflowFile === 'pack-release.yml' && r.headSha === pendingDeploySha,
          );
          if (match && match.status === 'completed') {
            setPendingDeploySha(null);
            if (match.conclusion === 'success') {
              try {
                await onRefreshLauncherUpdatesRef.current();
              } catch {
                // ignore refresh failure
              }
              if (cancelled) return;
              await loadRemotePackRef.current(activeProfileId);
              if (!cancelled) {
                onToastRef.current('Обновление сборки подписано и выложено в GitHub Pages');
              }
            } else {
              onToastRef.current(
                `Сборка публикации завершилась со статусом: ${match.conclusion || 'ошибка'}`,
              );
            }
            return;
          }
        }
      } catch {
        // retry on next tick
      }
      if (cancelled) return;
      if (attempts >= 36) {
        setPendingDeploySha(null);
        return;
      }
      timerId = setTimeout(pollOnce, 5000);
    };

    timerId = setTimeout(pollOnce, 5000);
    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
    };
  }, [pendingDeploySha, activeProfileId, api]);

  const metrics = snapshot?.metrics;
  const targetServerProfileId = activeProfileId ?? packConfig?.profileId;
  const canPublishToRepo = remoteLoadStatus === 'ready' && Boolean(baseRevisionSha);

  const handleReconnectBridge = async () => {
    if (busyAction || connection==='connecting') return;
    setBusyAction('bridge');
    try {
      const res = await api.adminConnectBridge(targetServerProfileId);
      if (!res.ok) onToast(res.error || 'Не удалось подключиться к серверу');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmDeleteMod = async (filename: string) => {
    if (busyAction) return;
    setBusyAction(`del-mod:${filename}`);
    try {
      const res = await api.adminDeleteServerMod(filename, targetServerProfileId);
      setConfirmDeleteMod(null);
      if (res.ok && res.mods) {
        setServerMods(res.mods);
        setAddedCustomEntries((prev) => {
          if (!prev[filename]) return prev;
          const copy = { ...prev };
          delete copy[filename];
          return copy;
        });
        setIncludedOptional((prev) => {
          if (!prev[filename]) return prev;
          const copy = { ...prev };
          delete copy[filename];
          return copy;
        });
        setRemovedServerMods((prev) => {
          if (!prev[filename]) return prev;
          const copy = { ...prev };
          delete copy[filename];
          return copy;
        });
        const hadPlan = Boolean(syncPlan);
        if (hadPlan) {
          setSyncPlan(null);
          setPlanBaseSha(null);
        }
        onToast(
          hadPlan
            ? `${filename} перемещён в mods-disabled/ · нажмите «Сверить моды» перед публикацией`
            : `${filename} перемещён в mods-disabled/`,
        );
      } else {
        onToast(res.error || 'Ошибка удаления');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleScanServerMods = async () => {
    if (busyAction || !canPublishToRepo || !connected) return;
    setBusyAction('scan');
    try {
      const srvRes = await api.adminListServerMods(targetServerProfileId);
      if (!srvRes.ok || !srvRes.mods) {
        onToast(srvRes.error || 'Не удалось получить моды с сервера');
        return;
      }
      setServerMods(srvRes.mods);
      setSyncPlan(null);
      setPlanBaseSha(null);
      const planRes = await api.adminPlanModSync(srvRes.mods, targetServerProfileId);
      if (!planRes.ok || !planRes.plan) {
        onToast(planRes.error || 'Ошибка анализа Modrinth');
        return;
      }
      setSyncPlan(planRes.plan);
      setPlanBaseSha(baseRevisionSha);
      setIncludedOptional({});
      setRemovedServerMods({});
      if (packConfig) {
        const parts = packConfig.version.split('.').map((n) => Number.parseInt(n, 10));
        if (parts.length === 3 && parts.every(Number.isFinite)) {
          setNextVersion(`${parts[0]}.${parts[1]}.${parts[2] + 1}`);
        }
      }
      onToast(`Просканировано модов на сервере: ${srvRes.mods.length}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleUploadCustomJar = async () => {
    setBusyAction('upload-jar');
    try {
      const res = await api.adminUploadServerMod(targetServerProfileId);
      if (res.canceled) return;
      if (!res.ok || !res.filename || !res.sha256) {
        onToast(res.error || 'Ошибка загрузки .jar');
        return;
      }
      if (res.mods) setServerMods(res.mods);
      if (res.downloadUrl && res.size) {
        setAddedCustomEntries((prev) => ({
          ...prev,
          [res.filename!]: {
            path: `mods/${res.filename}`,
            policy: 'managed',
            size: res.size!,
            sha256: res.sha256!,
            sha1: res.sha1,
            urls: [res.downloadUrl!],
          },
        }));
      }
      if (res.warning) {
        onToast(res.warning);
      } else if (res.downloadUrl) {
        onToast(`${res.filename} загружен на сервер и в GitHub Release`);
      } else {
        onToast(`${res.filename} загружен на сервер (добавьте GitHub токен для раздачи игрокам)`);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSearchModrinth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction||!modrinthQuery.trim()||!canPublishToRepo) return;
    setBusyAction('mr-search');
    try {
      const res = await api.adminSearchModrinthMods(
        modrinthQuery.trim(),
        targetServerProfileId,
      );
      if (res.ok && res.hits) setModrinthHits(res.hits);
      else onToast(res.error || 'Ошибка поиска Modrinth');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleInstallModrinthEverywhere = async (hit: AdminModrinthModHit) => {
    if (hit.serverSide === 'unsupported') {
      onToast(`${hit.title} — только клиентский мод, на сервер устанавливать нельзя`);
      return;
    }
    setBusyAction(`mr:${hit.projectId}`);
    try {
      const res = await api.adminInstallModrinthModEverywhere(
        hit.projectId,
        targetServerProfileId,
      );
      if (!res.ok || !res.entry || !res.filename) {
        onToast(res.error || 'Ошибка установки мода');
        return;
      }
      if (res.mods) setServerMods(res.mods);
      const effectiveClientSide = res.clientSide ?? hit.clientSide;
      if (effectiveClientSide === 'required') {
        setAddedCustomEntries((prev) => ({ ...prev, [res.filename!]: res.entry! }));
        onToast(`${hit.title} залит на сервер и добавлен в публикацию`);
      } else {
        onToast(`${hit.title} установлен на сервер (клиентская сторона: ${effectiveClientSide ?? 'optional'})`);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const candidate = useMemo(() => {
    if (!syncPlan && Object.keys(addedCustomEntries).length === 0) return undefined;
    return applyModSyncSelections({
      syncPlan,
      currentClientMods,
      includedOptional,
      removedServerMods,
      addedCustomEntries,
    });
  }, [syncPlan, currentClientMods, includedOptional, removedServerMods, addedCustomEntries]);
  const preview = useMemo(() => candidate
    ? reviewMods(candidate, serverMods.length || syncPlan ? serverMods : undefined, syncPlan?.metadata)
    : null, [candidate, serverMods, syncPlan]);
  useEffect(() => setBlockedRelease(null), [preview]);
  const review = blockedRelease ?? preview;

  const handlePublishMods = async () => {
    if (!canPublishToRepo || !baseRevisionSha) {
      onToast('Сначала загрузите актуальную ревизию сборки из GitHub');
      return;
    }
    if (syncPlan && planBaseSha && planBaseSha !== baseRevisionSha) {
      setSyncPlan(null);
      setPlanBaseSha(null);
      onToast('Ревизия репозитория изменилась — пересканируйте моды перед публикацией');
      return;
    }
    const trimmedVersion = nextVersion.trim();
    if (trimmedVersion && !SEMVER_RE.test(trimmedVersion)) {
      onToast('Версия сборки должна быть в формате semver (например, 1.0.12)');
      return;
    }
    setBusyAction('publish-mods');
    try {
      const updatedMods = candidate;
      const res = await api.adminPublishChanges({
        expectedBaseSha: baseRevisionSha,
        profileId: targetServerProfileId,
        version: trimmedVersion || undefined,
        changelog: changelogText.split('\n').map((s) => s.trim()).filter(Boolean),
        updatedMods,
        commitMessage: `admin: publish modpack v${trimmedVersion || packConfig?.version || 'update'}`,
      });
      if (!res.ok) {
        if (res.compatibility) setBlockedRelease(res.compatibility);
        onToast(res.error || 'Ошибка публикации в GitHub');
        return;
      }
      if (res.commitSha) {
        setBaseRevisionSha(res.commitSha);
        setPendingDeploySha(res.commitSha);
      }
      if (res.publishedConfig) hydratePackConfig(res.publishedConfig);
      if (updatedMods) setCurrentClientMods(updatedMods);
      setAddedCustomEntries({});
      setSyncPlan(null);
      setPlanBaseSha(null);
      const wfRes = await api.adminGetWorkflows();
      if (wfRes.ok && wfRes.runs) setWorkflows(wfRes.runs);
      onToast('Изменения отправлены в GitHub · ожидаем деплой GitHub Actions…');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handlePublishBranding = async () => {
    if (!canPublishToRepo || !baseRevisionSha) {
      onToast('Сначала загрузите актуальную ревизию сборки из GitHub');
      return;
    }
    const cleanName = brandName.trim();
    if (!cleanName) {
      onToast('Укажите название проекта / сезона');
      return;
    }
    const parsedPort = Number.parseInt(brandServerPort.trim(), 10);
    if (!/^\d+$/.test(brandServerPort.trim()) || parsedPort < 1 || parsedPort > 65535) {
      onToast('Порт сервера должен быть целым числом от 1 до 65535');
      return;
    }
    const parsedRamMb = Number.parseInt(brandRamMb.trim(), 10);
    if (!/^\d+$/.test(brandRamMb.trim()) || parsedRamMb < 2048 || parsedRamMb > 65536) {
      onToast('Рекомендуемая RAM должна быть в пределах от 2048 до 65536 МБ');
      return;
    }
    const cleanMinLauncher = brandMinLauncher.trim();
    if (cleanMinLauncher && !SEMVER_RE.test(cleanMinLauncher)) {
      onToast('Мин. версия лаунчера должна быть в формате semver (например, 1.1.0)');
      return;
    }
    const cleanHost = brandServerHost.trim();
    if (!cleanHost) {
      onToast('Укажите IP или домен сервера');
      return;
    }
    const cleanBluemap = brandBluemapUrl.trim();
    if (cleanBluemap && !isValidHttpUrl(cleanBluemap)) {
      onToast('URL BlueMap должен начинаться с http:// или https://');
      return;
    }
    const cleanBg = brandBgUrl.trim();
    if (!pickedBgFile && cleanBg && !isValidHttpUrl(cleanBg)) {
      onToast('URL фоновой картинки должен начинаться с http:// или https://');
      return;
    }
    const cleanVideo = brandVideoUrl.trim();
    if (!pickedVideoFile && cleanVideo && !isValidHttpUrl(cleanVideo)) {
      onToast('URL видео-фона должен начинаться с http:// или https://');
      return;
    }
    const cleanWordmark = brandWordmarkUrl.trim();
    if (!pickedWordmarkFile && cleanWordmark && !isValidHttpUrl(cleanWordmark)) {
      onToast('URL логотипа должен начинаться с http:// или https://');
      return;
    }

    setBusyAction('publish-brand');
    try {
      const res = await api.adminPublishChanges({
        expectedBaseSha: baseRevisionSha,
        profileId: targetServerProfileId,
        displayName: cleanName,
        subtitle: brandSubtitle,
        announcement: brandAnnouncement,
        minLauncher: cleanMinLauncher,
        serverName: brandServerName,
        serverHost: cleanHost,
        serverPort: parsedPort,
        bluemapUrl: cleanBluemap,
        recommendedRamMb: parsedRamMb,
        backgroundUrl: pickedBgFile ? undefined : cleanBg,
        backgroundVideoUrl: pickedVideoFile ? undefined : cleanVideo,
        wordmarkUrl: pickedWordmarkFile ? undefined : cleanWordmark,
        backgroundFileHandle: pickedBgFile?.handle,
        backgroundVideoFileHandle: pickedVideoFile?.handle,
        wordmarkFileHandle: pickedWordmarkFile?.handle,
        commitMessage: `admin: update branding & metadata (${cleanName})`,
      });
      if (!res.ok) {
        onToast(res.error || 'Ошибка публикации оформления');
        return;
      }
      if (res.commitSha) {
        setBaseRevisionSha(res.commitSha);
        setPendingDeploySha(res.commitSha);
      }
      setPickedBgFile(null);
      setPickedVideoFile(null);
      setPickedWordmarkFile(null);
      if (res.publishedConfig) hydratePackConfig(res.publishedConfig);
      const wfRes = await api.adminGetWorkflows();
      if (wfRes.ok && wfRes.runs) setWorkflows(wfRes.runs);
      onToast('Новое оформление отправлено в GitHub · ожидаем деплой GitHub Actions…');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const loadPterodactylOverview = async () => {
    try {
      const [rRes, bRes] = await Promise.all([api.adminPteroResources(), api.adminPteroListBackups()]);
      if (rRes.ok && rRes.resources) setPteroRes(rRes.resources);
      if (bRes.ok && bRes.backups) setPteroBackups(bRes.backups);
    } catch {
      // ignore transient poll errors
    }
  };

  const handleSaveSecrets = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('save-secrets');
    try {
      const repoChanged = ghRepoInput.trim() !== (secretsStatus?.githubRepo ?? '');
      const saveRes = await api.adminSaveSecrets({
        githubRepo: ghRepoInput,
        ...(ghTokenInput.trim() ? { githubToken: ghTokenInput.trim() } : {}),
        pterodactylUrl: pteroUrlInput,
        pterodactylServerId: pteroIdInput,
        ...(pteroKeyInput.trim() ? { pterodactylApiKey: pteroKeyInput.trim() } : {}),
      });
      setSecretsStatus(saveRes.status);
      if (!saveRes.ok) {
        onToast(saveRes.error || 'Некорректные настройки подключения');
        return;
      }
      setGhTokenInput('');
      setPteroKeyInput('');
      if (repoChanged) {
        resetDrafts();
      }
      onToast(saveRes.status.persistenceWarning || 'Настройки подключения обновлены');
      if (packRequested.current) await loadRemotePack(activeProfileId);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  useEffect(()=>{
    if(tab==='console' && secretsStatus?.hasPterodactylKey) void loadPterodactylOverview();
  },[tab,secretsStatus?.hasPterodactylKey,activeProfileId]);

  const navigate=(next:AdminTab)=>{
    setConfirmPower(null);
    setConfirmDeleteMod(null);
    setPublish(null);
    setAnnounce(false);
    setTab(next);
  };
  const tabItems: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id:'overview',label:'Обзор',icon:<LayoutDashboard size={15}/> },
    { id: 'players', label: 'Игроки', icon: <Users className="w-3.5 h-3.5" /> },
    { id: 'diagnostics', label: 'Диагностика', icon: <Activity className="w-3.5 h-3.5" /> },
    { id: 'mods', label: 'Сборка', icon: <Package className="w-3.5 h-3.5" /> },
    { id: 'branding', label: 'Оформление', icon: <Palette className="w-3.5 h-3.5" /> },
    { id: 'console', label: 'Консоль', icon: <Terminal className="w-3.5 h-3.5" /> },
    { id: 'setup', label: 'Подключение', icon: <KeyRound className="w-3.5 h-3.5" /> },
  ];

  const trackedWorkflow = pendingDeploySha
    ? workflows.find((w) => w.workflowFile === 'pack-release.yml' && w.headSha === pendingDeploySha)
    : workflows[0];

  return (
    <div className="admin-panel workspace-panel flex-1 flex flex-col min-h-0">
      {/* Header */}
      <div className="workspace-toolbar px-4 border-b border-white/[0.08] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="mc-btn-matte px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:text-white flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Назад
          </button>
          <Shield className="w-4 h-4 text-[#dfaa4c] shrink-0" />
          <span className="text-sm font-bold text-white truncate">Админ-панель</span>
          {activeProfileId && <span className="ad-profile">{activeProfileId}{packConfig?' · '+packConfig.version:''}</span>}
        </div>
        <div className="ad-controls">
          {snapshot && live && <span className="ad-stamp" title="Автообновление каждые 20 секунд в активном окне">
            Данные на {new Date(snapshot.capturedAt).toLocaleTimeString('ru-RU')}
          </span>}
          <span className="ad-link-state" data-connected={connected}>
            {connected?<Wifi size={14}/>:<WifiOff size={14}/>}
            {connected?'Подключено':connection==='connecting'?'Подключение…':'Нет связи'}
          </span>
          {connected && live && <button type="button" className="ad-button" onClick={()=>void refresh()}
            disabled={!!busyAction||refreshing} title="Обновить данные сервера" aria-label="Обновить данные сервера">
            <RefreshCw size={14} className={refreshing?'animate-spin':''}/>Обновить
          </button>}
          {!connected && connection!=='connecting' && <button type="button" className="ad-button" onClick={handleReconnectBridge} disabled={!!busyAction}>Подключить</button>}
        </div>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Разделы админ-панели"
        onKeyDown={(e) => {
          if (!['Home','End','ArrowLeft','ArrowRight'].includes(e.key)) return;
          e.preventDefault();
          const idx = tabItems.findIndex((item) => item.id === tab);
          const next = e.key==='Home'?0:e.key==='End'?tabItems.length-1:(idx+(e.key==='ArrowRight'?1:-1)+tabItems.length)%tabItems.length;
          navigate(tabItems[next].id);
          e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        }}
        className="px-4 pt-2 bg-[#101e2d] border-b border-white/[0.07] flex items-center gap-1 shrink-0 overflow-x-auto"
      >
        {tabItems.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            tabIndex={tab === t.id ? 0 : -1}
            aria-selected={tab === t.id}
            id={'ad-tab-'+t.id} aria-controls="ad-content"
            onClick={() => navigate(t.id)}
            className={`px-3 py-2 text-xs font-semibold flex items-center gap-1.5 border-b-2 transition whitespace-nowrap ${
              tab === t.id
                ? 'border-[#83ebcb] text-white bg-white/[0.05]'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* Bridge Error Banner (server tabs) */}
      {targetProfileMatches && (live||tab==='diagnostics') && (adminState.error || (connected&&refreshError)) && (
        <div className="ad-banner" role="alert">
          {adminState.error||refreshError}
        </div>
      )}

      {/* Remote Pack Load Error Banner (publish tabs) */}
      {remoteLoadStatus === 'error' && (tab === 'mods' || tab === 'branding') && (
        <div className="mx-4 mt-3 px-3 py-2 bg-red-950/40 border border-red-500/40 text-xs text-red-200 flex items-center justify-between gap-2 shrink-0">
          <span className="flex items-center gap-1.5 truncate">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            {remoteLoadError || 'Не удалось загрузить pack/pack.yaml. Публикация заблокирована.'}
          </span>
          <button
            type="button"
            onClick={() => loadRemotePack(activeProfileId)}
            className="mc-btn-matte px-2.5 py-1 text-[11px] font-semibold text-white shrink-0"
          >
            Повторить загрузку
          </button>
        </div>
      )}

      {/* Active Tab Content */}
      <div key={tab} id="ad-content" role="tabpanel" aria-labelledby={'ad-tab-'+tab} className="ad-content flex-1 overflow-y-auto p-4 space-y-4">
        {tab==='overview' && <AdminOverview history={history} refreshError={refreshError} status={connection} snapshot={snapshot} secrets={secretsStatus} go={navigate}
          openLog={value=>{consoleSession.setFilter(value);consoleSession.setQuery('');navigate('console');}}
          announce={()=>{navigate('players');setAnnounce(true);}}/>}
        {publish && <AdminConfirm title={publish==='mods'?'Опубликовать сборку для всех игроков?':'Опубликовать оформление для всех игроков?'}
          onClose={()=>setPublish(null)} submit="Опубликовать" busy={!!busyAction}
          onConfirm={()=>{setPublish(null);void (publish==='mods'?handlePublishMods():handlePublishBranding());}}>
          <p>Профиль {targetServerProfileId} · {secretsStatus?.githubRepo}</p>
          {publish==='mods'?<p>Версия {nextVersion.trim()||'автоматически'} · Модов {(candidate??currentClientMods).length}</p>
            :<p>{brandName} · {brandServerHost} · {brandServerPort}</p>}
          <p>После публикации игроки получат изменения при проверке обновлений.</p>
        </AdminConfirm>}
        {/* ================= DIAGNOSTICS TAB ================= */}
        {tab === 'diagnostics' && (
          <AdminDiagnosticsTab
            targetProfileId={targetServerProfileId}
            bridgeConnected={connected}
            onToast={onToast}
          />
        )}

        {/* ================= PLAYERS TAB ================= */}
        {tab==='players' && <AdminPlayers profileId={targetServerProfileId} snapshot={snapshot} connected={connected}
          busy={!!busyAction} setBusy={setBusyAction} onToast={onToast} announce={announce}
          draft={broadcastText} setDraft={setBroadcastText}/>}

        {/* ================= MODS & PACK TAB ================= */}
        {(tab==='mods'||tab==='branding') && remoteLoadStatus==='loading' &&
          <p className="ad-banner" role="status">Получаем актуальную сборку из GitHub…</p>}
        {tab === 'mods' && (
          <>
            {(trackedWorkflow || pendingDeploySha) && (
              <div className="desk-surface border border-white/[0.08] px-3 py-2 flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  {pendingDeploySha || (trackedWorkflow && trackedWorkflow.status !== 'completed') ? (
                    <RefreshCw className="w-3.5 h-3.5 text-[#64bd86] animate-spin shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#64bd86] shrink-0" />
                  )}
                  <span className="text-zinc-200 truncate">
                    {pendingDeploySha
                      ? `Деплой ревизии ${pendingDeploySha.slice(0, 7)}: ${
                          trackedWorkflow?.status === 'completed'
                            ? trackedWorkflow.conclusion || 'завершён'
                            : 'выполняется в GitHub Actions…'
                        }`
                      : `Последний деплой: ${trackedWorkflow?.name} — ${
                          trackedWorkflow?.status !== 'completed'
                            ? 'выполняется…'
                            : trackedWorkflow.conclusion || 'готово'
                        }`}
                  </span>
                </div>
                {trackedWorkflow && (
                  <button
                    type="button"
                    onClick={() => api.openExternal(trackedWorkflow.htmlUrl)}
                    className="text-[11px] text-[#64bd86] hover:underline flex items-center gap-1 shrink-0"
                  >
                    GitHub Actions <ExternalLink className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleScanServerMods}
                disabled={!!busyAction || !canPublishToRepo || !connected}
                className="mc-btn-play px-3.5 py-2 text-xs font-bold text-white disabled:opacity-45 flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'scan' ? 'animate-spin' : ''}`} />
                {busyAction==='scan'?'Сверяем файлы…':'Сверить с сервером'}
              </button>

              <button
                type="button"
                onClick={handleUploadCustomJar}
                disabled={!!busyAction||!connected}
                className="mc-btn-matte px-3 py-2 text-xs font-semibold text-zinc-100 flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5 text-[#dfaa4c]" />
                Загрузить свой .jar
              </button>

              <span className="text-[11px] text-zinc-400 ml-auto">
                В клиентской сборке: <strong className="text-zinc-200">{currentClientMods.length}</strong> файлов
              </span>
            </div>

            {(syncPlan || Object.keys(addedCustomEntries).length > 0) && (
              <div className="desk-surface border border-[#64bd86]/35 p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-white">
                    План обновления сборки для всех игроков
                  </div>
                  <div className="text-[11px] text-zinc-400">
                    {syncPlan
                      ? `Без изменений: ${syncPlan.unchangedCount} · Сохранено клиентских модов: ${syncPlan.clientOnlyKept.length}`
                      : `Добавлено вручную: ${Object.keys(addedCustomEntries).length}`}
                  </div>
                </div>

                {review && (
                  <section className="border border-white/10 bg-black/20 p-3 space-y-1.5 text-[11px]" aria-live="polite">
                    <div className="font-semibold text-zinc-100">
                      Совместимость · {review.serverChecked ? `${review.identical} совпадений по SHA-256` : 'локальная проверка'}
                    </div>
                    <p className="text-zinc-400">
                      {blockedRelease ? 'Сервер изменился или обнаружены новые ошибки. Повторите сверку.'
                        : 'Перед публикацией лаунчер заново запросит список файлов сервера.'}
                    </p>
                    {review.errors.map((issue, i) => <p key={i} className="text-red-300 break-words">{issue}</p>)}
                    {review.warnings.length > 0 && (
                      <details className="text-amber-200" open={review.warnings.length < 4}>
                        <summary className="cursor-pointer">Проверьте вручную · {review.warnings.length}</summary>
                        {review.warnings.map((issue, i) => <p key={i} className="break-words mt-1">{issue}</p>)}
                      </details>
                    )}
                    {review.renamed.length > 0 && (
                      <details className="text-[#8ad7a7]">
                        <summary className="cursor-pointer">Разные имена, одинаковые файлы · {review.renamed.length}</summary>
                        {review.renamed.map((issue, i) => <p key={i} className="break-words mt-1">{issue}</p>)}
                      </details>
                    )}
                  </section>
                )}

                {syncPlan && syncPlan.toAdd.length > 0 && (
                  <div>
                    <div className="text-[11px] font-semibold text-[#8ad7a7] mb-1">
                      + Будут добавлены игрокам ({syncPlan.toAdd.length}):
                    </div>
                    <div className="space-y-1 max-h-32 overflow-y-auto">
                      {syncPlan.toAdd.map((m) => (
                        <div key={m.filename} className="text-xs text-zinc-200 flex items-center justify-between bg-black/25 px-2 py-1">
                          <span className="truncate">{m.title || m.filename}</span>
                          <span className="font-mono text-[10px] text-zinc-400 shrink-0">{m.filename}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {Object.keys(addedCustomEntries).length > 0 && (
                  <div>
                    <div className="text-[11px] font-semibold text-[#8ad7a7] mb-1">
                      + Готовы к раздаче вручную ({Object.keys(addedCustomEntries).length}):
                    </div>
                    <div className="space-y-1">
                      {Object.values(addedCustomEntries).map((e) => (
                        <div key={e.path} className="text-xs text-zinc-200 bg-black/25 px-2 py-1 font-mono">
                          {e.path}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {syncPlan && syncPlan.toRemove.length > 0 && (
                  <div>
                    <div className="text-[11px] font-semibold text-red-300 mb-1">
                      − Нет на сервере (отметь, что удалить у игроков; неотмеченные сохранятся):
                    </div>
                    <div className="space-y-1 max-h-28 overflow-y-auto">
                      {syncPlan.toRemove.map((m) => (
                        <label key={m.filename} className="flex items-center gap-2 text-xs text-zinc-300 bg-black/25 px-2 py-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(removedServerMods[m.filename])}
                            onChange={(e) => setRemovedServerMods((p) => ({ ...p, [m.filename]: e.target.checked }))}
                          />
                          <span className="truncate">{m.filename}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                {syncPlan && syncPlan.serverOnlySkipped.length > 0 && (
                  <div>
                    <div className="text-[11px] font-semibold text-zinc-400 mb-1">
                      Серверные и опциональные ({syncPlan.serverOnlySkipped.length}) — опциональные можно отметить для игроков:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {syncPlan.serverOnlySkipped.map((m) => {
                        const isUnsupported = m.clientSide === 'unsupported' || m.urls.length === 0;
                        if (isUnsupported) {
                          return (
                            <span
                              key={m.filename}
                              title="Только серверный мод — не раздаётся клиентам"
                              className="inline-flex items-center gap-1.5 text-[11px] text-zinc-500 bg-black/20 border border-white/5 px-2 py-0.5"
                            >
                              {m.title || m.filename} (только сервер)
                            </span>
                          );
                        }
                        return (
                          <label key={m.filename} className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 bg-black/30 border border-white/10 px-2 py-0.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(includedOptional[m.filename])}
                              onChange={(e) => setIncludedOptional((p) => ({ ...p, [m.filename]: e.target.checked }))}
                            />
                            {m.title || m.filename} ({m.clientSide || 'optional'})
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                {syncPlan && syncPlan.nonModrinthCustom.length > 0 && (
                  <div className="p-2 bg-amber-950/35 border border-amber-500/35 text-[11px] text-amber-200">
                    Не найдены на Modrinth: {syncPlan.nonModrinthCustom.map((m) => m.filename).join(', ')}. Если они нужны игрокам на клиенте, загрузите их локально через «Загрузить свой .jar».
                  </div>
                )}

                <div className="grid grid-cols-[140px_1fr] gap-2 pt-2 border-t border-white/10">
                  <div>
                    <label htmlFor="admin-next-version" className="block text-[10px] text-zinc-400 mb-1">
                      Версия сборки
                    </label>
                    <input
                      id="admin-next-version"
                      value={nextVersion}
                      onChange={(e) => setNextVersion(e.target.value)}
                      placeholder="1.0.12"
                      className="w-full bg-[#0c0f0e] border border-white/15 px-2.5 py-1.5 text-xs font-mono text-white"
                    />
                  </div>
                  <div>
                    <label htmlFor="admin-changelog" className="block text-[10px] text-zinc-400 mb-1">
                      Список изменений (каждая строка — пункт)
                    </label>
                    <textarea
                      id="admin-changelog"
                      rows={2}
                      value={changelogText}
                      onChange={(e) => setChangelogText(e.target.value)}
                      className="w-full bg-[#0c0f0e] border border-white/15 px-2.5 py-1 text-xs text-white"
                    />
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={()=>setPublish('mods')}
                    disabled={!canPublishToRepo || Boolean(busyAction) || Boolean(review?.errors.length)}
                    className="mc-btn-play px-4 py-2 text-xs font-bold text-white disabled:opacity-45 flex items-center gap-1.5"
                  >
                    <Rocket className="w-3.5 h-3.5" />
                    {busyAction === 'publish-mods' ? 'Публикация…' : 'Опубликовать сборку всем игрокам'}
                  </button>
                </div>
              </div>
            )}

            <div className="desk-surface border border-white/[0.08] p-3 space-y-2.5">
              <div className="text-xs font-bold text-white">Добавить мод с Modrinth (на сервер + игрокам)</div>
              <form onSubmit={handleSearchModrinth} className="flex gap-2">
                <input
                  value={modrinthQuery}
                  onChange={(e) => setModrinthQuery(e.target.value)}
                  placeholder={`Поиск модов для MC ${packConfig?.minecraft ?? '1.21.1'} (${packConfig?.loaderType ?? 'neoforge'})…`}
                  className="flex-1 bg-[#0c0f0e] border border-white/10 px-2.5 py-1.5 text-xs text-white"
                />
                <button
                  type="submit"
                  disabled={!!busyAction||!modrinthQuery.trim()||!canPublishToRepo}
                  className="mc-btn-matte px-3 py-1.5 text-xs font-semibold text-white"
                >
                  Найти
                </button>
              </form>

              {modrinthHits.length > 0 && (
                <div className="grid grid-cols-2 gap-2 max-h-56 overflow-y-auto pt-1">
                  {modrinthHits.map((h) => {
                    const serverUnsupported = h.serverSide === 'unsupported';
                    return (
                      <div key={h.projectId} className="bg-black/30 border border-white/[0.07] p-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white truncate">{h.title}</div>
                          <div className="text-[10px] text-zinc-400 truncate">
                            {h.author} · client: {h.clientSide ?? '?'} · server: {h.serverSide ?? '?'}
                          </div>
                        </div>
                        {serverUnsupported ? (
                          <span className="px-1.5 py-0.5 text-[10px] bg-zinc-800 text-zinc-400 border border-white/10 shrink-0">
                            Только клиент
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={!!busyAction||!connected||!canPublishToRepo}
                            onClick={() => handleInstallModrinthEverywhere(h)}
                            title="Установить на сервер и добавить в сборку"
                            className="mc-btn-matte px-2 py-1 text-[11px] font-semibold text-[#8ad7a7] shrink-0"
                          >
                            <DownloadCloud className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {remoteLoadStatus==='ready' && <ModInventory client={currentClientMods} server={serverInventory}
              onDisable={setConfirmDeleteMod} busy={!!busyAction||!connected}/>}
            {confirmDeleteMod && <AdminConfirm title="Отключить мод на сервере?" submit="Отключить"
              busy={!!busyAction} onClose={()=>setConfirmDeleteMod(null)} onConfirm={()=>void handleConfirmDeleteMod(confirmDeleteMod)}>
              <code>{confirmDeleteMod}</code>
              <p>Файл переместится в mods-disabled. Изменение вступит в силу после перезапуска сервера.</p>
            </AdminConfirm>}
          </>
        )}

        {/* ================= BRANDING TAB ================= */}
        {tab === 'branding' && remoteLoadStatus==='ready' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="admin-brand-name" className="block text-[11px] text-zinc-400 mb-1">
                  Название проекта / сезона
                </label>
                <input
                  id="admin-brand-name"
                  value={brandName}
                  onChange={(e) => setBrandName(e.target.value)}
                  className="w-full desk-surface border border-white/10 px-3 py-1.5 text-xs text-white"
                />
              </div>
              <div>
                <label htmlFor="admin-brand-subtitle" className="block text-[11px] text-zinc-400 mb-1">
                  Подзаголовок на главном экране
                </label>
                <input
                  id="admin-brand-subtitle"
                  value={brandSubtitle}
                  onChange={(e) => setBrandSubtitle(e.target.value)}
                  className="w-full desk-surface border border-white/10 px-3 py-1.5 text-xs text-white"
                />
              </div>
              <div className="col-span-2">
                <label htmlFor="admin-brand-announcement" className="block text-[11px] text-zinc-400 mb-1">
                  Плашка объявления
                </label>
                <input
                  id="admin-brand-announcement"
                  value={brandAnnouncement}
                  onChange={(e) => setBrandAnnouncement(e.target.value)}
                  className="w-full desk-surface border border-white/10 px-3 py-1.5 text-xs text-white"
                />
              </div>
            </div>

            <div className="desk-surface border border-white/[0.08] p-3 space-y-3">
              <div className="text-xs font-bold text-white">Фон, видео и логотип (без пересборки .exe / .dmg)</div>

              <div className="space-y-1.5">
                <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
                  <div>
                    <label htmlFor="admin-brand-bg-url" className="block text-[11px] text-zinc-400 mb-1">
                      Фоновая картинка (URL или локальный файл)
                    </label>
                    <input
                      id="admin-brand-bg-url"
                      value={brandBgUrl}
                      onChange={(e) => {
                        setPickedBgFile(null);
                        setBrandBgUrl(e.target.value);
                      }}
                      placeholder="https://…"
                      className="w-full bg-[#0c0f0e] border border-white/10 px-2.5 py-1.5 text-xs text-zinc-200"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const p = await api.adminPickMediaFile('image');
                        if (p.error) onToast(p.error);
                        else if (!p.canceled && p.handle && p.name) setPickedBgFile({ handle: p.handle, name: p.name });
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err));
                      }
                    }}
                    className="mc-btn-matte px-3 py-1.5 text-xs font-semibold text-zinc-100 flex items-center gap-1.5"
                  >
                    <ImageIcon className="w-3.5 h-3.5 text-[#64bd86]" />
                    Выбрать
                  </button>
                </div>
                {pickedBgFile && (
                  <div className="inline-flex items-center gap-1.5 bg-[#2f7d4e]/20 border border-[#64bd86]/40 px-2 py-0.5 text-[11px] text-[#8ad7a7]">
                    <span>Будет загружен файл: {pickedBgFile.name}</span>
                    <button
                      type="button"
                      onClick={() => setPickedBgFile(null)}
                      aria-label="Сбросить выбранный файл фона"
                      className="hover:text-white"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="grid grid-cols-[1fr_auto_auto] gap-2 items-end">
                  <div>
                    <label htmlFor="admin-brand-video-url" className="block text-[11px] text-zinc-400 mb-1">
                      Видео-фон (.webm / .mp4, пусто — выключен)
                    </label>
                    <input
                      id="admin-brand-video-url"
                      value={brandVideoUrl}
                      onChange={(e) => {
                        setPickedVideoFile(null);
                        setBrandVideoUrl(e.target.value);
                      }}
                      placeholder="https://…/video.webm"
                      className="w-full bg-[#0c0f0e] border border-white/10 px-2.5 py-1.5 text-xs text-zinc-200"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const p = await api.adminPickMediaFile('video');
                        if (p.error) onToast(p.error);
                        else if (!p.canceled && p.handle && p.name) setPickedVideoFile({ handle: p.handle, name: p.name });
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err));
                      }
                    }}
                    className="mc-btn-matte px-3 py-1.5 text-xs font-semibold text-zinc-100 flex items-center gap-1.5"
                  >
                    <Video className="w-3.5 h-3.5 text-[#64bd86]" />
                    Выбрать
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPickedVideoFile(null);
                      setBrandVideoUrl('');
                    }}
                    className="mc-btn-matte px-2.5 py-1.5 text-xs text-zinc-300"
                  >
                    Убрать
                  </button>
                </div>
                {pickedVideoFile && (
                  <div className="inline-flex items-center gap-1.5 bg-[#2f7d4e]/20 border border-[#64bd86]/40 px-2 py-0.5 text-[11px] text-[#8ad7a7]">
                    <span>Будет загружен файл: {pickedVideoFile.name}</span>
                    <button
                      type="button"
                      onClick={() => setPickedVideoFile(null)}
                      aria-label="Сбросить выбранный видеофайл"
                      className="hover:text-white"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="grid grid-cols-[1fr_auto_auto] gap-2 items-end">
                  <div>
                    <label htmlFor="admin-brand-wordmark-url" className="block text-[11px] text-zinc-400 mb-1">
                      Логотип-заголовок (URL PNG/WebP или пусто для текстового названия)
                    </label>
                    <input
                      id="admin-brand-wordmark-url"
                      value={brandWordmarkUrl}
                      onChange={(e) => {
                        setPickedWordmarkFile(null);
                        setBrandWordmarkUrl(e.target.value);
                      }}
                      placeholder="Пусто — рендерить «Название проекта» текстом"
                      className="w-full bg-[#0c0f0e] border border-white/10 px-2.5 py-1.5 text-xs text-zinc-200"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const p = await api.adminPickMediaFile('wordmark');
                        if (p.error) onToast(p.error);
                        else if (!p.canceled && p.handle && p.name) setPickedWordmarkFile({ handle: p.handle, name: p.name });
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err));
                      }
                    }}
                    className="mc-btn-matte px-3 py-1.5 text-xs font-semibold text-zinc-100"
                  >
                    Выбрать PNG/WebP
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPickedWordmarkFile(null);
                      setBrandWordmarkUrl('');
                    }}
                    className="mc-btn-matte px-2.5 py-1.5 text-xs text-zinc-300"
                  >
                    Текстом
                  </button>
                </div>
                {pickedWordmarkFile && (
                  <div className="inline-flex items-center gap-1.5 bg-[#2f7d4e]/20 border border-[#64bd86]/40 px-2 py-0.5 text-[11px] text-[#8ad7a7]">
                    <span>Будет загружен файл: {pickedWordmarkFile.name}</span>
                    <button
                      type="button"
                      onClick={() => setPickedWordmarkFile(null)}
                      aria-label="Сбросить выбранный логотип"
                      className="hover:text-white"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
              <div>
                <label htmlFor="admin-server-host" className="block text-[10px] text-zinc-400 mb-1">
                  IP сервера
                </label>
                <input
                  id="admin-server-host"
                  value={brandServerHost}
                  onChange={(e) => setBrandServerHost(e.target.value)}
                  className="w-full desk-surface border border-white/10 px-2.5 py-1.5 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="admin-server-port" className="block text-[10px] text-zinc-400 mb-1">
                  Порт
                </label>
                <input
                  id="admin-server-port"
                  value={brandServerPort}
                  onChange={(e) => setBrandServerPort(e.target.value)}
                  inputMode="numeric"
                  className="w-full desk-surface border border-white/10 px-2.5 py-1.5 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="admin-min-launcher" className="block text-[10px] text-zinc-400 mb-1">
                  Мин. версия лаунчера
                </label>
                <input
                  id="admin-min-launcher"
                  value={brandMinLauncher}
                  onChange={(e) => setBrandMinLauncher(e.target.value)}
                  placeholder="1.1.0"
                  className="w-full desk-surface border border-white/10 px-2.5 py-1.5 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="admin-ram-mb" className="block text-[10px] text-zinc-400 mb-1">
                  Реком. RAM (МБ)
                </label>
                <input
                  id="admin-ram-mb"
                  value={brandRamMb}
                  onChange={(e) => setBrandRamMb(e.target.value)}
                  inputMode="numeric"
                  className="w-full desk-surface border border-white/10 px-2.5 py-1.5 text-xs font-mono text-white"
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={()=>setPublish('branding')}
                disabled={!canPublishToRepo || !!busyAction}
                className="mc-btn-play px-4 py-2 text-xs font-bold text-white disabled:opacity-45 flex items-center gap-1.5"
              >
                <Rocket className="w-3.5 h-3.5" />
                {busyAction === 'publish-brand' ? 'Публикация…' : 'Опубликовать оформление всем'}
              </button>
            </div>
          </div>
        )}

        {/* ================= CONSOLE & SERVER TAB ================= */}
        {tab === 'console' && (
          <div className="ad-console-workspace">
            <div className="desk-surface border border-white/[0.08] p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <Server className="w-4 h-4 text-[#64bd86]" />
                <span className="font-bold text-white">Управление сервером</span>
                {pteroRes && (
                  <span className="font-mono text-[11px] text-zinc-300">
                    ({pteroRes.state} · CPU {pteroRes.cpuPercent.toFixed(0)}% · {formatBytesShort(pteroRes.memoryBytes)})
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {secretsStatus?.hasPterodactylKey ? (
                  <>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={async () => {
                        setBusyAction('ptero-start');
                        try {
                          const r = await api.adminPteroPower('start');
                          onToast(r.ok ? 'Запуск отправлен' : r.error || 'Ошибка');
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : String(err));
                        } finally {
                          setBusyAction(null);
                        }
                      }}
                      className="mc-btn-matte px-2.5 py-1 text-xs text-[#8ad7a7]"
                    >
                      Старт
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => setConfirmPower('restart')}
                      className="mc-btn-matte px-2.5 py-1 text-xs text-amber-200"
                    >
                      Рестарт
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => setConfirmPower('stop')}
                      className="mc-btn-matte px-2.5 py-1 text-xs text-red-300"
                    >
                      Стоп
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={loadPterodactylOverview}
                      aria-label="Обновить статус панели"
                      className="mc-btn-matte px-2 py-1 text-xs text-zinc-300"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busyAction !== null || !connected}
                    onClick={() => setConfirmPower('stop')}
                    aria-label="Сохранить и остановить сервер"
                    className="mc-btn-matte px-3 py-1 text-xs font-semibold text-red-300 flex items-center gap-1"
                  >
                    <Power className="w-3.5 h-3.5" />
                    Сохранить и остановить
                  </button>
                )}
              </div>
            </div>

            {confirmPower && (
              <AdminConfirm
                title={confirmPower === 'restart' ? 'Перезапустить сервер?' : 'Остановить сервер?'}
                submit={confirmPower === 'restart' ? 'Перезапустить' : 'Остановить'}
                busy={!!busyAction}
                onClose={() => setConfirmPower(null)}
                onConfirm={async () => {
                  const sig = confirmPower;
                  setConfirmPower(null);
                  setBusyAction('ptero-power');
                  try {
                    const res = secretsStatus?.hasPterodactylKey
                      ? await api.adminPteroPower(sig)
                      : await api.adminStopServer(targetServerProfileId, true);
                    onToast(res.ok ? 'Команда отправлена' : res.error || 'Не удалось отправить команду.');
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : String(err));
                  } finally {
                    setBusyAction(null);
                  }
                }}
              >
                <p>{secretsStatus?.hasPterodactylKey
                  ? 'Сервер InCloudGame · ' + secretsStatus.pterodactylServerId
                  : 'Профиль · ' + (targetServerProfileId ?? 'текущий')}</p>
                <p>{metrics ? 'Сейчас в сети ' + metrics.onlineCount + '. ' : 'Число игроков неизвестно. '}
                  Все активные игроки будут отключены.</p>
                {confirmPower === 'stop' && !secretsStatus?.hasPterodactylKey &&
                  <p>Перед выключением мир сохранится. Для запуска потребуется панель хостинга.</p>}
              </AdminConfirm>
            )}

            <AdminConsole profileId={targetServerProfileId} connected={connected} busy={!!busyAction} setBusy={setBusyAction}
              lines={logLines} setLines={setLogLines} onToast={onToast} session={consoleSession}/>

            {secretsStatus?.hasPterodactylKey && (
              <div className="desk-surface border border-white/[0.08] p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5 text-[#64bd86]" />
                    Бэкапы InCloudGame ({pteroBackups.length})
                  </div>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={async () => {
                      setBusyAction('create-backup');
                      try {
                        const res = await api.adminPteroCreateBackup(`admin-${Date.now()}`);
                        if (res.ok) {
                          onToast('Создание бэкапа запущено');
                          await loadPterodactylOverview();
                        } else {
                          onToast(res.error || 'Не удалось создать бэкап');
                        }
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                    className="mc-btn-matte px-2.5 py-1 text-[11px] font-semibold text-[#8ad7a7] flex items-center gap-1"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    {busyAction === 'create-backup' ? 'Создание…' : 'Создать бэкап'}
                  </button>
                </div>
                <div className="space-y-1 max-h-36 overflow-y-auto">
                  {pteroBackups.map((b) => (
                    <div key={b.uuid} className="flex items-center justify-between text-xs bg-black/25 px-2.5 py-1">
                      <span className="text-zinc-200 truncate">{b.name}</span>
                      <span className="font-mono text-[11px] text-zinc-400">
                        {formatBytesShort(b.bytes)} · {b.isSuccessful ? 'OK' : '…'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ================= SETUP TAB ================= */}
        {tab === 'setup' && (
          <form onSubmit={handleSaveSecrets} className="space-y-4">
            {secretsStatus?.persistenceWarning && (
              <div className="p-2.5 bg-amber-950/35 border border-amber-500/40 text-xs text-amber-200">
                {secretsStatus.persistenceWarning}
              </div>
            )}

            <div className="desk-surface border border-white/[0.08] p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-bold text-white">GitHub для публикаций модов и оформления</div>
                  <div className="text-[11px] text-zinc-400 mt-0.5">
                    Токен шифруется локально в системном Keychain/DPAPI и никогда не попадает в Git.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => api.openExternal('https://github.com/settings/personal-access-tokens/new')}
                  className="mc-btn-matte px-2.5 py-1 text-[11px] font-semibold text-[#8ad7a7] flex items-center gap-1"
                >
                  Создать токен <ExternalLink className="w-3 h-3" />
                </button>
              </div>

              <div className="text-[11px] text-zinc-400 bg-black/25 px-2.5 py-1.5 border border-white/[0.06]">
                Права Fine-grained токена только для репозитория <code className="text-zinc-200">{ghRepoInput}</code>: <strong>Contents: Read and write</strong> и <strong>Actions: Read-only</strong>.
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="admin-gh-repo" className="block text-[11px] text-zinc-400 mb-1">
                    Репозиторий (owner/repo)
                  </label>
                  <input
                    id="admin-gh-repo"
                    value={ghRepoInput}
                    onChange={(e) => setGhRepoInput(e.target.value)}
                    className="w-full bg-[#0c0f0e] border border-white/10 px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label htmlFor="admin-gh-token" className="block text-[11px] text-zinc-400 mb-1">
                    GitHub Fine-grained Token ({secretsStatus?.hasGithubToken ? 'сохранён ✓' : 'не задан'})
                  </label>
                  <input
                    id="admin-gh-token"
                    type="password"
                    value={ghTokenInput}
                    onChange={(e) => setGhTokenInput(e.target.value)}
                    placeholder={secretsStatus?.hasGithubToken ? '•••••••• (оставьте пустым, чтобы не менять)' : 'github_pat_…'}
                    className="w-full bg-[#0c0f0e] border border-white/10 px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={async () => {
                    setBusyAction('test-gh');
                    try {
                      const res = await api.adminTestGithub();
                      onToast(res.ok ? `GitHub OK: ${res.repo}` : res.error || 'Проверка не пройдена');
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : String(err));
                    } finally {
                      setBusyAction(null);
                    }
                  }}
                  className="mc-btn-matte px-3 py-1 text-xs font-semibold text-zinc-200 flex items-center gap-1"
                >
                  <UserCheck className="w-3.5 h-3.5 text-[#64bd86]" />
                  {busyAction === 'test-gh' ? 'Проверка…' : 'Проверить GitHub'}
                </button>
                {(ghTokenInput.trim() || ghRepoInput.trim() !== (secretsStatus?.githubRepo ?? '')) && (
                  <span className="text-[11px] text-amber-300">Сначала нажмите «Сохранить ключи»</span>
                )}
              </div>
            </div>

            <div className="desk-surface border border-white/[0.08] p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-bold text-white">InCloudGame Pterodactyl API (опционально)</div>
                  <div className="text-[11px] text-zinc-400 mt-0.5">
                    При смене URL панели старый ключ автоматически сбрасывается.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => api.openExternal('https://panel.incloudgame.ru/account/api')}
                  className="mc-btn-matte px-2.5 py-1 text-[11px] font-semibold text-zinc-200 flex items-center gap-1"
                >
                  API в панели <ExternalLink className="w-3 h-3" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="admin-ptero-url" className="block text-[11px] text-zinc-400 mb-1">
                    URL панели
                  </label>
                  <input
                    id="admin-ptero-url"
                    value={pteroUrlInput}
                    onChange={(e) => setPteroUrlInput(e.target.value)}
                    className="w-full bg-[#0c0f0e] border border-white/10 px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label htmlFor="admin-ptero-id" className="block text-[11px] text-zinc-400 mb-1">
                    ID сервера
                  </label>
                  <input
                    id="admin-ptero-id"
                    value={pteroIdInput}
                    onChange={(e) => setPteroIdInput(e.target.value)}
                    className="w-full bg-[#0c0f0e] border border-white/10 px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label htmlFor="admin-ptero-key" className="block text-[11px] text-zinc-400 mb-1">
                    Client API Key ({secretsStatus?.hasPterodactylKey ? 'сохранён ✓' : 'нет'})
                  </label>
                  <input
                    id="admin-ptero-key"
                    type="password"
                    value={pteroKeyInput}
                    onChange={(e) => setPteroKeyInput(e.target.value)}
                    placeholder={secretsStatus?.hasPterodactylKey ? '••••••••' : 'ptlc_…'}
                    className="w-full bg-[#0c0f0e] border border-white/10 px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={async () => {
                      setBusyAction('test-ptero');
                      try {
                        const res = await api.adminTestPterodactyl();
                        onToast(res.ok ? `Панель OK: ${res.resources?.state}` : res.error || 'Не удалось подключиться');
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                    className="mc-btn-matte px-3 py-1 text-xs font-semibold text-zinc-200"
                  >
                    {busyAction === 'test-ptero' ? 'Проверка…' : 'Проверить панель'}
                  </button>
                  {(pteroKeyInput.trim() ||
                    pteroUrlInput.trim() !== (secretsStatus?.pterodactylUrl ?? '') ||
                    pteroIdInput.trim() !== (secretsStatus?.pterodactylServerId ?? '')) && (
                    <span className="text-[11px] text-amber-300">Сначала сохраните ключи</span>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={busyAction === 'save-secrets'}
                  className="mc-btn-play px-4 py-1.5 text-xs font-bold text-white"
                >
                  {busyAction === 'save-secrets' ? 'Сохранение…' : 'Сохранить ключи'}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
