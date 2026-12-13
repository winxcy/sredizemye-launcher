import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Ban,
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
  Search,
  Send,
  Server,
  Shield,
  Terminal,
  Trash2,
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
  AdminPlayerRecord,
  AdminPterodactylBackup,
  AdminPterodactylResources,
  AdminSecretsStatus,
  AdminServerModEntry,
  AdminWorkflowRunInfo,
  PackFileEntry,
} from '../../shared/types';
import { reviewMods, type CompatibilityReport } from '../../shared/mod-compatibility';
import { applyModSyncSelections } from '../../shared/admin-mod-plan';
import { PlayerHeadAvatar } from './PlayerHeadAvatar';
import { AdminDiagnosticsTab } from './AdminDiagnosticsTab';

type AdminTab = 'players' | 'diagnostics' | 'mods' | 'branding' | 'console' | 'setup';
type PlayerFilter = 'online' | 'all' | 'bans_wl';

interface AdminPanelProps {
  adminState: AdminBridgeState;
  activeProfileId?: string;
  onBack: () => void;
  onToast: (msg: string) => void;
  onRefreshLauncherUpdates: () => Promise<void>;
}

function formatDuration(totalSec: number): string {
  if (!totalSec || totalSec < 60) return '< 1 м';
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  return hrs > 0 ? `${hrs} ч ${mins} м` : `${mins} м`;
}

function formatDateTime(ms: number): string {
  if (!ms || ms <= 0) return '—';
  try {
    return new Date(ms).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '—';
  }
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
  activeProfileId,
  onBack,
  onToast,
  onRefreshLauncherUpdates,
}) => {
  const [tab, setTab] = useState<AdminTab>('players');
  const [secretsStatus, setSecretsStatus] = useState<AdminSecretsStatus | null>(null);

  // Remote GitHub pack state + concurrency guard
  const [remoteLoadStatus, setRemoteLoadStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [remoteLoadError, setRemoteLoadError] = useState<string | null>(null);
  const [baseRevisionSha, setBaseRevisionSha] = useState<string | null>(null);
  const [planBaseSha, setPlanBaseSha] = useState<string | null>(null);
  const [pendingDeploySha, setPendingDeploySha] = useState<string | null>(null);
  const loadGenRef = useRef(0);

  // Players tab state
  const [playerFilter, setPlayerFilter] = useState<PlayerFilter>('all');
  const [playerQuery, setPlayerQuery] = useState('');
  const [broadcastText, setBroadcastText] = useState('');
  const [manualNick, setManualNick] = useState('');
  const [banTarget, setBanTarget] = useState<{ name: string; uuid?: string } | null>(null);
  const [banReason, setBanReason] = useState('Нарушение правил сервера');
  const [pendingPlayerConfirm, setPendingPlayerConfirm] = useState<
    | { type: 'kick'; name: string }
    | { type: 'op'; name: string; nextOp: boolean }
    | null
  >(null);
  const [confirmDeleteMod, setConfirmDeleteMod] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const consolePreRef = useRef<HTMLPreElement | null>(null);
  const mountedRef = useRef(true);

  // Mods & pack tab state
  const [packConfig, setPackConfig] = useState<AdminPackEditableConfig | null>(null);
  const [currentClientMods, setCurrentClientMods] = useState<PackFileEntry[]>([]);
  const [serverMods, setServerMods] = useState<AdminServerModEntry[]>([]);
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
  const [commandInput, setCommandInput] = useState('');
  const [commandOutput, setCommandOutput] = useState<string[]>([]);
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
    setServerMods([]);
    setLogLines([]);
    setCommandOutput([]);
    setPteroRes(null);
    setPteroBackups([]);
    setBanTarget(null);
    setPendingPlayerConfirm(null);
    setConfirmDeleteMod(null);
    setConfirmPower(null);
    resetDrafts();
    api.adminConnectBridge(activeProfileId).catch(() => {});
    loadRemotePackRef.current(activeProfileId);
  }, [activeProfileId, api]);

  const targetProfileMatches =
    !adminState.targetProfileId || !activeProfileId || adminState.targetProfileId === activeProfileId;
  const scopedSnapshot = targetProfileMatches ? adminState.snapshot : null;

  useEffect(() => {
    if (scopedSnapshot?.recentLogs) {
      setLogLines(scopedSnapshot.recentLogs);
    }
  }, [scopedSnapshot]);

  // Auto-scroll server console log pane whenever logs or command outputs update
  useEffect(() => {
    if (tab !== 'console') return;
    const pre = consolePreRef.current;
    if (pre) {
      pre.scrollTop = pre.scrollHeight;
    }
  }, [tab, logLines, commandOutput]);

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

  const snapshot = scopedSnapshot;
  const metrics = snapshot?.metrics;
  const targetServerProfileId = activeProfileId ?? packConfig?.profileId;
  const canPublishToRepo = remoteLoadStatus === 'ready' && Boolean(baseRevisionSha);

  const filteredPlayers = useMemo(() => {
    const list: AdminPlayerRecord[] = snapshot?.players ?? [];
    const q = playerQuery.trim().toLowerCase();
    return list.filter((p) => {
      if (playerFilter === 'online' && !p.online) return false;
      if (playerFilter === 'bans_wl' && !p.banned && !p.whitelisted && !p.op) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || p.uuid.toLowerCase().includes(q);
    });
  }, [snapshot?.players, playerFilter, playerQuery]);

  const handleReconnectBridge = async () => {
    setBusyAction('bridge');
    try {
      const res = await api.adminConnectBridge(targetServerProfileId);
      if (res.ok) onToast('Админ-мост (Ed25519 + ECDH + AES-256-GCM) подключён');
      else onToast(res.error || 'Не удалось подключиться к серверу');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshSnapshot = async () => {
    setBusyAction('snap');
    try {
      const res = await api.adminRefreshSnapshot(targetServerProfileId);
      if (!res.ok) onToast(res.error || 'Ошибка обновления данных');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!broadcastText.trim()) return;
    setBusyAction('broadcast');
    try {
      const res = await api.adminBroadcast(broadcastText.trim(), targetServerProfileId);
      if (res.ok) {
        setBroadcastText('');
        onToast('Объявление отправлено в игровой чат');
      } else {
        onToast(res.error || 'Не удалось отправить сообщение');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmBan = async () => {
    if (!banTarget || busyAction) return;
    const targetName = banTarget.name;
    setBusyAction(`ban:${targetName}`);
    try {
      const res = await api.adminBanPlayer({
        name: targetName,
        uuid: banTarget.uuid,
        reason: banReason.trim() || 'Заблокирован администратором',
        expectedProfileId: targetServerProfileId,
      });
      setBanTarget(null);
      if (res.ok && manualNick.trim().toLowerCase() === targetName.toLowerCase()) {
        setManualNick('');
      }
      onToast(res.ok ? `Игрок ${targetName} забанен` : res.error || 'Ошибка бана');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmPlayerAction = async () => {
    if (!pendingPlayerConfirm || busyAction) return;
    const action = pendingPlayerConfirm;
    setBusyAction(`player:${action.type}:${action.name}`);
    try {
      if (action.type === 'kick') {
        const res = await api.adminKickPlayer({
          name: action.name,
          reason: 'Кикнут администратором',
          expectedProfileId: targetServerProfileId,
        });
        onToast(res.ok ? `${action.name} кикнут` : res.error || 'Ошибка');
      } else {
        const res = await api.adminSetOp({
          name: action.name,
          op: action.nextOp,
          expectedProfileId: targetServerProfileId,
        });
        onToast(res.ok ? `Права OP для ${action.name} обновлены` : res.error || 'Ошибка');
      }
      setPendingPlayerConfirm(null);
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
    setBusyAction('scan');
    try {
      const srvRes = await api.adminListServerMods(targetServerProfileId);
      if (!srvRes.ok || !srvRes.mods) {
        onToast(srvRes.error || 'Не удалось получить моды с сервера');
        return;
      }
      setServerMods(srvRes.mods);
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

  const handleRunCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commandInput.trim()) return;
    const cmd = commandInput.trim();
    setBusyAction('cmd');
    try {
      const res = await api.adminRunCommand(cmd, targetServerProfileId);
      if (res.ok) {
        setCommandInput('');
        setCommandOutput((prev) => [
          ...prev.slice(-30),
          `> /${cmd.replace(/^\//, '')}`,
          ...(res.output && res.output.length > 0 ? res.output : ['(команда выполнена)']),
        ]);
        const tail = await api.adminLogsTail(160, targetServerProfileId);
        if (tail.ok && tail.lines) setLogLines(tail.lines);
      } else {
        onToast(res.error || 'Ошибка команды');
      }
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
      await loadRemotePack(activeProfileId);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const tabItems: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id: 'players', label: 'Игроки', icon: <Users className="w-3.5 h-3.5" /> },
    { id: 'diagnostics', label: 'БТ-Диагностика', icon: <Activity className="w-3.5 h-3.5" /> },
    { id: 'mods', label: 'Сборка и моды', icon: <Package className="w-3.5 h-3.5" /> },
    { id: 'branding', label: 'Оформление', icon: <Palette className="w-3.5 h-3.5" /> },
    { id: 'console', label: 'Консоль и сервер', icon: <Terminal className="w-3.5 h-3.5" /> },
    { id: 'setup', label: 'Подключение', icon: <KeyRound className="w-3.5 h-3.5" /> },
  ];

  const trackedWorkflow = pendingDeploySha
    ? workflows.find((w) => w.workflowFile === 'pack-release.yml' && w.headSha === pendingDeploySha)
    : workflows[0];

  return (
    <div className="workspace-panel flex-1 flex flex-col min-h-0">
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
          {packConfig && (
            <span className="text-[11px] font-mono text-zinc-400 shrink-0">
              [{packConfig.profileId} · v{packConfig.version}]
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 border ${
              adminState.status === 'connected'
                ? 'bg-[#2f7d4e]/20 border-[#64bd86]/40 text-[#8ad7a7]'
                : adminState.status === 'connecting'
                  ? 'bg-amber-950/30 border-amber-500/30 text-amber-200'
                  : 'bg-zinc-900 border-white/10 text-zinc-400'
            }`}
          >
            {adminState.status === 'connected' ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
            {adminState.status === 'connected'
              ? 'Мост ECDH активен'
              : adminState.status === 'connecting'
                ? 'Подключение…'
                : 'Мост отключён'}
          </span>

          {adminState.status !== 'connected' && (
            <button
              type="button"
              onClick={handleReconnectBridge}
              disabled={busyAction === 'bridge'}
              className="mc-btn-matte px-2.5 py-1 text-[11px] font-semibold text-zinc-200 hover:text-white"
            >
              Подключить
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Разделы админ-панели"
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          const idx = tabItems.findIndex((item) => item.id === tab);
          const next = tabItems[(idx + (e.key === 'ArrowRight' ? 1 : -1) + tabItems.length) % tabItems.length];
          setTab(next.id);
          e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[tabItems.indexOf(next)]?.focus();
          if (next.id === 'console' && secretsStatus?.hasPterodactylKey) {
            loadPterodactylOverview();
          }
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
            onClick={() => {
              setTab(t.id);
              if (t.id === 'console' && secretsStatus?.hasPterodactylKey) {
                loadPterodactylOverview();
              }
            }}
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
      {adminState.error && (tab === 'players' || tab === 'diagnostics' || tab === 'console') && (
        <div className="mx-4 mt-3 px-3 py-2 bg-amber-950/35 border border-amber-500/35 text-xs text-amber-200 flex items-center justify-between gap-2 shrink-0">
          <span className="truncate">{adminState.error}</span>
          <button
            type="button"
            onClick={handleReconnectBridge}
            className="mc-btn-matte px-2.5 py-1 text-[11px] font-semibold text-white shrink-0"
          >
            Повторить
          </button>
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
      <div key={tab} className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* ================= DIAGNOSTICS TAB ================= */}
        {tab === 'diagnostics' && (
          <AdminDiagnosticsTab
            targetProfileId={targetServerProfileId}
            bridgeConnected={adminState.status === 'connected'}
            onToast={onToast}
          />
        )}

        {/* ================= PLAYERS TAB ================= */}
        {tab === 'players' && (
          <>
            <div className="grid grid-cols-5 gap-2">
              <div className="desk-surface border border-white/[0.08] px-3 py-2">
                <div className="text-[10px] text-zinc-400 uppercase">Онлайн</div>
                <div className="text-sm font-bold text-white mt-0.5">
                  {metrics ? `${metrics.onlineCount} / ${metrics.maxPlayers}` : '—'}
                </div>
              </div>
              <div className="desk-surface border border-white/[0.08] px-3 py-2">
                <div className="text-[10px] text-zinc-400 uppercase">TPS / MSPT</div>
                <div className="text-sm font-bold text-[#64bd86] mt-0.5">
                  {metrics ? `${metrics.tps.toFixed(1)} · ${metrics.mspt.toFixed(0)}мс` : '—'}
                </div>
              </div>
              <div className="desk-surface border border-white/[0.08] px-3 py-2">
                <div className="text-[10px] text-zinc-400 uppercase">Память JVM</div>
                <div className="text-sm font-bold text-zinc-100 mt-0.5">
                  {metrics ? `${(metrics.ramUsedMb / 1024).toFixed(1)} / ${(metrics.ramMaxMb / 1024).toFixed(0)} ГБ` : '—'}
                </div>
              </div>
              <div className="desk-surface border border-white/[0.08] px-3 py-2 flex items-center justify-between">
                <div>
                  <div className="text-[10px] text-zinc-400 uppercase">Whitelist</div>
                  <div className="text-xs font-bold text-zinc-200 mt-0.5">
                    {metrics ? (metrics.whitelistEnabled ? 'Включён' : 'Выключен') : '—'}
                  </div>
                </div>
                {metrics && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={async () => {
                      setBusyAction('wl-toggle');
                      try {
                        const res = await api.adminSetWhitelist({
                          enabled: !metrics.whitelistEnabled,
                          expectedProfileId: targetServerProfileId,
                        });
                        onToast(res.ok ? 'Whitelist обновлён' : res.error || 'Ошибка');
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                    className="mc-btn-matte px-2 py-1 text-[11px] font-semibold text-zinc-200 shrink-0"
                  >
                    {metrics.whitelistEnabled ? 'Выкл' : 'Вкл'}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={handleRefreshSnapshot}
                disabled={busyAction === 'snap'}
                className="desk-surface border border-white/[0.08] px-3 py-2 flex items-center justify-center gap-1.5 text-xs font-semibold text-zinc-200 transition"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-[#64bd86] ${busyAction === 'snap' ? 'animate-spin' : ''}`} />
                Обновить
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <form onSubmit={handleBroadcast} className="flex gap-1.5">
                <input
                  value={broadcastText}
                  onChange={(e) => setBroadcastText(e.target.value)}
                  placeholder="Объявление в игровой чат…"
                  className="flex-1 desk-surface border border-white/10 px-2.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#64bd86]"
                />
                <button
                  type="submit"
                  disabled={!broadcastText.trim() || busyAction === 'broadcast'}
                  className="mc-btn-matte px-3 py-1.5 text-xs font-semibold text-zinc-100 disabled:opacity-40 flex items-center gap-1"
                >
                  <Send className="w-3.5 h-3.5 text-[#64bd86]" />
                  В чат
                </button>
              </form>

              <div className="flex gap-1.5">
                <input
                  value={manualNick}
                  onChange={(e) => setManualNick(e.target.value)}
                  placeholder="Ник для ручного бана / WL…"
                  className="flex-1 desk-surface border border-white/10 px-2.5 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#64bd86]"
                />
                <button
                  type="button"
                  disabled={!manualNick.trim() || busyAction !== null}
                  onClick={() => {
                    setPendingPlayerConfirm(null);
                    setBanTarget({ name: manualNick.trim() });
                    setBanReason('Заблокирован администратором');
                  }}
                  className="mc-btn-matte px-2.5 py-1.5 text-xs font-semibold text-red-300 disabled:opacity-40"
                >
                  Бан
                </button>
                <button
                  type="button"
                  disabled={!manualNick.trim() || busyAction !== null}
                  onClick={async () => {
                    const nick = manualNick.trim();
                    setBusyAction(`wl-add:${nick}`);
                    try {
                      const res = await api.adminSetWhitelist({
                        addName: nick,
                        expectedProfileId: targetServerProfileId,
                      });
                      onToast(res.ok ? `${nick} добавлен в Whitelist` : res.error || 'Ошибка');
                      if (res.ok) setManualNick('');
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : String(err));
                    } finally {
                      setBusyAction(null);
                    }
                  }}
                  className="mc-btn-matte px-2.5 py-1.5 text-xs font-semibold text-[#8ad7a7] disabled:opacity-40"
                >
                  +WL
                </button>
              </div>
            </div>

            {banTarget && (
              <div className="p-3 bg-red-950/35 border border-red-500/40 flex items-center gap-2">
                <Ban className="w-4 h-4 text-red-400 shrink-0" />
                <span className="text-xs font-semibold text-white shrink-0">Бан {banTarget.name}:</span>
                <input
                  value={banReason}
                  onChange={(e) => setBanReason(e.target.value)}
                  placeholder="Причина бана…"
                  className="flex-1 bg-[#0c0f0e] border border-white/15 px-2.5 py-1 text-xs text-white"
                />
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleConfirmBan}
                  className="px-3 py-1 bg-red-700 hover:bg-red-600 disabled:opacity-50 text-xs font-bold text-white"
                >
                  {busyAction?.startsWith('ban:') ? 'Блокировка…' : 'Забанить'}
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => setBanTarget(null)}
                  className="mc-btn-matte px-2.5 py-1 text-xs text-zinc-300"
                >
                  Отмена
                </button>
              </div>
            )}

            {pendingPlayerConfirm && (
              <div className="p-3 bg-amber-950/35 border border-amber-500/40 flex items-center justify-between gap-2 text-xs">
                <span className="text-amber-100">
                  {pendingPlayerConfirm.type === 'kick'
                    ? `Кикнуть игрока ${pendingPlayerConfirm.name} с сервера?`
                    : pendingPlayerConfirm.nextOp
                      ? `Выдать права администратора (OP) игроку ${pendingPlayerConfirm.name}?`
                      : `Снять права администратора (OP) с игрока ${pendingPlayerConfirm.name}?`}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={handleConfirmPlayerAction}
                    className="px-3 py-1 bg-amber-700 hover:bg-amber-600 disabled:opacity-50 text-xs font-bold text-white"
                  >
                    {busyAction?.startsWith('player:') ? 'Выполнение…' : 'Подтвердить'}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => setPendingPlayerConfirm(null)}
                    className="mc-btn-matte px-2.5 py-1 text-xs text-zinc-300"
                  >
                    Отмена
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                {(
                  [
                    ['all', `Все игроки (${snapshot?.players.length ?? 0})`],
                    ['online', `Онлайн (${snapshot?.onlinePlayers.length ?? 0})`],
                    ['bans_wl', 'Баны / WL / OP'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPlayerFilter(key)}
                    className={`px-2.5 py-1 text-xs font-semibold border transition ${
                      playerFilter === key
                        ? 'bg-[#2f7d4e]/25 border-[#64bd86]/45 text-white'
                        : 'desk-surface border-white/[0.08] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="relative w-56">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  value={playerQuery}
                  onChange={(e) => setPlayerQuery(e.target.value)}
                  placeholder="Поиск по нику / UUID…"
                  className="w-full desk-surface border border-white/10 pl-8 pr-2.5 py-1 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#64bd86]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              {filteredPlayers.length === 0 && (
                <div className="p-6 text-center text-xs text-zinc-400 desk-surface border border-white/[0.06]">
                  {adminState.status !== 'connected'
                    ? 'Подключите админ-мост к запущенному серверу для просмотра игроков.'
                    : 'Игроки по фильтру не найдены.'}
                </div>
              )}

              {filteredPlayers.map((pl) => {
                const live = snapshot?.onlinePlayers.find((o) => o.uuid === pl.uuid);
                return (
                  <div
                    key={pl.uuid || pl.name}
                    className="desk-surface border border-white/[0.08] px-3 py-2 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <PlayerHeadAvatar name={pl.name} size={28} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-bold text-white truncate">{pl.name}</span>
                          {pl.online && (
                            <span className="px-1.5 py-0.5 bg-[#2f7d4e]/30 border border-[#64bd86]/45 text-[10px] font-semibold text-[#8ad7a7]">
                              ОНЛАЙН
                            </span>
                          )}
                          {pl.banned && (
                            <span
                              title={pl.banReason || 'Забанен'}
                              className="px-1.5 py-0.5 bg-red-950/60 border border-red-500/45 text-[10px] font-semibold text-red-300"
                            >
                              БАН{pl.banReason ? `: ${pl.banReason}` : ''}
                            </span>
                          )}
                          {pl.op && (
                            <span className="px-1.5 py-0.5 bg-[#dfaa4c]/20 border border-[#dfaa4c]/45 text-[10px] font-semibold text-[#f2ca77]">
                              OP
                            </span>
                          )}
                          {pl.whitelisted && (
                            <span className="px-1.5 py-0.5 bg-sky-950/50 border border-sky-500/40 text-[10px] font-semibold text-sky-300">
                              WL
                            </span>
                          )}
                        </div>

                        <div className="text-[11px] text-zinc-400 flex items-center gap-2 mt-0.5 flex-wrap">
                          <span>Вход: {formatDateTime(pl.lastSeenMs)}</span>
                          <span>·</span>
                          <span>Входов: {pl.joinCount}</span>
                          <span>·</span>
                          <span>Время: {formatDuration(pl.totalPlaySeconds)}</span>
                          {live && (
                            <>
                              <span>·</span>
                              <span className="font-mono text-zinc-300">
                                {live.pingMs} мс · {live.dimension.replace('minecraft:', '')} ({live.x}, {live.y}, {live.z})
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {pl.online && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => {
                            setBanTarget(null);
                            setPendingPlayerConfirm({ type: 'kick', name: pl.name });
                          }}
                          className="mc-btn-matte px-2 py-1 text-[11px] text-zinc-200 hover:text-white"
                        >
                          Кик
                        </button>
                      )}
                      {pl.banned ? (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={async () => {
                            setBusyAction(`unban:${pl.name}`);
                            try {
                              const res = await api.adminUnbanPlayer({
                                name: pl.name,
                                uuid: pl.uuid || undefined,
                                expectedProfileId: targetServerProfileId,
                              });
                              onToast(res.ok ? `${pl.name} разбанен` : res.error || 'Ошибка');
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : String(err));
                            } finally {
                              setBusyAction(null);
                            }
                          }}
                          className="mc-btn-matte px-2 py-1 text-[11px] font-semibold text-[#8ad7a7]"
                        >
                          Разбан
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => {
                            setPendingPlayerConfirm(null);
                            setBanTarget({ name: pl.name, uuid: pl.uuid || undefined });
                            setBanReason('Нарушение правил сервера');
                          }}
                          className="mc-btn-matte px-2 py-1 text-[11px] font-semibold text-red-300 hover:text-red-200"
                        >
                          Бан
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={async () => {
                          setBusyAction(`wl:${pl.name}`);
                          try {
                            const res = await api.adminSetWhitelist(
                              pl.whitelisted
                                ? { removeName: pl.name, expectedProfileId: targetServerProfileId }
                                : { addName: pl.name, expectedProfileId: targetServerProfileId },
                            );
                            onToast(res.ok ? `Whitelist для ${pl.name} обновлён` : res.error || 'Ошибка');
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : String(err));
                          } finally {
                            setBusyAction(null);
                          }
                        }}
                        title={pl.whitelisted ? 'Убрать из Whitelist' : 'Добавить в Whitelist'}
                        className="mc-btn-matte px-2 py-1 text-[11px] text-zinc-300 hover:text-white"
                      >
                        {pl.whitelisted ? '−WL' : '+WL'}
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => {
                          setBanTarget(null);
                          setPendingPlayerConfirm({ type: 'op', name: pl.name, nextOp: !pl.op });
                        }}
                        className="mc-btn-matte px-2 py-1 text-[11px] text-amber-200 hover:text-white"
                      >
                        {pl.op ? '−OP' : '+OP'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* ================= MODS & PACK TAB ================= */}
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
                disabled={busyAction === 'scan' || !canPublishToRepo}
                className="mc-btn-play px-3.5 py-2 text-xs font-bold text-white disabled:opacity-45 flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'scan' ? 'animate-spin' : ''}`} />
                Подтянуть и сверить моды с сервера
              </button>

              <button
                type="button"
                onClick={handleUploadCustomJar}
                disabled={busyAction === 'upload-jar'}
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
                    onClick={handlePublishMods}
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
                  disabled={busyAction === 'mr-search'}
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
                            disabled={busyAction === `mr:${h.projectId}`}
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

            {serverMods.length > 0 && (
              <div className="desk-surface border border-white/[0.08] p-3 space-y-2">
                <div className="text-xs font-bold text-zinc-200">Файлы в /mods/ на сервере ({serverMods.length})</div>
                {confirmDeleteMod && (
                  <div className="p-2.5 bg-red-950/40 border border-red-500/40 flex items-center justify-between gap-2 text-xs">
                    <span className="text-red-200 truncate">
                      Отключить <strong className="font-mono text-white">{confirmDeleteMod}</strong> на сервере (в mods-disabled/)?
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => handleConfirmDeleteMod(confirmDeleteMod)}
                        className="px-3 py-1 bg-red-700 hover:bg-red-600 disabled:opacity-50 font-bold text-white"
                      >
                        {busyAction?.startsWith('del-mod:') ? 'Удаление…' : 'Отключить'}
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => setConfirmDeleteMod(null)}
                        className="mc-btn-matte px-2.5 py-1 text-zinc-300"
                      >
                        Отмена
                      </button>
                    </div>
                  </div>
                )}
                <div className="space-y-1 max-h-52 overflow-y-auto">
                  {serverMods.map((m) => (
                    <div key={m.filename} className="flex items-center justify-between gap-2 px-2 py-1 bg-black/25 text-xs">
                      <span className="font-mono text-zinc-200 truncate">{m.filename}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[11px] text-zinc-500">{formatBytesShort(m.size)}</span>
                        {!m.filename.toLowerCase().startsWith('sredizemye-voice-bridge') && (
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() => setConfirmDeleteMod(m.filename)}
                            title="Отключить на сервере (в mods-disabled/)"
                            aria-label={`Отключить мод ${m.filename}`}
                            className="p-1 text-zinc-500 hover:text-red-400 disabled:opacity-40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {/* ================= BRANDING TAB ================= */}
        {tab === 'branding' && (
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
                onClick={handlePublishBranding}
                disabled={!canPublishToRepo || busyAction === 'publish-brand'}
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
          <div className="space-y-3">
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
                    disabled={busyAction !== null}
                    onClick={() => setConfirmPower('stop')}
                    className="mc-btn-matte px-3 py-1 text-xs font-semibold text-red-300 flex items-center gap-1"
                  >
                    <Power className="w-3.5 h-3.5" />
                    Сохранить и остановить (через мод)
                  </button>
                )}
              </div>
            </div>

            {confirmPower && (
              <div className="p-2.5 bg-red-950/40 border border-red-500/40 flex items-center justify-between text-xs">
                <span className="text-red-200">
                  Подтвердить {confirmPower === 'restart' ? 'перезапуск' : 'остановку'} сервера (сейчас онлайн {metrics?.onlineCount ?? '?'} чел.)?
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={async () => {
                      const sig = confirmPower;
                      setConfirmPower(null);
                      setBusyAction('ptero-power');
                      try {
                        const res = secretsStatus?.hasPterodactylKey
                          ? await api.adminPteroPower(sig)
                          : await api.adminStopServer(targetServerProfileId, true);
                        onToast(res.ok ? 'Команда отправлена' : res.error || 'Ошибка');
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                    className="px-3 py-1 bg-red-700 hover:bg-red-600 disabled:opacity-50 font-bold text-white"
                  >
                    Подтвердить
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => setConfirmPower(null)}
                    className="mc-btn-matte px-2.5 py-1 text-zinc-300"
                  >
                    Отмена
                  </button>
                </div>
              </div>
            )}

            <div className="bg-[#091421] border border-white/[0.08] p-2.5 space-y-2">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>latest.log (последние строки)</span>
                <button
                  type="button"
                  disabled={busyAction === 'logs-tail'}
                  onClick={async () => {
                    setBusyAction('logs-tail');
                    try {
                      const res = await api.adminLogsTail(200, targetServerProfileId);
                      if (res.ok && res.lines) {
                        setLogLines(res.lines);
                        setCommandOutput([]);
                      } else if (!res.ok) {
                        onToast(res.error || 'Не удалось обновить лог');
                      }
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : String(err));
                    } finally {
                      setBusyAction(null);
                    }
                  }}
                  className="text-[#64bd86] hover:underline disabled:opacity-50"
                >
                  {busyAction === 'logs-tail' ? 'Загрузка…' : 'Обновить лог'}
                </button>
              </div>
              <pre
                ref={consolePreRef}
                className="h-56 overflow-y-auto text-[11px] font-mono text-zinc-300 whitespace-pre-wrap leading-relaxed select-text"
              >
                {[...logLines, ...commandOutput].join('\n') || 'Лог пока пуст…'}
              </pre>
              <form onSubmit={handleRunCommand} className="flex gap-2 pt-1 border-t border-white/[0.08]">
                <input
                  value={commandInput}
                  onChange={(e) => setCommandInput(e.target.value)}
                  placeholder="Введите команду Minecraft (например: list, save-all, weather clear)…"
                  className="flex-1 desk-surface border border-white/10 px-2.5 py-1.5 text-xs font-mono text-white"
                />
                <button
                  type="submit"
                  disabled={!commandInput.trim() || busyAction === 'cmd'}
                  className="mc-btn-play px-3.5 py-1.5 text-xs font-bold text-white"
                >
                  Выполнить
                </button>
              </form>
            </div>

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
