import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Layers,
  Power,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  AlertTriangle,
} from 'lucide-react';
import type {
  ContentDownloadProgress,
  ContentKind,
  InstalledContentItem,
  InstalledContentState,
  ModrinthSearchHit,
  ModrinthSortIndex,
} from '../../shared/types';

interface Props {
  instanceId: string;
  minecraftVersion: string;
  isGameRunning: boolean;
  onBack: () => void;
  onToast: (msg: string) => void;
}

type ViewMode = 'catalog' | 'installed';

function formatDownloads(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return 'Папка';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

export const ContentBrowserPanel: React.FC<Props> = ({
  instanceId,
  minecraftVersion,
  isGameRunning,
  onBack,
  onToast,
}) => {
  const [kind, setKind] = useState<ContentKind>('shader');
  const [viewMode, setViewMode] = useState<ViewMode>('catalog');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [sortIndex, setSortIndex] = useState<ModrinthSortIndex>('downloads');

  const [hits, setHits] = useState<ModrinthSearchHit[]>([]);
  const [totalHits, setTotalHits] = useState(0);
  const [loadedSearchKey, setLoadedSearchKey] = useState('');
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [installed, setInstalled] = useState<InstalledContentState | null>(null);
  const [installedError, setInstalledError] = useState<string | null>(null);
  const [progressMap, setProgressMap] = useState<Record<string, ContentDownloadProgress>>({});
  const [busyItems, setBusyItems] = useState<Record<string, boolean>>({});
  const [failedIcons, setFailedIcons] = useState<Record<string, boolean>>({});

  const searchSeqRef = useRef(0);
  const inFlightInstallsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const currentSearchKey = `${instanceId}:${minecraftVersion}:${kind}:${debouncedQuery}:${sortIndex}`;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 350);
    return () => clearTimeout(timer);
  }, [query]);

  const refreshInstalled = useCallback(async () => {
    try {
      setInstalledError(null);
      const st = await window.sredizemye.contentListInstalled();
      setInstalled(st);
      const activeSet = new Set<string>();
      setProgressMap((prev) => {
        const next: Record<string, ContentDownloadProgress> = {};
        for (const active of st.activeInstalls ?? []) {
          const pk = `${active.kind}:${active.projectId}`;
          next[pk] = active;
          activeSet.add(`install:${pk}`);
        }
        return Object.keys(next).length > 0 || Object.keys(prev).length > 0 ? next : prev;
      });
      setBusyItems((prev) => {
        const next: Record<string, boolean> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (!v) continue;
          if (!k.startsWith('install:') || activeSet.has(k) || inFlightInstallsRef.current.has(k)) {
            next[k] = true;
          }
        }
        for (const key of activeSet) {
          next[key] = true;
        }
        return next;
      });
    } catch (err) {
      setInstalledError(err instanceof Error ? err.message : 'Не удалось прочитать установленные файлы');
    }
  }, []);

  useEffect(() => {
    refreshInstalled();
  }, [refreshInstalled, isGameRunning, instanceId]);

  // Subscribe to content download progress & reconcile when background installs complete
  useEffect(() => {
    const off = window.sredizemye.onContentProgress((p) => {
      if (p.instanceId !== instanceId) return;
      const progKey = `${p.kind}:${p.projectId}`;
      const busyKey = `install:${p.kind}:${p.projectId}`;
      if (p.status === 'done' || p.status === 'error') {
        setProgressMap((prev) => {
          if (!(progKey in prev)) return prev;
          const next = { ...prev };
          delete next[progKey];
          return next;
        });
        setBusyItems((prev) => {
          if (!(busyKey in prev)) return prev;
          const next = { ...prev };
          delete next[busyKey];
          return next;
        });
        if (p.status === 'done') {
          refreshInstalled();
        }
        return;
      }
      setProgressMap((prev) => ({ ...prev, [progKey]: p }));
      setBusyItems((prev) => (prev[busyKey] ? prev : { ...prev, [busyKey]: true }));
    });
    return off;
  }, [instanceId, refreshInstalled]);

  const runSearch = useCallback(
    async (offset = 0, append = false) => {
      const targetKey = `${instanceId}:${minecraftVersion}:${kind}:${debouncedQuery}:${sortIndex}`;
      const seq = ++searchSeqRef.current;
      if (append) {
        setLoadingMore(true);
      } else {
        setSearching(true);
        setSearchError(null);
      }

      try {
        const res = await window.sredizemye.contentSearch({
          kind,
          query: debouncedQuery || undefined,
          index: sortIndex,
          offset,
          limit: 20,
        });

        if (!mountedRef.current || seq !== searchSeqRef.current) return;

        if (!res.ok) {
          setSearchError(res.error || 'Не удалось загрузить каталог Modrinth');
          if (!append) {
            setHits([]);
            setTotalHits(0);
            setLoadedSearchKey(targetKey);
          }
          return;
        }

        setTotalHits(res.totalHits);
        setLoadedSearchKey(targetKey);
        setHits((prev) => (append ? [...prev, ...res.hits] : res.hits));
      } catch (err) {
        if (!mountedRef.current || seq !== searchSeqRef.current) return;
        setSearchError(err instanceof Error ? err.message : 'Не удалось загрузить каталог Modrinth');
        if (!append) {
          setHits([]);
          setTotalHits(0);
          setLoadedSearchKey(targetKey);
        }
      } finally {
        if (mountedRef.current && seq === searchSeqRef.current) {
          setSearching(false);
          setLoadingMore(false);
        }
      }
    },
    [instanceId, minecraftVersion, kind, debouncedQuery, sortIndex],
  );

  useEffect(() => {
    if (viewMode === 'catalog' && loadedSearchKey !== currentSearchKey) {
      runSearch(0, false);
    }
  }, [viewMode, loadedSearchKey, currentSearchKey, runSearch]);

  const handleKindSwitch = (nextKind: ContentKind) => {
    if (nextKind === kind) return;
    setKind(nextKind);
    setHits([]);
    setTotalHits(0);
    setSearchError(null);
  };

  const setItemBusy = (key: string, val: boolean) => {
    setBusyItems((prev) => {
      if (val) return { ...prev, [key]: true };
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const clearProgress = (k: ContentKind, projectId: string) => {
    const key = `${k}:${projectId}`;
    setProgressMap((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleInstall = async (hit: ModrinthSearchHit) => {
    if (isGameRunning) {
      onToast('Закройте Minecraft перед установкой');
      return;
    }
    const busyKey = `install:${kind}:${hit.projectId}`;
    if (inFlightInstallsRef.current.has(busyKey)) return;
    inFlightInstallsRef.current.add(busyKey);
    setItemBusy(busyKey, true);
    try {
      const res = await window.sredizemye.contentInstall({
        kind,
        projectId: hit.projectId,
        expectedInstanceId: instanceId,
      });
      if (!mountedRef.current) return;
      if (res.installed) setInstalled(res.installed);
      if (res.ok) {
        onToast(
          res.warning ??
            (kind === 'shader'
              ? `Шейдер «${hit.title}» установлен`
              : `Текстур-пак «${hit.title}» установлен и включён`),
        );
      } else {
        onToast(res.error || 'Ошибка установки');
      }
    } catch (err) {
      if (mountedRef.current) {
        onToast(err instanceof Error ? err.message : 'Ошибка установки');
      }
    } finally {
      inFlightInstallsRef.current.delete(busyKey);
      if (mountedRef.current) {
        clearProgress(kind, hit.projectId);
        setItemBusy(busyKey, false);
      }
    }
  };

  const handleRemove = async (itemKind: ContentKind, filename: string, title: string) => {
    if (isGameRunning) {
      onToast('Закройте Minecraft перед удалением');
      return;
    }
    const busyKey = `file:${itemKind}:${filename}`;
    setItemBusy(busyKey, true);
    try {
      const res = await window.sredizemye.contentRemove({
        kind: itemKind,
        filename,
        expectedInstanceId: instanceId,
      });
      if (!mountedRef.current) return;
      if (res.installed) setInstalled(res.installed);
      if (res.ok) {
        onToast(`Удалено: ${title}`);
      } else {
        onToast(res.error || 'Не удалось удалить файл');
      }
    } catch (err) {
      if (mountedRef.current) {
        onToast(err instanceof Error ? err.message : 'Не удалось удалить файл');
      }
    } finally {
      if (mountedRef.current) setItemBusy(busyKey, false);
    }
  };

  const handleSelectShader = async (filename: string | null) => {
    if (isGameRunning) {
      onToast('Закройте Minecraft перед сменой шейдера');
      return;
    }
    const busyKey = `file:shader:${filename ?? '__none__'}`;
    setItemBusy(busyKey, true);
    try {
      const res = await window.sredizemye.contentSetShader(filename, instanceId);
      if (!mountedRef.current) return;
      if (res.installed) setInstalled(res.installed);
      if (res.ok) {
        onToast(filename ? 'Шейдер выбран в настройках Iris' : 'Шейдеры отключены');
      } else {
        onToast(res.error || 'Не удалось применить шейдер');
      }
    } catch (err) {
      if (mountedRef.current) {
        onToast(err instanceof Error ? err.message : 'Не удалось применить шейдер');
      }
    } finally {
      if (mountedRef.current) setItemBusy(busyKey, false);
    }
  };

  const handleToggleResourcePack = async (filename: string, enabled: boolean) => {
    if (isGameRunning) {
      onToast('Закройте Minecraft перед изменением текстур-паков');
      return;
    }
    const busyKey = `file:resourcepack:${filename}`;
    setItemBusy(busyKey, true);
    try {
      const res = await window.sredizemye.contentToggleResourcePack({
        filename,
        enabled,
        expectedInstanceId: instanceId,
      });
      if (!mountedRef.current) return;
      if (res.installed) setInstalled(res.installed);
      if (!res.ok) {
        onToast(res.error || 'Не удалось обновить список текстур-паков');
      }
    } catch (err) {
      if (mountedRef.current) {
        onToast(err instanceof Error ? err.message : 'Не удалось обновить список текстур-паков');
      }
    } finally {
      if (mountedRef.current) setItemBusy(busyKey, false);
    }
  };

  const currentInstalledList: InstalledContentItem[] =
    kind === 'shader' ? installed?.shaders ?? [] : installed?.resourcepacks ?? [];

  const installedByProjectId = new Map<string, InstalledContentItem>();
  for (const item of currentInstalledList) {
    if (item.projectId) {
      installedByProjectId.set(item.projectId, item);
    }
  }

  const activeShaderItem =
    kind === 'shader' ? currentInstalledList.find((x) => x.active) ?? null : null;

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#0d1110]">
      {/* Top Toolbar */}
      <div className="h-11 px-4 bg-[#111514] border-b border-white/[0.08] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="mc-btn-matte px-2.5 py-1 text-xs font-semibold text-zinc-200 hover:text-white flex items-center gap-1.5 shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Назад
          </button>
          <Layers className="w-4 h-4 text-[#64bd86] shrink-0" />
          <span className="text-xs font-bold text-white truncate">Шейдеры и текстуры</span>
          <span className="text-[11px] px-2 py-0.5 border text-[#64bd86] bg-[#2f7d4e]/20 border-[#64bd86]/35 shrink-0">
            MC {installed?.minecraftVersion ?? minecraftVersion} · Modrinth
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => handleKindSwitch('shader')}
            className={`px-2.5 py-1 text-xs font-semibold border transition ${
              kind === 'shader'
                ? 'bg-[#2f7d4e]/25 border-[#64bd86]/70 text-white'
                : 'bg-white/[0.03] border-white/[0.08] text-zinc-300 hover:text-white'
            }`}
          >
            Шейдеры
          </button>
          <button
            type="button"
            onClick={() => handleKindSwitch('resourcepack')}
            className={`px-2.5 py-1 text-xs font-semibold border transition ${
              kind === 'resourcepack'
                ? 'bg-[#2f7d4e]/25 border-[#64bd86]/70 text-white'
                : 'bg-white/[0.03] border-white/[0.08] text-zinc-300 hover:text-white'
            }`}
          >
            Текстур-паки
          </button>
        </div>
      </div>

      {/* Subbar: Catalog vs Installed + Search Controls */}
      <div className="px-5 py-3 bg-[#0f1412] border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setViewMode('catalog')}
            className={`px-3 py-1.5 text-xs font-semibold border transition ${
              viewMode === 'catalog'
                ? 'bg-white/[0.08] border-[#dfaa4c]/60 text-white'
                : 'bg-transparent border-white/[0.08] text-zinc-300 hover:text-white'
            }`}
          >
            Каталог Modrinth
          </button>
          <button
            type="button"
            onClick={() => {
              setViewMode('installed');
              refreshInstalled();
            }}
            className={`px-3 py-1.5 text-xs font-semibold border transition ${
              viewMode === 'installed'
                ? 'bg-white/[0.08] border-[#dfaa4c]/60 text-white'
                : 'bg-transparent border-white/[0.08] text-zinc-300 hover:text-white'
            }`}
          >
            Установленные ({currentInstalledList.length})
          </button>
        </div>

        {viewMode === 'catalog' ? (
          <div className="flex items-center gap-2 flex-1 max-w-md justify-end">
            <div className="relative flex-1 min-w-[160px]">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={kind === 'shader' ? 'Поиск шейдеров…' : 'Поиск текстур-паков…'}
                className="w-full bg-[#0b0e0d] border border-white/[0.12] focus:border-[#64bd86] pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-zinc-500 outline-none"
              />
            </div>
            <select
              aria-label="Сортировка"
              value={sortIndex}
              onChange={(e) => setSortIndex(e.target.value as ModrinthSortIndex)}
              className="bg-[#0b0e0d] border border-white/[0.12] px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
            >
              <option value="downloads">Популярные</option>
              <option value="relevance">По релевантности</option>
              <option value="updated">Обновлённые</option>
            </select>
            <button
              type="button"
              onClick={() => runSearch(0, false)}
              disabled={searching}
              title="Обновить каталог"
              className="mc-btn-matte p-1.5 text-zinc-300 hover:text-white"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${searching ? 'animate-spin' : ''}`} />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            {kind === 'shader' && activeShaderItem && (
              <button
                type="button"
                disabled={isGameRunning || Boolean(busyItems['file:shader:__none__'])}
                onClick={() => handleSelectShader(null)}
                className="mc-btn-matte px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:text-white flex items-center gap-1.5 disabled:opacity-50"
              >
                <Power className="w-3.5 h-3.5 text-amber-300" />
                Выключить шейдеры
              </button>
            )}
            <button
              type="button"
              onClick={refreshInstalled}
              title="Обновить список"
              className="mc-btn-matte p-1.5 text-zinc-300 hover:text-white"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Main Scroll Area */}
      <div className="flex-1 overflow-y-auto p-5">
        <div className="max-w-3xl mx-auto space-y-3">
          {isGameRunning && (
            <div className="bg-[#1d1510] border-l-2 border-amber-400 px-4 py-2.5 text-xs text-amber-100 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                Закройте Minecraft, чтобы устанавливать, удалять или переключать шейдеры и текстур-паки.
              </span>
            </div>
          )}

          {installedError && (
            <div className="bg-[#1d1510] border-l-2 border-red-400 px-4 py-2.5 text-xs text-red-100 flex items-center justify-between gap-3">
              <span>{installedError}</span>
              <button
                type="button"
                onClick={refreshInstalled}
                className="text-xs font-semibold text-[#64bd86] underline shrink-0"
              >
                Повторить
              </button>
            </div>
          )}

          {kind === 'shader' && installed && !installed.hasIrisMod && (
            <div className="bg-[#121915] border-l-2 border-[#64bd86]/70 px-4 py-2.5 text-xs text-zinc-200 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#64bd86] shrink-0" />
              <span>
                Шейдеры уже можно скачивать и выбирать заранее — они заработают в игре, как только администратор добавит Iris в сборку.
              </span>
            </div>
          )}

          {viewMode === 'catalog' ? (
            <>
              {searchError && (
                <div className="bg-[#1d1510] border-l-2 border-red-400 px-4 py-3 text-xs text-red-100 flex items-center justify-between gap-3">
                  <span>{searchError}</span>
                  <button
                    type="button"
                    onClick={() => runSearch(0, false)}
                    className="text-xs font-semibold text-[#64bd86] underline shrink-0"
                  >
                    Повторить
                  </button>
                </div>
              )}

              {searching && hits.length === 0 ? (
                <div className="bg-[#111514] border border-white/[0.07] p-8 text-center text-xs text-zinc-400">
                  Загрузка каталога Modrinth…
                </div>
              ) : hits.length === 0 && !searchError ? (
                <div className="bg-[#111514] border border-white/[0.07] p-8 text-center text-xs text-zinc-400">
                  По вашему запросу ничего не найдено для Minecraft {installed?.minecraftVersion ?? minecraftVersion}.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {hits.map((hit) => {
                    const installedItem = installedByProjectId.get(hit.projectId);
                    const prog = progressMap[`${kind}:${hit.projectId}`];
                    const installing = Boolean(busyItems[`install:${kind}:${hit.projectId}`]);
                    const mutatingFile = installedItem
                      ? Boolean(busyItems[`file:${kind}:${installedItem.filename}`])
                      : false;

                    return (
                      <div
                        key={hit.projectId}
                        className={`bg-[#111514] border p-3.5 flex items-start gap-3.5 transition ${
                          installedItem?.active
                            ? 'border-[#64bd86]/60 bg-[#131b17]'
                            : 'border-white/[0.08]'
                        }`}
                      >
                        <div className="w-12 h-12 bg-black/40 border border-white/[0.08] flex items-center justify-center shrink-0 overflow-hidden">
                          {hit.iconUrl && !failedIcons[hit.iconUrl] ? (
                            <img
                              src={hit.iconUrl}
                              alt=""
                              onError={() =>
                                setFailedIcons((prev) => ({ ...prev, [hit.iconUrl!]: true }))
                              }
                              className="w-12 h-12 object-cover"
                              loading="lazy"
                            />
                          ) : kind === 'shader' ? (
                            <Sparkles className="w-5 h-5 text-[#64bd86]" />
                          ) : (
                            <ImageIcon className="w-5 h-5 text-[#dfaa4c]" />
                          )}
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-bold text-white truncate">{hit.title}</span>
                            {hit.author && (
                              <span className="text-[11px] text-zinc-400">от {hit.author}</span>
                            )}
                            <span className="text-[11px] text-zinc-400 flex items-center gap-1">
                              <Download className="w-3 h-3" />
                              {formatDownloads(hit.downloads)}
                            </span>
                            <button
                              type="button"
                              onClick={() => window.sredizemye.openExternal(hit.projectUrl)}
                              title="Открыть страницу на Modrinth"
                              className="text-zinc-400 hover:text-white transition"
                            >
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          </div>

                          <p className="text-xs text-zinc-300 mt-1 line-clamp-2 leading-relaxed">
                            {hit.description || 'Без описания'}
                          </p>

                          {installing && prog && (
                            <div className="mt-2 space-y-1">
                              <div className="h-1.5 bg-black/50 overflow-hidden">
                                <div
                                  className="h-full bg-[#38945d] transition-all"
                                  style={{ width: `${prog.percent}%` }}
                                />
                              </div>
                              <div className="text-[11px] text-[#64bd86] font-mono">
                                Загрузка {prog.percent}%
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0 self-center">
                          {installing ? (
                            <span className="px-3 py-1.5 text-xs font-semibold text-[#64bd86] bg-[#2f7d4e]/20 border border-[#64bd86]/35">
                              Скачивание…
                            </span>
                          ) : installedItem ? (
                            <>
                              {kind === 'shader' ? (
                                installedItem.active ? (
                                  <button
                                    type="button"
                                    disabled={isGameRunning || mutatingFile}
                                    onClick={() => handleSelectShader(null)}
                                    className="px-3 py-1.5 text-xs font-semibold text-[#64bd86] bg-[#2f7d4e]/25 border border-[#64bd86]/60 hover:bg-[#2f7d4e]/40 flex items-center gap-1.5 disabled:opacity-50"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    Активен
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isGameRunning || mutatingFile}
                                    onClick={() => handleSelectShader(installedItem.filename)}
                                    className="mc-btn-matte px-3 py-1.5 text-xs font-semibold text-zinc-100 hover:text-white disabled:opacity-50"
                                  >
                                    Выбрать
                                  </button>
                                )
                              ) : (
                                <button
                                  type="button"
                                  disabled={isGameRunning || mutatingFile}
                                  onClick={() =>
                                    handleToggleResourcePack(
                                      installedItem.filename,
                                      !installedItem.active,
                                    )
                                  }
                                  className={`px-3 py-1.5 text-xs font-semibold flex items-center gap-1.5 border disabled:opacity-50 ${
                                    installedItem.active
                                      ? 'text-[#64bd86] bg-[#2f7d4e]/25 border-[#64bd86]/60 hover:bg-[#2f7d4e]/40'
                                      : 'mc-btn-matte text-zinc-100 border-white/[0.1]'
                                  }`}
                                >
                                  {installedItem.active && <Check className="w-3.5 h-3.5" />}
                                  {installedItem.active ? 'Включён' : 'Включить'}
                                </button>
                              )}
                              {installedItem.managed ? (
                                <button
                                  type="button"
                                  disabled={isGameRunning || mutatingFile}
                                  onClick={() =>
                                    handleRemove(kind, installedItem.filename, hit.title)
                                  }
                                  title="Удалить"
                                  aria-label={`Удалить ${hit.title}`}
                                  className="mc-btn-matte p-1.5 text-zinc-400 hover:text-red-300 disabled:opacity-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <span className="text-[11px] text-zinc-400 px-1.5">Вручную</span>
                              )}
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={isGameRunning}
                              onClick={() => handleInstall(hit)}
                              className="mc-btn-play px-3.5 py-1.5 text-xs font-bold text-white flex items-center gap-1.5 disabled:opacity-50"
                            >
                              <Download className="w-3.5 h-3.5" />
                              Установить
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {hits.length < totalHits && loadedSearchKey === currentSearchKey && (
                    <div className="pt-2 text-center">
                      <button
                        type="button"
                        disabled={searching || loadingMore}
                        onClick={() => runSearch(hits.length, true)}
                        className="mc-btn-matte px-4 py-2 text-xs font-semibold text-zinc-200 hover:text-white disabled:opacity-50"
                      >
                        {loadingMore ? 'Загрузка…' : `Загрузить ещё (${hits.length} из ${totalHits})`}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : installedError ? (
            <div className="bg-[#111514] border border-white/[0.07] p-8 text-center text-xs text-zinc-400">
              Не удалось прочитать список установленных файлов.
            </div>
          ) : currentInstalledList.length === 0 ? (
            <div className="bg-[#111514] border border-white/[0.07] p-8 text-center space-y-3">
              <div className="text-sm font-semibold text-zinc-200">
                {kind === 'shader'
                  ? 'Шейдеры пока не установлены'
                  : 'Текстур-паки пока не установлены'}
              </div>
              <div className="text-xs text-zinc-400">
                Откройте каталог Modrinth, чтобы выбрать и установить всё в один клик.
              </div>
              <button
                type="button"
                onClick={() => setViewMode('catalog')}
                className="mc-btn-play px-4 py-1.5 text-xs font-bold text-white"
              >
                Открыть каталог Modrinth
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {currentInstalledList.map((item) => {
                const mutatingFile = Boolean(busyItems[`file:${kind}:${item.filename}`]);
                return (
                  <div
                    key={item.filename}
                    className={`bg-[#111514] border p-3.5 flex items-center gap-3.5 transition ${
                      item.active ? 'border-[#64bd86]/60 bg-[#131b17]' : 'border-white/[0.08]'
                    }`}
                  >
                    <div className="w-10 h-10 bg-black/40 border border-white/[0.08] flex items-center justify-center shrink-0 overflow-hidden">
                      {item.iconUrl && !failedIcons[item.iconUrl] ? (
                        <img
                          src={item.iconUrl}
                          alt=""
                          onError={() =>
                            setFailedIcons((prev) => ({ ...prev, [item.iconUrl!]: true }))
                          }
                          className="w-10 h-10 object-cover"
                        />
                      ) : kind === 'shader' ? (
                        <Sparkles className="w-4 h-4 text-[#64bd86]" />
                      ) : (
                        <ImageIcon className="w-4 h-4 text-[#dfaa4c]" />
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-white truncate">{item.title}</span>
                        {item.active && (
                          <span className="text-[11px] font-semibold text-[#64bd86] bg-[#2f7d4e]/25 px-2 py-0.5">
                            {kind === 'shader' ? 'Активен' : 'Включён'}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-zinc-400 font-mono truncate mt-0.5">
                        {item.filename} · {formatFileSize(item.size)}
                        {item.versionNumber ? ` · v${item.versionNumber}` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {kind === 'shader' ? (
                        <button
                          type="button"
                          disabled={isGameRunning || mutatingFile}
                          onClick={() => handleSelectShader(item.active ? null : item.filename)}
                          className={`px-3 py-1.5 text-xs font-semibold border disabled:opacity-50 ${
                            item.active
                              ? 'text-zinc-200 bg-white/[0.05] border-white/[0.12] hover:text-white'
                              : 'mc-btn-play text-white border-transparent'
                          }`}
                        >
                          {item.active ? 'Выключить' : 'Выбрать'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isGameRunning || mutatingFile}
                          onClick={() => handleToggleResourcePack(item.filename, !item.active)}
                          className={`px-3 py-1.5 text-xs font-semibold border disabled:opacity-50 ${
                            item.active
                              ? 'text-zinc-200 bg-white/[0.05] border-white/[0.12] hover:text-white'
                              : 'mc-btn-play text-white border-transparent'
                          }`}
                        >
                          {item.active ? 'Выключить' : 'Включить'}
                        </button>
                      )}
                      {item.managed ? (
                        <button
                          type="button"
                          disabled={isGameRunning || mutatingFile}
                          onClick={() => handleRemove(kind, item.filename, item.title)}
                          title="Удалить"
                          aria-label={`Удалить ${item.title}`}
                          className="mc-btn-matte p-1.5 text-zinc-400 hover:text-red-300 disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <span className="text-[11px] text-zinc-400 px-2">Вручную</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
