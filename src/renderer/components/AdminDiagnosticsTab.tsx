import { useAdminSearch } from './admin/AdminControls';
import { SessionTiming } from './SessionTiming';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Flame,
  Gauge,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { DiagBottleneckKind, DiagReportPayload, DiagReportSummary } from '../../shared/types';
import {
  detectBottleneck,
  detectHardwareRedFlags,
  formatBatchDiagSummaryForAi,
  formatDiagCategory,
  formatDiagReportForAi,
  formatDiagTrigger,
} from '../../shared/diag-formatter';
import { PlayerHeadAvatar } from './PlayerHeadAvatar';

interface Props {
  targetProfileId?: string;
  bridgeConnected: boolean;
  onToast: (msg: string) => void;
}

type DiagFilter = 'all' | 'low-fps' | 'crash' | 'spark';
type DiagSort = 'newest' | 'fps-asc' | 'low1-asc' | 'stutters-desc';
type DetailSubTab = 'overview' | 'ai' | 'configs' | 'logs';

function formatShortTime(ms: number): string {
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

function fpsBadgeClass(fps: number): string {
  if (fps < 0) return 'bg-zinc-800/80 text-zinc-400 border-white/10';
  if (fps < 30) return 'bg-red-950/75 text-red-200 border-red-500/45';
  if (fps < 55) return 'bg-amber-950/70 text-amber-200 border-amber-500/45';
  return 'bg-[#2f7d4e]/25 text-[#8ad7a7] border-[#64bd86]/45';
}

function bottleneckBadgeClass(kind: DiagBottleneckKind): string {
  if (kind === 'ram-swap' || kind === 'gc') {
    return 'bg-red-950/45 border-red-500/45 text-red-200';
  }
  if (kind === 'gpu' || kind === 'cpu-all-core' || kind === 'cpu-render-thread') {
    return 'bg-amber-950/45 border-amber-500/45 text-amber-200';
  }
  if (kind === 'balanced') {
    return 'bg-[#2f7d4e]/20 border-[#64bd86]/45 text-[#8ad7a7]';
  }
  return 'bg-zinc-900/60 border-white/10 text-zinc-400';
}

function loadBarFillClass(pct: number): string {
  if (pct >= 90) return 'bg-red-500';
  if (pct >= 75) return 'bg-amber-400';
  return 'bg-[#38945d]';
}

function fmtGbFromMb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return '—';
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} ГБ` : `${Math.round(mb)} МБ`;
}

export const AdminDiagnosticsTab: React.FC<Props> = ({
  targetProfileId,
  bridgeConnected,
  onToast,
}) => {
  const [reports, setReports] = useState<DiagReportSummary[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<DiagFilter>('all');
  const [sortBy, setSortBy] = useState<DiagSort>('newest');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<{
    id: string;
    summary?: DiagReportSummary;
    report: DiagReportPayload;
  } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<DetailSubTab>('overview');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const detailReqGenRef = useRef(0);
  const listReqGen = useRef(0);
  const search = useRef<HTMLInputElement>(null);
  useAdminSearch(search,()=>setQuery(''));
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const flashCopied = (key: string) => {
    setCopiedKey(key);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setCopiedKey(null);
    }, 1800);
  };

  const loadReports = useCallback(async () => {
    const gen=++listReqGen.current;
    setLoadingList(true);
    setListError(null);
    try {
      const res = await window.sredizemye.adminListDiagReports(150, targetProfileId);
      if (!mountedRef.current || gen!==listReqGen.current) return;
      if (res.ok && res.reports) {
        setReports(res.reports);
        setTotalCount(res.totalCount ?? res.reports.length);
      } else {
        setListError(res.error || 'Не удалось загрузить список БТ-отчётов');
      }
    } catch (err) {
      if (mountedRef.current && gen===listReqGen.current) {
        setListError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && gen===listReqGen.current) setLoadingList(false);
    }
  }, [targetProfileId]);

  useEffect(() => {
    detailReqGenRef.current++;
    listReqGen.current++;
    setLoadingList(false);setLoadingDetail(false);
    setReports([]);
    setTotalCount(0);
    setSelectedId(null);
    setSelectedDetail(null);
    setConfirmDeleteId(null);
    setListError(null);
    setDetailError(null);
  }, [targetProfileId,bridgeConnected]);

  useEffect(() => {
    if (bridgeConnected) {
      loadReports();
    }
  }, [bridgeConnected, loadReports]);

  const loadDetail = useCallback(
    async (id: string) => {
      const gen = ++detailReqGenRef.current;
      setSelectedId(id);
      setConfirmDeleteId(null);
      setLoadingDetail(true);
      setDetailError(null);
      try {
        const res = await window.sredizemye.adminGetDiagReport(id, targetProfileId);
        if (!mountedRef.current || gen !== detailReqGenRef.current) return;
        if (res.ok && res.report) {
          setSelectedDetail({ id, summary: res.summary, report: res.report });
        } else {
          setSelectedDetail(null);
          setDetailError(res.error || 'Не удалось загрузить содержимое отчёта');
        }
      } catch (err) {
        if (!mountedRef.current || gen !== detailReqGenRef.current) return;
        setSelectedDetail(null);
        setDetailError(err instanceof Error ? err.message : String(err));
      } finally {
        if (mountedRef.current && gen === detailReqGenRef.current) {
          setLoadingDetail(false);
        }
      }
    },
    [targetProfileId],
  );

  const filteredReports = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = reports.filter((r) => {
      if (filter === 'crash' && !r.hasCrash && r.category !== 'crash') return false;
      if (filter === 'spark' && !r.sparkUrl) return false;
      if (
        filter === 'low-fps' &&
        r.category !== 'low-fps' &&
        r.category !== 'stutters' &&
        r.category !== 'contraptions' &&
        !(r.avgFps >= 0 && r.avgFps < 45)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        r.username.toLowerCase().includes(q) ||
        r.gpuRenderer.toLowerCase().includes(q) ||
        r.physicalGpus.toLowerCase().includes(q) ||
        r.cpuModel.toLowerCase().includes(q) ||
        r.note.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q)
      );
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sortBy === 'fps-asc') {
        const av = a.avgFps >= 0 ? a.avgFps : 9999;
        const bv = b.avgFps >= 0 ? b.avgFps : 9999;
        return av - bv;
      }
      if (sortBy === 'low1-asc') {
        const av = a.onePercentLowFps >= 0 ? a.onePercentLowFps : 9999;
        const bv = b.onePercentLowFps >= 0 ? b.onePercentLowFps : 9999;
        return av - bv;
      }
      if (sortBy === 'stutters-desc') {
        return b.stutter100msCount - a.stutter100msCount;
      }
      return b.receivedAtMs - a.receivedAtMs;
    });
    return sorted;
  }, [reports, query, filter, sortBy]);

  const kpis = useMemo(() => {
    const withFps = reports.filter((r) => r.avgFps >= 0);
    const avgFps =
      withFps.length > 0
        ? Math.round((withFps.reduce((s, r) => s + r.avgFps, 0) / withFps.length) * 10) / 10
        : null;
    const withLow1 = reports.filter((r) => r.onePercentLowFps >= 0);
    const worstLow1 =
      withLow1.length > 0 ? Math.min(...withLow1.map((r) => r.onePercentLowFps)) : null;
    const crashCount = reports.filter((r) => r.hasCrash).length;
    const sparkCount = reports.filter((r) => Boolean(r.sparkUrl)).length;
    const uniqueUsers = new Set(reports.map((r) => r.username.toLowerCase())).size;
    return { avgFps, worstLow1, crashCount, sparkCount, uniqueUsers };
  }, [reports]);

  const selectedSummary = useMemo(
    () =>
      selectedDetail?.summary ??
      reports.find((r) => r.id === selectedId) ??
      null,
    [selectedDetail?.summary, reports, selectedId],
  );

  const aiMarkdown = useMemo(
    () =>
      selectedDetail ? formatDiagReportForAi(selectedDetail.report, selectedSummary) : '',
    [selectedDetail, selectedSummary],
  );

  const redFlags = useMemo(
    () => (selectedDetail ? detectHardwareRedFlags(selectedDetail.report) : []),
    [selectedDetail],
  );

  const bottleneck = useMemo(
    () => (selectedDetail ? detectBottleneck(selectedDetail.report) : null),
    [selectedDetail],
  );

  const handleCopyAiSingle = async () => {
    if (!aiMarkdown) return;
    try {
      await navigator.clipboard.writeText(aiMarkdown);
      flashCopied('single');
      onToast('Сводка для ИИ скопирована — просто вставьте в чат!');
    } catch {
      onToast('Не удалось скопировать в буфер обмена');
    }
  };

  const handleCopyAiBatch = async () => {
    if (filteredReports.length === 0) return;
    try {
      const md = formatBatchDiagSummaryForAi(filteredReports);
      await navigator.clipboard.writeText(md);
      flashCopied('batch');
      onToast(`Таблица по ${filteredReports.length} БТ-отчётам скопирована для ИИ`);
    } catch {
      onToast('Не удалось скопировать сводку');
    }
  };

  const handleSaveFile = async (format: 'md' | 'json') => {
    if (!selectedDetail) return;
    try {
      const baseName = `${selectedSummary?.username || 'tester'}-${selectedDetail.id}`;
      const content =
        format === 'md' ? aiMarkdown : JSON.stringify(selectedDetail.report, null, 2);
      const res = await window.sredizemye.adminSaveDiagFile({
        filename: `${baseName}.${format}`,
        content,
        format,
      });
      if (res.ok) {
        onToast(`Файл .${format} сохранён`);
      } else if (res.error) {
        onToast(res.error);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось сохранить файл');
    }
  };

  const handleDelete = async (id: string) => {
    if (deleting) return;
    setDeleting(true);
    try {
      const res = await window.sredizemye.adminDeleteDiagReport(id, targetProfileId);
      if (!mountedRef.current) return;
      if (res.ok) {
        if (res.reports) setReports(res.reports);
        setTotalCount(res.totalCount ?? Math.max(0, totalCount - 1));
        setConfirmDeleteId(null);
        if (selectedId === id) {
          setSelectedId(null);
          setSelectedDetail(null);
        }
        onToast(`Отчёт ${id} удалён`);
      } else {
        onToast(res.error || 'Не удалось удалить отчёт');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* KPI Header */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        <div className="desk-surface border border-white/[0.08] px-3 py-2">
          <div className="text-[10px] text-zinc-400">Отчётов / тестеров</div>
          <div className="text-sm font-bold text-white font-mono mt-0.5">
            {totalCount} <span className="text-zinc-500 text-xs">/ {kpis.uniqueUsers}</span>
          </div>
        </div>
        <div className="desk-surface border border-white/[0.08] px-3 py-2">
          <div className="text-[10px] text-zinc-400">Средний FPS</div>
          <div className="text-sm font-bold text-[#64bd86] font-mono mt-0.5">
            {kpis.avgFps !== null ? `${kpis.avgFps} FPS` : '—'}
          </div>
        </div>
        <div className="desk-surface border border-white/[0.08] px-3 py-2">
          <div className="text-[10px] text-zinc-400">Худший 1% Low</div>
          <div className="text-sm font-bold text-amber-300 font-mono mt-0.5">
            {kpis.worstLow1 !== null ? `${kpis.worstLow1} FPS` : '—'}
          </div>
        </div>
        <div className="desk-surface border border-white/[0.08] px-3 py-2">
          <div className="text-[10px] text-zinc-400">Отчётов с крашем</div>
          <div className="text-sm font-bold text-red-300 font-mono mt-0.5">{kpis.crashCount}</div>
        </div>
        <div className="desk-surface border border-white/[0.08] px-3 py-2">
          <div className="text-[10px] text-zinc-400">Со Spark Flamegraph</div>
          <div className="text-sm font-bold text-[#dfaa4c] font-mono mt-0.5">{kpis.sparkCount}</div>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 desk-surface border border-white/[0.08] p-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="search" ref={search} aria-label="Поиск в отчётах"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Ник, GPU, CPU, заметка…"
              className="bg-[#0b1726] border border-white/10 focus:border-[#64bd86] pl-8 pr-2.5 py-1 text-xs text-white w-48"
            />
          </div>
          {(
            [
              ['all', 'Все'],
              ['low-fps', 'Низкий FPS / Фризы'],
              ['crash', 'Краши'],
              ['spark', 'Spark'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`px-2.5 py-1 text-[11px] font-semibold border transition ${
                filter === id
                  ? 'bg-[#2f7d4e]/30 border-[#64bd86]/60 text-white'
                  : 'bg-white/[0.03] border-white/10 text-zinc-400 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as DiagSort)}
            className="bg-[#0b1726] border border-white/10 px-2 py-1 text-[11px] text-zinc-200"
          >
            <option value="newest">Сначала новые</option>
            <option value="fps-asc">Сначала низкий FPS</option>
            <option value="low1-asc">Сначала худший 1% Low</option>
            <option value="stutters-desc">Больше фризов &gt;100мс</option>
          </select>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={filteredReports.length === 0}
            onClick={handleCopyAiBatch}
            className="mc-btn-matte px-2.5 py-1 text-[11px] font-semibold text-[#e9c473] inline-flex items-center gap-1.5 disabled:opacity-40"
            title="Скопировать сравнительную Markdown-таблицу всех показанных отчётов"
          >
            {copiedKey === 'batch' ? (
              <Check className="w-3.5 h-3.5 text-[#64bd86]" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            {copiedKey === 'batch' ? 'Скопировано' : 'Таблица всех для ИИ'}
          </button>
          <button
            type="button"
            disabled={!bridgeConnected||loadingList}
            onClick={loadReports}
            className="mc-btn-matte px-2.5 py-1 text-[11px] font-semibold text-zinc-200 inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin' : ''}`} />
            Обновить
          </button>
        </div>
      </div>

      {listError && (
        <div className="bg-amber-950/40 border border-amber-500/40 px-3 py-2 text-xs text-amber-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{listError}</span>
        </div>
      )}

      {/* Split Master-Detail */}
      <div className="grid grid-cols-12 gap-3 min-h-[230px]">
        {/* Left: Report list */}
        <div className="col-span-5 min-w-0 desk-surface border border-white/[0.08] flex flex-col max-h-[62vh]">
          <div className="px-3 py-2 border-b border-white/[0.07] text-[11px] font-semibold text-zinc-400 flex items-center justify-between">
            <span>Отчёты игроков ({filteredReports.length})</span>
            <span className="font-mono text-[10px]">хранятся на сервере</span>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-white/[0.06]">
            {!bridgeConnected && reports.length === 0 ? (
              <div className="p-6 text-center text-xs text-zinc-400 space-y-1.5">
                <Activity className="w-6 h-6 text-zinc-600 mx-auto" />
                <div>Для получения отчётов подключитесь к серверу.</div>
              </div>
            ) : loadingList && reports.length === 0 ? (
              <div className="p-6 text-center text-xs text-zinc-400">Загрузка отчётов с сервера…</div>
            ) : filteredReports.length === 0 ? (
              <div className="p-6 text-center text-xs text-zinc-400 space-y-1.5">
                <Activity className="w-6 h-6 text-zinc-600 mx-auto" />
                <div>{reports.length?'По фильтрам ничего не найдено.':'Отчётов пока нет.'}</div>
                <div className="text-[11px] text-zinc-500">
                  {reports.length?<button type="button" className="ad-button m-auto" onClick={()=>{setFilter('all');setQuery('');}}>Сбросить фильтры</button>:'Игроки могут отправить отчёт из журнала лаунчера или после сбоя.'}
                </div>
              </div>
            ) : (
              filteredReports.map((r) => {
                const active = selectedId === r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => loadDetail(r.id)}
                    className={`w-full text-left px-3 py-2.5 transition flex items-start gap-2.5 ${
                      active
                        ? 'bg-[#2f7d4e]/20 border-l-2 border-[#64bd86]'
                        : 'hover:bg-white/[0.04] border-l-2 border-transparent'
                    }`}
                  >
                    <PlayerHeadAvatar name={r.username} size={28} />
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-xs font-bold text-white truncate">{r.username}</span>
                          {r.hasCrash && (
                            <span className="px-1.5 py-0.5 text-[10px] font-bold bg-red-950/80 border border-red-500/45 text-red-200">
                              CRASH
                            </span>
                          )}
                          {r.sparkUrl && (
                            <Flame
                              className="w-3.5 h-3.5 text-amber-400 shrink-0"
                              aria-label="Прикреплён Spark"
                            />
                          )}
                        </div>
                        <span className="text-[10px] text-zinc-500 font-mono shrink-0">
                          {formatShortTime(r.receivedAtMs)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span className={`px-1.5 py-0.5 border font-mono font-semibold ${fpsBadgeClass(r.avgFps)}`}>
                          {r.avgFps >= 0 ? `${r.avgFps} FPS` : 'нет FPS'}
                          {r.onePercentLowFps >= 0 ? ` · 1%: ${r.onePercentLowFps}` : ''}
                        </span>
                        <span className="px-1.5 py-0.5 bg-white/[0.05] text-zinc-300">
                          {formatDiagCategory(r.category)}
                        </span>
                        {r.stutter100msCount > 0 && (
                          <span className="text-amber-300 font-mono">
                            {r.stutter100msCount} фриз.
                          </span>
                        )}
                      </div>

                      <div className="text-[11px] text-zinc-400 truncate">
                        {r.gpuRenderer || r.physicalGpus || 'GPU ?'} ·{' '}
                        {Math.round(r.ramAllocatedMb / 1024)}/{Math.round(r.ramTotalMb / 1024)} ГБ
                        {r.shaderPack && r.shaderPack !== 'off' ? ` · шейдеры` : ''}
                      </div>
                      {r.note && (
                        <div className="text-[11px] text-zinc-300 truncate italic">«{r.note}»</div>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Detailed inspector */}
        <div className="col-span-7 min-w-0 desk-surface border border-white/[0.08] flex flex-col max-h-[62vh]">
          {loadingDetail ? (
            <div className="flex-1 flex items-center justify-center text-xs text-zinc-400 p-8">
              Расшифровка и распаковка отчёта…
            </div>
          ) : detailError ? (
            <div className="flex-1 flex items-center justify-center text-xs text-red-300 p-8">
              {detailError}
            </div>
          ) : !selectedDetail ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-8 space-y-2 text-zinc-400">
              <Cpu className="w-7 h-7 text-zinc-600" />
              <div className="text-xs font-semibold text-zinc-300">
                Выберите отчёт слева для подробного разбора
              </div>
              <div className="text-[11px] text-zinc-500 max-w-sm">
                Увидите точное железо, реальный OpenGL GPU, 1% low, паузы GC, конфиги Sodium/Iris и готовую Markdown-сводку, которую в 1 клик можно скинуть в чат с ИИ.
              </div>
            </div>
          ) : (
            <>
              {/* Detail action header */}
              <div className="px-3.5 py-2.5 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-2 bg-[#0f1312]">
                <div className="flex items-center gap-2 min-w-0">
                  <PlayerHeadAvatar name={selectedSummary?.username || 'Player'} size={24} />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white truncate">
                      {selectedSummary?.username || 'Тестер'}{' '}
                      <span className="text-zinc-500 font-mono font-normal text-[10px]">
                        {selectedDetail.id}
                      </span>
                    </div>
                    <div className="text-[10px] text-zinc-400">
                      {formatDiagTrigger(selectedDetail.report.trigger)} ·{' '}
                      {formatDiagCategory(selectedDetail.report.category)} · v
                      {selectedDetail.report.meta.packVersion}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleCopyAiSingle}
                    className="mc-btn-play px-2.5 py-1 text-[11px] font-bold text-white inline-flex items-center gap-1.5"
                    title="Скопировать структурированный Markdown-отчёт для отправки в чат с ИИ"
                  >
                    {copiedKey === 'single' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedKey === 'single' ? 'Скопировано!' : 'Скопировать для ИИ'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSaveFile('md')}
                    className="mc-btn-matte px-2 py-1 text-[11px] text-zinc-200 inline-flex items-center gap-1"
                    title="Сохранить сводку как .md"
                  >
                    <Download className="w-3 h-3" />
                    .md
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSaveFile('json')}
                    className="mc-btn-matte px-2 py-1 text-[11px] text-zinc-200 inline-flex items-center gap-1"
                    title="Сохранить сырой JSON-отчёт"
                  >
                    <Download className="w-3 h-3" />
                    .json
                  </button>
                  {selectedDetail.report.sparkUrl && (
                    <button
                      type="button"
                      onClick={() =>
                        window.sredizemye.openExternal(selectedDetail.report.sparkUrl).catch(() => {})
                      }
                      className="mc-btn-matte px-2 py-1 text-[11px] text-amber-300 inline-flex items-center gap-1"
                    >
                      <Flame className="w-3 h-3" />
                      Spark
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                  {confirmDeleteId === selectedDetail.id ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={() => handleDelete(selectedDetail.id)}
                        className="mc-btn-danger px-2 py-1 text-[11px] font-bold text-white"
                      >
                        Удалить?
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="mc-btn-matte px-2 py-1 text-[11px] text-zinc-300"
                      >
                        Нет
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(selectedDetail.id)}
                      aria-label="Удалить отчёт"
                      className="mc-btn-matte p-1 text-zinc-400 hover:text-red-300"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Detail sub-tabs */}
              <div className="px-3.5 pt-1.5 border-b border-white/[0.07] flex items-center gap-1 bg-[#0e1211]">
                {(
                  [
                    ['overview', 'Обзор и метрики'],
                    ['ai', 'Сводка для ИИ'],
                    ['configs', `Конфиги (${Object.keys(selectedDetail.report.configs).length})`],
                    [
                      'logs',
                      `Логи (${selectedDetail.report.logs.errorCount} err / ${selectedDetail.report.logs.warnCount} warn)`,
                    ],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSubTab(id)}
                    className={`px-2.5 py-1.5 text-[11px] font-semibold border-b-2 transition ${
                      subTab === id
                        ? 'border-[#64bd86] text-white'
                        : 'border-transparent text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Detail scrollable body */}
              <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
                {subTab === 'overview' && (
                  <>
                    {selectedDetail.report.note && (
                      <div className="bg-white/[0.03] border-l-2 border-[#dfaa4c] px-3 py-2 text-zinc-100">
                        <span className="text-[10px] uppercase tracking-wider text-[#dfaa4c] font-bold block mb-0.5">
                          Комментарий тестера
                        </span>
                        {selectedDetail.report.note}
                      </div>
                    )}

                    {bottleneck && bottleneck.kind !== 'unknown' && (
                      <div className={`border px-3 py-2 flex items-start gap-2 ${bottleneckBadgeClass(bottleneck.kind)}`}>
                        <Gauge className="w-4 h-4 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="text-[11px] font-bold">
                            Вердикт узкого места: {bottleneck.label}
                          </div>
                          <div className="text-[11px] opacity-90 mt-0.5">{bottleneck.detail}</div>
                        </div>
                      </div>
                    )}

                    {redFlags.length > 0 && (
                      <div className="bg-amber-950/35 border border-amber-500/40 p-3 space-y-1">
                        <div className="text-[11px] font-bold text-amber-300 flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Авто-диагностика ({redFlags.length})
                        </div>
                        <ul className="space-y-1 text-[11px] text-amber-100 list-disc pl-4">
                          {redFlags.map((flag, i) => (
                            <li key={i}>{flag}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      <div className="bg-[#0d1927] border border-white/[0.07] p-3 space-y-1.5">
                        <div className="text-[11px] font-bold text-[#dfaa4c]">Железо и настройки</div>
                        <div className="space-y-1 text-[11px] text-zinc-300">
                          <div>
                            <span className="text-zinc-500">ОС:</span>{' '}
                            {selectedDetail.report.hardware.platform}{' '}
                            {selectedDetail.report.hardware.release} ({selectedDetail.report.hardware.arch})
                          </div>
                          <div>
                            <span className="text-zinc-500">CPU:</span>{' '}
                            {selectedDetail.report.hardware.cpuModel} (
                            {selectedDetail.report.hardware.cpuCores} пот.)
                          </div>
                          <div>
                            <span className="text-zinc-500">GPU (ОС):</span>{' '}
                            {selectedDetail.report.hardware.physicalGpusSummary || '—'}
                          </div>
                          <div>
                            <span className="text-zinc-500">OpenGL GPU:</span>{' '}
                            <span className="text-white font-semibold">
                              {selectedDetail.report.performance?.gpuRenderer || '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-zinc-500">RAM:</span>{' '}
                            <span className="font-mono">
                              -Xmx{selectedDetail.report.hardware.ramAllocatedMb}M
                            </span>{' '}
                            / {selectedDetail.report.hardware.ramTotalMb} МБ (свободно{' '}
                            {selectedDetail.report.hardware.ramFreeMb} МБ)
                          </div>
                          <div>
                            <span className="text-zinc-500">Пресет / Шейдеры:</span>{' '}
                            {selectedDetail.report.meta.graphicsPreset} ·{' '}
                            {selectedDetail.report.performance?.shaderPack ||
                              selectedDetail.report.meta.activeShader ||
                              'off'}
                          </div>
                          {Array.isArray(selectedDetail.report.meta.graphicsDifferences) && (
                            <div className="text-amber-200">
                              От пресета отличаются {selectedDetail.report.meta.graphicsDifferences.join(', ')}.
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="bg-[#0d1927] border border-white/[0.07] p-3 space-y-1.5">
                        <div className="text-[11px] font-bold text-[#64bd86]">
                          Производительность клиента
                        </div>
                        {selectedDetail.report.performance ? (
                          <div className="space-y-1 text-[11px] text-zinc-300 font-mono">
                            <div>
                              FPS:{' '}
                              <span className="text-white font-bold">
                                {selectedDetail.report.performance.avgFps}
                              </span>{' '}
                              avg · 1% low:{' '}
                              <span className="text-amber-300 font-bold">
                                {selectedDetail.report.performance.onePercentLowFps}
                              </span>{' '}
                              · 0.1%: {selectedDetail.report.performance.zeroPointOneLowFps ?? '—'}
                            </div>
                            <div>
                              Frame ms: p50={selectedDetail.report.performance.p50FrameMs ?? '—'} ·
                              p95={selectedDetail.report.performance.p95FrameMs ?? '—'} · p99=
                              {selectedDetail.report.performance.p99FrameMs} · max=
                              {selectedDetail.report.performance.maxFrameMs ?? '—'}
                            </div>
                            <div>
                              Фризы: &gt;50мс={selectedDetail.report.performance.stutter50msCount ?? 0} ·
                              &gt;100мс={selectedDetail.report.performance.stutter100msCount} ·
                              &gt;250мс={selectedDetail.report.performance.stutter250msCount ?? 0}
                            </div>
                            <div>
                              Heap: {selectedDetail.report.performance.heapUsedMb ?? '?'}/
                              {selectedDetail.report.performance.heapMaxMb ?? '?'} МБ (пик{' '}
                              {selectedDetail.report.performance.peakHeapMb} МБ) · Direct:{' '}
                              {selectedDetail.report.performance.directBufferMb ?? '?'} МБ
                            </div>
                            <div>
                              GC: {selectedDetail.report.performance.gcPauseCount ?? 0} пауз (
                              {selectedDetail.report.performance.gcPauseMs} мс)
                            </div>
                            <div className="font-sans">
                              Сцена: RD={selectedDetail.report.performance.renderDistance} · Ent=
                              {selectedDetail.report.performance.entityCount} · Part=
                              {selectedDetail.report.performance.particleCount} ·{' '}
                              {selectedDetail.report.performance.dimension || 'menu'}
                            </div>
                          </div>
                        ) : (
                          <div className="text-[11px] text-zinc-500">
                            Телеметрия FPS отсутствует (игра не запускалась с обновлённым модом или упала на старте).
                          </div>
                        )}
                      </div>
                    </div>

                    {/* System Load Card (CPU / GPU / RAM / MC RSS / Background Apps) */}
                    {selectedDetail.report.systemLoad &&
                      selectedDetail.report.systemLoad.sampleCount > 0 && (() => {
                        const sl = selectedDetail.report.systemLoad!;
                        const mcRssPct =
                          sl.mcRssPeakMb > 0 && sl.sysRamTotalMb > 0
                            ? Math.min(100, Math.round((sl.mcRssPeakMb / sl.sysRamTotalMb) * 1000) / 10)
                            : -1;
                        const bars: Array<{ label: string; pct: number; valueText: string }> = [
                          {
                            label: 'CPU ПК',
                            pct: sl.sysCpuAvgPct,
                            valueText:
                              sl.sysCpuAvgPct >= 0
                                ? `средн. ${sl.sysCpuAvgPct}% · пик ${sl.sysCpuPeakPct}%`
                                : 'нет данных',
                          },
                          {
                            label: 'CPU Minecraft',
                            pct: sl.mcCpuAvgPct,
                            valueText:
                              sl.mcCpuAvgPct >= 0
                                ? `средн. ${sl.mcCpuAvgPct}% · пик ${sl.mcCpuPeakPct}%`
                                : 'нет данных',
                          },
                          {
                            label: 'GPU 3D',
                            pct: sl.gpuAvgPct,
                            valueText:
                              sl.gpuAvgPct >= 0
                                ? `средн. ${sl.gpuAvgPct}% · пик ${sl.gpuPeakPct}%`
                                : 'датчик недоступен',
                          },
                          {
                            label: 'ОЗУ ПК (пик)',
                            pct: sl.sysRamPeakPct,
                            valueText: `${fmtGbFromMb(sl.sysRamUsedPeakMb)} / ${fmtGbFromMb(sl.sysRamTotalMb)} (${sl.sysRamPeakPct}%) · мин. своб. ${sl.sysRamMinFreeMb} МБ`,
                          },
                          {
                            label: 'Процесс MC (RSS)',
                            pct: mcRssPct,
                            valueText:
                              sl.mcRssPeakMb > 0
                                ? `средн. ${fmtGbFromMb(sl.mcRssAvgMb)} · пик ${fmtGbFromMb(sl.mcRssPeakMb)} (при -Xmx${selectedDetail.report.hardware.ramAllocatedMb}M)`
                                : 'нет данных',
                          },
                        ];

                        return (
                          <div className="bg-[#0d1927] border border-white/[0.07] p-3 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="text-[11px] font-bold text-sky-300 flex items-center gap-1.5">
                                <Gauge className="w-3.5 h-3.5" />
                                Нагрузка ПК во время игры
                                <span className="text-[10px] font-mono font-normal text-zinc-400">
                                  ({sl.durationSec}с · {sl.sampleCount} зам.)
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                                {sl.vramPeakMb >= 0 && (
                                  <span className="px-1.5 py-0.5 bg-white/[0.05] border border-white/10 text-zinc-200">
                                    VRAM пик: {fmtGbFromMb(sl.vramPeakMb)}
                                  </span>
                                )}
                                {sl.gpuTempPeakC > 0 && (
                                  <span
                                    className={`px-1.5 py-0.5 border ${
                                      sl.gpuTempPeakC >= 88
                                        ? 'bg-red-950/60 border-red-500/45 text-red-200'
                                        : 'bg-white/[0.05] border-white/10 text-zinc-200'
                                    }`}
                                  >
                                    GPU макс.: {sl.gpuTempPeakC}°C
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="space-y-1.5">
                              {bars.map((b) => (
                                <div key={b.label} className="space-y-0.5">
                                  <div className="flex items-center justify-between gap-2 text-[11px]">
                                    <span className="text-zinc-400">{b.label}</span>
                                    <span className="font-mono text-zinc-200 truncate">{b.valueText}</span>
                                  </div>
                                  <div className="h-1.5 w-full bg-white/[0.06] overflow-hidden">
                                    {b.pct >= 0 && (
                                      <div
                                        className={`h-full transition-all ${loadBarFillClass(b.pct)}`}
                                        style={{ width: `${Math.max(2, Math.min(100, b.pct))}%` }}
                                      />
                                    )}
                                  </div>
                                </div>
                              ))}
                            </div>

                            {sl.topBackgroundApps.length > 0 && (
                              <div className="pt-1.5 border-t border-white/[0.06] space-y-1">
                                <div className="text-[10px] text-zinc-400 font-semibold">
                                  Топ фоновых программ по ОЗУ:
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {sl.topBackgroundApps.map((app, i) => (
                                    <span
                                      key={`${app.name}-${i}`}
                                      className={`px-2 py-0.5 text-[10px] font-mono border ${
                                        app.ramMb >= 1500
                                          ? 'bg-amber-950/45 border-amber-500/40 text-amber-200'
                                          : 'bg-white/[0.04] border-white/10 text-zinc-300'
                                      }`}
                                    >
                                      {app.name}: {fmtGbFromMb(app.ramMb)}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}

                            {sl.timeline.length > 1 && (
                              <div className="pt-1.5 border-t border-white/[0.06] space-y-1.5">
                                <div className="text-[10px] text-zinc-400">
                                  Таймлайн нагрузки (синий = CPU ПК, янтарь = GPU, зелёный/красный = RAM ПК)
                                </div>
                                <div className="flex items-end gap-1 h-16 pt-1">
                                  {sl.timeline.slice(-24).map((pt, i) => {
                                    const cpuH = pt.sysCpuPct >= 0 ? Math.max(4, Math.min(100, pt.sysCpuPct)) : 0;
                                    const gpuH = pt.gpuPct >= 0 ? Math.max(4, Math.min(100, pt.gpuPct)) : 0;
                                    const ramH = Math.max(4, Math.min(100, pt.sysRamPct));
                                    return (
                                      <div
                                        key={i}
                                        title={`${new Date(pt.tsMs).toLocaleTimeString('ru-RU')} · CPU ПК: ${pt.sysCpuPct >= 0 ? `${pt.sysCpuPct}%` : '—'} · MC CPU: ${pt.mcCpuPct >= 0 ? `${pt.mcCpuPct}%` : '—'} · GPU: ${pt.gpuPct >= 0 ? `${pt.gpuPct}%` : '—'} · VRAM: ${pt.vramUsedMb >= 0 ? `${pt.vramUsedMb} МБ` : '—'} · RAM ПК: ${pt.sysRamPct}% · MC RSS: ${pt.mcRssMb > 0 ? `${pt.mcRssMb} МБ` : '—'}`}
                                        className="flex-1 h-full flex items-end justify-center gap-px min-w-[6px]"
                                      >
                                        <div
                                          className="w-1/3 bg-sky-400/80"
                                          style={{ height: `${cpuH}%` }}
                                        />
                                        <div
                                          className="w-1/3 bg-amber-400/80"
                                          style={{ height: `${gpuH}%` }}
                                        />
                                        <div
                                          className={`w-1/3 ${pt.sysRamPct >= 90 ? 'bg-red-500/85' : 'bg-[#38945d]/80'}`}
                                          style={{ height: `${ramH}%` }}
                                        />
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}

                    <SessionTiming points={selectedDetail.report.performance?.timeline} />

                    {/* Visual FPS Timeline */}
                    {selectedDetail.report.performance?.timeline &&
                      selectedDetail.report.performance.timeline.length > 0 && (
                        <div className="bg-[#0d1927] border border-white/[0.07] p-3 space-y-2">
                          <div className="text-[11px] font-bold text-zinc-200">
                            Таймлайн FPS по минутам (зелёный = avg, жёлтый = 1% low)
                          </div>
                          <div className="flex items-end gap-1.5 h-24 pt-2">
                            {(() => {
                              const tl = selectedDetail.report.performance!.timeline!;
                              const scaleMax = Math.max(
                                60,
                                ...tl.map((p) => (Number.isFinite(p.avgFps) ? p.avgFps : 0)),
                              );
                              return tl.map((pt, i) => {
                                const avgH = Math.max(4, Math.min(100, (pt.avgFps / scaleMax) * 100));
                                const lowH = Math.max(
                                  3,
                                  Math.min(100, (pt.onePercentLowFps / scaleMax) * 100),
                                );
                                return (
                                  <div
                                    key={i}
                                    title={`${new Date(pt.tsMs).toLocaleTimeString('ru-RU')} · Avg: ${pt.avgFps} FPS · 1% Low: ${pt.onePercentLowFps} FPS · Фризы >100мс: ${pt.stutter100ms} · Heap: ${pt.heapUsedMb} МБ · Ent: ${pt.entityCount} · Part: ${pt.particleCount}`}
                                    className="flex-1 flex flex-col items-center justify-end h-full gap-0.5 min-w-[10px]"
                                  >
                                    <div className="w-full h-full flex items-end justify-center gap-0.5">
                                      <div
                                        className="w-1/2 bg-[#38945d]/80"
                                        style={{ height: `${avgH}%` }}
                                      />
                                      <div
                                        className="w-1/2 bg-amber-400/80"
                                        style={{ height: `${lowH}%` }}
                                      />
                                    </div>
                                    <span className="text-[9px] font-mono text-zinc-500">
                                      {Math.round(pt.avgFps)}
                                    </span>
                                  </div>
                                );
                              });
                            })()}
                          </div>
                        </div>
                      )}

                    {/* Top Repeated Log Signatures */}
                    {selectedDetail.report.logs.topSignatures.length > 0 && (
                      <div className="bg-[#0d1927] border border-white/[0.07] p-3 space-y-1.5">
                        <div className="text-[11px] font-bold text-zinc-200">
                          Топ повторяющихся ошибок / предупреждений в latest.log
                        </div>
                        <div className="space-y-1 font-mono text-[10px]">
                          {selectedDetail.report.logs.topSignatures.slice(0, 10).map((sig, i) => (
                            <div
                              key={i}
                              className={`px-2 py-1 border-l-2 break-all ${
                                sig.level === 'ERROR'
                                  ? 'bg-red-950/30 border-red-500 text-red-200'
                                  : 'bg-amber-950/25 border-amber-500 text-amber-200'
                              }`}
                            >
                              <span className="font-bold mr-1.5">
                                [{sig.level} ×{sig.count}]
                              </span>
                              {sig.sample}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}

                {subTab === 'ai' && (
                  <pre className="bg-[#090c0b] border border-white/[0.07] p-3 font-mono text-[11px] text-zinc-200 whitespace-pre-wrap break-words select-text leading-relaxed">
                    {aiMarkdown}
                  </pre>
                )}

                {subTab === 'configs' && (
                  <div className="space-y-2.5">
                    {Object.keys(selectedDetail.report.configs).length === 0 ? (
                      <div className="text-zinc-500 text-center py-6">Конфиги не найдены.</div>
                    ) : (
                      Object.entries(selectedDetail.report.configs).map(([name, body]) => (
                        <div key={name} className="bg-[#090c0b] border border-white/[0.07]">
                          <div className="px-2.5 py-1.5 border-b border-white/[0.07] text-[11px] font-mono font-bold text-[#8ad7a7]">
                            {name}
                          </div>
                          <pre className="p-2.5 font-mono text-[10px] text-zinc-300 whitespace-pre-wrap break-words select-text max-h-56 overflow-y-auto">
                            {body}
                          </pre>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {subTab === 'logs' && (
                  <div className="space-y-3">
                    {selectedDetail.report.crash.hasCrash && (
                      <div className="bg-red-950/25 border border-red-500/40 p-2.5 space-y-1.5">
                        <div className="text-[11px] font-bold text-red-300">
                          Краш-репорт: {selectedDetail.report.crash.probableCause || selectedDetail.report.crash.crashFile}
                        </div>
                        {selectedDetail.report.crash.crashReportText && (
                          <pre className="font-mono text-[10px] text-red-100 whitespace-pre-wrap break-words select-text max-h-60 overflow-y-auto bg-black/40 p-2">
                            {selectedDetail.report.crash.crashReportText}
                          </pre>
                        )}
                      </div>
                    )}

                    {selectedDetail.report.logs.startupTimings.length > 0 && (
                      <div className="bg-[#090c0b] border border-white/[0.07] p-2.5 space-y-1">
                        <div className="text-[11px] font-bold text-[#dfaa4c]">Тайминги инициализации</div>
                        <pre className="font-mono text-[10px] text-zinc-300 whitespace-pre-wrap break-words select-text">
                          {selectedDetail.report.logs.startupTimings.join('\n')}
                        </pre>
                      </div>
                    )}

                    <div className="bg-[#090c0b] border border-white/[0.07] p-2.5 space-y-1">
                      <div className="text-[11px] font-bold text-zinc-300">
                        Minecraft latest.log (хвост)
                      </div>
                      <pre className="font-mono text-[10px] text-zinc-300 whitespace-pre-wrap break-words select-text max-h-80 overflow-y-auto">
                        {selectedDetail.report.logs.mcLatestTail || '(пусто)'}
                      </pre>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
