import { limitedByFps } from './graphics';
import type {
  DiagBottleneckKind,
  DiagPerformanceSnapshot,
  DiagReportPayload,
  DiagReportSummary,
} from './types';

function evaluateGcPressure(perf: DiagPerformanceSnapshot): {
  isSevere: boolean;
  gcTimePct: number | null;
  avgPauseMs: number | null;
} {
  const durationSec =
    perf.sessionDurationSec && perf.sessionDurationSec > 0 ? perf.sessionDurationSec : 0;
  const pauseCount = perf.gcPauseCount && perf.gcPauseCount > 0 ? perf.gcPauseCount : 0;
  const gcTimePct = durationSec > 0 ? (perf.gcPauseMs / (durationSec * 1000)) * 100 : null;
  const avgPauseMs = pauseCount > 0 ? perf.gcPauseMs / pauseCount : null;

  if (durationSec >= 120) {
    // Normalize by session duration so multi-hour healthy sessions (e.g. 0.3% GC time, 12ms avg pause)
    // are not falsely flagged as GC bottlenecks.
    const highShare = gcTimePct !== null && gcTimePct >= 2.0 && perf.gcPauseMs >= 2000;
    const heavyPauses =
      avgPauseMs !== null && avgPauseMs >= 50 && pauseCount >= 10 && perf.gcPauseMs >= 1500;
    return { isSevere: highShare || heavyPauses, gcTimePct, avgPauseMs };
  }

  // Short session (<2 min) or legacy snapshot without duration
  const isSevere =
    perf.gcPauseMs >= 1500 &&
    (avgPauseMs === null || avgPauseMs >= 25 || (gcTimePct !== null && gcTimePct >= 2.0));
  return { isSevere, gcTimePct, avgPauseMs };
}

function evaluateStutterPressure(perf: DiagPerformanceSnapshot): {
  isSevere: boolean;
  perMinute: number | null;
  framePct: number | null;
} {
  const durationSec =
    perf.sessionDurationSec && perf.sessionDurationSec > 0 ? perf.sessionDurationSec : 0;
  const totalFrames = perf.totalFrames && perf.totalFrames > 0 ? perf.totalFrames : 0;
  const perMinute = durationSec >= 30 ? (perf.stutter100msCount / durationSec) * 60 : null;
  const framePct = totalFrames >= 100 ? (perf.stutter100msCount / totalFrames) * 100 : null;

  if (durationSec >= 120) {
    // Long session: flag only when stutters actually disrupt gameplay (>=3/min or >=0.25% frames)
    const highRate = perMinute !== null && perMinute >= 3.0 && perf.stutter100msCount >= 10;
    const highFrameShare = framePct !== null && framePct >= 0.25 && perf.stutter100msCount >= 10;
    return { isSevere: highRate || highFrameShare, perMinute, framePct };
  }

  return {
    isSevere: perf.stutter100msCount >= 10,
    perMinute,
    framePct,
  };
}

export interface DiagBottleneckVerdict {
  kind: DiagBottleneckKind;
  label: string;
  detail: string;
}

const CATEGORY_LABELS: Record<string, string> = {
  'low-fps': 'Низкий FPS',
  stutters: 'Фризы / статтеры',
  crash: 'Вылет / краш',
  'slow-load': 'Долгая загрузка',
  contraptions: 'Лаги у кораблей / Create',
  other: 'Общая диагностика',
};

const TRIGGER_LABELS: Record<string, string> = {
  manual: 'Ручная отправка',
  crash: 'После краша',
  'auto-session': 'Автоотправка после сессии',
};

export function formatDiagCategory(category?: string): string {
  return CATEGORY_LABELS[category || 'other'] ?? category ?? 'Другое';
}

export function formatDiagTrigger(trigger?: string): string {
  return TRIGGER_LABELS[trigger || 'manual'] ?? trigger ?? 'Ручная';
}

export function detectBottleneck(report: DiagReportPayload): DiagBottleneckVerdict {
  const load = report.systemLoad && report.systemLoad.sampleCount > 0 ? report.systemLoad : null;
  const perf = report.performance ?? null;

  if (
    load &&
    (load.sysRamPeakPct >= 92 ||
      (load.sysRamTotalMb > 0 && load.sysRamMinFreeMb > 0 && load.sysRamMinFreeMb < 750))
  ) {
    const mcPart = load.mcRssPeakMb > 0 ? `, процесс MC ${load.mcRssPeakMb} МБ` : '';
    return {
      kind: 'ram-swap',
      label: 'Упор в RAM / свопинг ОС',
      detail: `Пиковая загрузка ОЗУ ПК ${load.sysRamPeakPct}% (мин. свободно ${load.sysRamMinFreeMb} МБ${mcPart})`,
    };
  }

  const gcEval = perf ? evaluateGcPressure(perf) : null;
  const stutterEval = perf ? evaluateStutterPressure(perf) : null;
  const durationSec =
    perf?.sessionDurationSec && perf.sessionDurationSec > 0 ? perf.sessionDurationSec : 0;

  if (
    perf &&
    (gcEval?.isSevere ||
      (perf.peakHeapMb > 0 &&
        perf.heapMaxMb &&
        perf.peakHeapMb >= perf.heapMaxMb * 0.92 &&
        (stutterEval?.isSevere ||
          (durationSec < 120 && (perf.stutter100msCount >= 5 || perf.gcPauseMs >= 700)))))
  ) {
    const sharePart =
      gcEval?.gcTimePct !== null && gcEval?.gcTimePct !== undefined
        ? `, ${gcEval.gcTimePct.toFixed(1)}% сессии`
        : '';
    return {
      kind: 'gc',
      label: 'Упор в JVM Heap / паузы GC',
      detail: `GC-паузы ${perf.gcPauseMs} мс (${perf.gcPauseCount ?? 0} шт.${sharePart}), пик Heap ${perf.peakHeapMb}/${perf.heapMaxMb ?? '?'} МБ`,
    };
  }

  if (perf && (perf.totalFrames === 0 || !(perf.avgFps > 0))) {
    return { kind: 'unknown', label: 'Недостаточно игровых кадров', detail: 'Нужен замер в игровом мире.' };
  }
  const recent = Array.isArray(perf?.timeline) ? perf.timeline.slice(-3) : [];
  const server = recent.find(p => p && ((p.serverMspt ?? 0) > 50 || (p.serverTps ?? 20) < 18));
  if (server) {
    return { kind: 'unknown', label: 'Задержки на сервере',
      detail: 'Проверьте серверные тики за тот же период. TPS ' + (server.serverTps ?? '—') + ', MSPT ' + (server.serverMspt ?? '—') };
  }
  const network = recent.find(p => p && (p.pingMs ?? 0) >= 250);
  if (network) {
    return { kind: 'unknown', label: 'Высокий пинг', detail: 'Задержка до сервера ' + network.pingMs + ' мс.' };
  }
  if (perf && limitedByFps(perf, report.hardware?.displayRefreshHz)) {
    return { kind: 'balanced', label: 'Достигнут лимит FPS',
      detail: 'Средняя частота ' + perf.avgFps + ' FPS близка к ограничению кадров или VSync.' };
  }

  if (
    load &&
    (load.gpuAvgPct >= 88 ||
      (load.gpuPeakPct >= 95 && (!perf || (perf.avgFps > 0 && perf.avgFps < 55))))
  ) {
    const extras = [
      load.vramPeakMb > 0 ? `VRAM пик ${load.vramPeakMb} МБ` : '',
      load.gpuTempPeakC > 0 ? `${load.gpuTempPeakC}°C` : '',
    ]
      .filter(Boolean)
      .join(', ');
    return {
      kind: 'gpu',
      label: 'Упор в видеокарту (GPU)',
      detail: `GPU в среднем ${load.gpuAvgPct}% (пик ${load.gpuPeakPct}%${extras ? `, ${extras}` : ''})`,
    };
  }

  if (
    load &&
    load.sysCpuAvgPct >= 85 &&
    (load.gpuAvgPct < 0 || load.gpuAvgPct < 78)
  ) {
    const mcPart = load.mcCpuAvgPct >= 0 ? `, Minecraft ${load.mcCpuAvgPct}%` : '';
    return {
      kind: 'cpu-all-core',
      label: 'Упор в процессор (все ядра CPU)',
      detail: `CPU ПК в среднем ${load.sysCpuAvgPct}% (пик ${load.sysCpuPeakPct}%${mcPart})`,
    };
  }

  if (
    perf &&
    perf.avgFps > 0 &&
    perf.avgFps < 50 &&
    load &&
    load.gpuAvgPct >= 0 &&
    load.gpuAvgPct < 65 &&
    load.sysCpuAvgPct >= 0 &&
    load.sysCpuAvgPct < 80
  ) {
    return {
      kind: 'cpu-render-thread',
      label: 'Возможна перегрузка потока рендеринга',
      detail: `FPS ${perf.avgFps} avg (${perf.onePercentLowFps} 1% low), но GPU загружена лишь на ${load.gpuAvgPct}% и CPU на ${load.sysCpuAvgPct}% — проверьте нагрузку по потокам в Spark`,
    };
  }

  if (load || (perf && perf.avgFps >= 0)) {
    const parts: string[] = [];
    if (perf && perf.avgFps >= 0) parts.push(`FPS ${perf.avgFps}`);
    if (load && load.sysCpuAvgPct >= 0) parts.push(`CPU ${load.sysCpuAvgPct}%`);
    if (load && load.gpuAvgPct >= 0) parts.push(`GPU ${load.gpuAvgPct}%`);
    if (load && load.sysRamPeakPct > 0) parts.push(`RAM пик ${load.sysRamPeakPct}%`);
    return {
      kind: 'balanced',
      label: 'Сбалансированная нагрузка',
      detail: parts.length > 0 ? parts.join(' · ') : 'Явных аппаратных перегрузок не зафиксировано',
    };
  }

  return {
    kind: 'unknown',
    label: 'Недостаточно данных',
    detail: 'Нет замеров нагрузки ПК и клиентской телеметрии FPS.',
  };
}

export function detectHardwareRedFlags(
  report: DiagReportPayload,
): string[] {
  const flags: string[] = [];
  const perf = report.performance;
  const hw = report.hardware ?? {
    platform: '?',
    release: '',
    arch: '?',
    cpuModel: '',
    cpuCores: 0,
    cpuSpeedMhz: 0,
    ramTotalMb: 0,
    ramFreeMb: 0,
    ramAllocatedMb: 0,
    gpus: [],
    primaryGpu: '',
    physicalGpusSummary: '',
  };
  const renderer = (perf?.gpuRenderer || '').toLowerCase();
  const physicalGpus = (Array.isArray(hw.gpus) ? hw.gpus : []).map((g) => (g?.name || '').toLowerCase());

  const hasDiscrete = physicalGpus.some((g) => /nvidia|geforce|rtx|gtx|radeon rx|arc(?:\(tm\)|™)? [ab]\d/i.test(g));
  const runningOnIntegrated =
    Boolean(renderer) &&
    /intel.*(uhd|hd graphics|iris xe|iris plus)|microsoft basic|llvmpipe|amd radeon\(tm\) graphics/i.test(renderer);
  if (hasDiscrete && runningOnIntegrated) {
    flags.push(
      `КРИТИЧНО: Игра запущена на встроенной графике (${perf?.gpuRenderer}), хотя в системе есть дискретная GPU (${hw.physicalGpusSummary})!`,
    );
  }

  if (perf?.shadersEnabled && perf.avgFps > 0 && perf.avgFps < 45 && !limitedByFps(perf, hw.displayRefreshHz)) {
    flags.push(
      `Включены шейдеры Iris (${perf.shaderPack}) при низком FPS (${perf.avgFps} avg / ${perf.onePercentLowFps} 1% low).`,
    );
  }

  const isTightRamHost = hw.ramTotalMb > 0 && hw.ramTotalMb <= 9500;
  const minExpectedRamMb = hw.ramTotalMb > 0 && hw.ramTotalMb < 6000 ? 2048 : isTightRamHost || report.meta?.graphicsPreset === 'economy' ? 2560 : 4096;
  if (hw.ramAllocatedMb > 8192) {
    flags.push(
      `Выделено слишком много RAM (${hw.ramAllocatedMb} МБ) — возможно увеличение пауз GC.`,
    );
  } else if (isTightRamHost && hw.ramAllocatedMb >= 4096) {
    flags.push(
      `Выделено слишком много RAM (${hw.ramAllocatedMb} МБ) для ПК с ≤8 ГБ ОЗУ — высокий риск свопинга Windows; рекомендуется 3072 МБ.`,
    );
  } else if (hw.ramAllocatedMb > 0 && hw.ramAllocatedMb < minExpectedRamMb) {
    flags.push(
      `Выделено мало RAM (${hw.ramAllocatedMb} МБ) для сборки Create: Aeronautics — риск GC-фризов и OOM.`,
    );
  }

  const load = report.systemLoad && report.systemLoad.sampleCount > 0 ? report.systemLoad : null;
  const bottleneck = detectBottleneck(report);

  if (
    load &&
    (load.sysRamPeakPct >= 90 ||
      (load.sysRamTotalMb > 0 && load.sysRamMinFreeMb > 0 && load.sysRamMinFreeMb < 900))
  ) {
    flags.push(
      `Высокое давление на ОЗУ ПК во время игры: пик ${load.sysRamPeakPct}% (${load.sysRamUsedPeakMb}/${load.sysRamTotalMb} МБ, мин. свободно ${load.sysRamMinFreeMb} МБ) — высокий риск свопинга и фризов.`,
    );
  } else if (hw.ramTotalMb > 0 && hw.ramFreeMb > 0 && hw.ramFreeMb < 1200) {
    flags.push(
      `Мало свободной системной RAM на момент отчёта (${hw.ramFreeMb} МБ свободно из ${hw.ramTotalMb} МБ) — возможен свопинг ОС.`,
    );
  }

  if (load && load.mcRssPeakMb > 0 && hw.ramAllocatedMb > 0 && load.mcRssPeakMb - hw.ramAllocatedMb >= 2000) {
    flags.push(
      `Процесс Minecraft реально занял ${load.mcRssPeakMb} МБ ОЗУ при выделенных -Xmx${hw.ramAllocatedMb}M (+${load.mcRssPeakMb - hw.ramAllocatedMb} МБ вне Heap: OpenGL/нативы/Direct Buffers).`,
    );
  }

  if (load && load.gpuTempPeakC >= 88) {
    flags.push(
      `Перегрев видеокарты во время игры: пик ${load.gpuTempPeakC}°C — возможен троттлинг частот.`,
    );
  }

  const heaviestBg = load?.topBackgroundApps?.[0];
  if (load && heaviestBg && heaviestBg.ramMb >= 1500 && load.sysRamPeakPct >= 75) {
    flags.push(
      `Тяжёлое фоновое приложение во время игры: ${heaviestBg.name} (${heaviestBg.ramMb} МБ ОЗУ).`,
    );
  }

  if (
    bottleneck.kind === 'gpu' ||
    bottleneck.kind === 'cpu-all-core' ||
    bottleneck.kind === 'cpu-render-thread'
  ) {
    flags.push(`Узкое место: ${bottleneck.label} — ${bottleneck.detail}.`);
  }

  if (perf && perf.peakHeapMb > 0 && perf.heapMaxMb && perf.peakHeapMb >= perf.heapMaxMb * 0.92) {
    flags.push(
      `Heap-память под потолком: пик ${perf.peakHeapMb} МБ из ${perf.heapMaxMb} МБ (${Math.round((perf.peakHeapMb / perf.heapMaxMb) * 100)}%).`,
    );
  }

  const gcEval = perf ? evaluateGcPressure(perf) : null;
  if (perf && gcEval?.isSevere) {
    const extras = [
      gcEval.gcTimePct !== null ? `${gcEval.gcTimePct.toFixed(1)}% сессии` : '',
      `${perf.gcPauseCount ?? 0} пауз`,
      gcEval.avgPauseMs !== null ? `ср. ${Math.round(gcEval.avgPauseMs)} мс` : '',
      perf.gcNames || 'GC',
    ]
      .filter(Boolean)
      .join(', ');
    flags.push(`Высокое суммарное время пауз GC за сессию: ${perf.gcPauseMs} мс (${extras}).`);
  }

  const stutterEval = perf ? evaluateStutterPressure(perf) : null;
  if (perf && stutterEval?.isSevere) {
    const ratePart =
      stutterEval.perMinute !== null ? `${stutterEval.perMinute.toFixed(1)}/мин, ` : '';
    flags.push(
      `Частые жёсткие статтеры: ${perf.stutter100msCount} кадров >100мс (${ratePart}из них ${perf.stutter250msCount ?? 0} >250мс, макс. кадр ${perf.maxFrameMs ?? '?'} мс).`,
    );
  }

  if (perf && perf.particleCount >= 500) {
    flags.push(
      `Высокое количество активных частиц (${perf.particleCount}) — проверить ParticleRain / погоду / фермы Create.`,
    );
  }

  if (perf && perf.renderDistance >= 14 && perf.avgFps > 0 && perf.avgFps < 45 && !limitedByFps(perf, hw.displayRefreshHz)) {
    flags.push(
      `Высокая дальность прорисовки (${perf.renderDistance} чанков) при низком FPS (${perf.avgFps}).`,
    );
  }

  const topSpam = (report.logs?.topSignatures ?? []).find((s) => s.count >= 25);
  if (topSpam) {
    flags.push(
      `Сильный спам в логах (${topSpam.count}x ${topSpam.level}): ${topSpam.sample.slice(0, 120)}`,
    );
  }

  if (report.crash?.hasCrash) {
    flags.push(
      `Зафиксирован краш: ${report.crash.probableCause || report.crash.title || `код ${report.crash.exitCode}`}`,
    );
  }

  return flags;
}

function fmtNum(val: number | undefined | null, suffix = ''): string {
  if (val === undefined || val === null || !Number.isFinite(val) || val < 0) return '—';
  return `${val}${suffix}`;
}

export function formatDiagReportForAi(
  report: DiagReportPayload,
  summary?: DiagReportSummary | null,
): string {
  const lines: string[] = [];
  const who = summary?.username || 'tester';
  const id = summary?.id ? ` (${summary.id})` : '';
  const created = summary?.receivedAtMs
    ? new Date(summary.receivedAtMs).toISOString()
    : report.createdAt;

  lines.push(`# БТ-отчёт производительности СРЕДИЗЕМЬЕ — ${who}${id}`);
  lines.push('');
  lines.push(`- **Дата (UTC):** ${created}`);
  lines.push(`- **Триггер:** ${formatDiagTrigger(report.trigger)} · **Категория:** ${formatDiagCategory(report.category)}`);
  if (report.note.trim()) {
    lines.push(`- **Комментарий тестера:** ${report.note.trim()}`);
  }
  lines.push(
    `- **Сборка:** ${report.meta.profileId} v${report.meta.packVersion} (MC ${report.meta.minecraft} · ${report.meta.loader}) · **Лаунчер:** v${report.meta.appVersion}`,
  );
  if (report.sparkUrl) {
    lines.push(`- **Spark Flamegraph:** ${report.sparkUrl}`);
  }

  const flags = detectHardwareRedFlags(report);
  if (flags.length > 0) {
    lines.push('');
    lines.push('## Авто-диагностика (главные подозрения)');
    for (const f of flags) {
      lines.push(`- ⚠️ ${f}`);
    }
  }

  const hw = report.hardware;
  const perf = report.performance;
  lines.push('');
  lines.push('## Железо и окружение');
  lines.push(`- **ОС:** ${hw.platform} ${hw.release} (${hw.arch})`);
  lines.push(`- **CPU:** ${hw.cpuModel || perf?.cpuInfo || 'неизвестно'} (${hw.cpuCores} потоков${hw.cpuSpeedMhz ? `, ${hw.cpuSpeedMhz} MHz` : ''})`);
  lines.push(`- **Физические GPU (ОС):** ${hw.physicalGpusSummary || 'не определены'}`);
  if (hw.gpus.length > 0) {
    for (const g of hw.gpus) {
      const extras = [g.vramMb ? `${g.vramMb} МБ VRAM` : '', g.driverVersion ? `драйвер ${g.driverVersion}` : '']
        .filter(Boolean)
        .join(', ');
      lines.push(`  - ${g.name}${extras ? ` (${extras})` : ''}`);
    }
  }
  if (perf?.gpuRenderer) {
    lines.push(
      `- **Реальный OpenGL GPU (Minecraft):** ${perf.gpuRenderer}${perf.gpuVendor ? ` · ${perf.gpuVendor}` : ''}${perf.openGlVersion ? ` · OpenGL ${perf.openGlVersion}` : ''}`,
    );
  }
  if (hw.displayRefreshHz && hw.displayRefreshHz > 0) {
    lines.push(`- **Монитор (частота обновления):** ${hw.displayRefreshHz} Гц`);
  }
  lines.push(
    `- **RAM:** всего ${hw.ramTotalMb} МБ · свободно ${hw.ramFreeMb} МБ · выделено игре \`-Xmx${hw.ramAllocatedMb}M\``,
  );
  lines.push(
    `- **Пресет лаунчера:** \`${report.meta.graphicsPreset || 'custom'}\` · **Шейдеры:** \`${perf?.shaderPack || report.meta.activeShader || 'off'}\``,
  );
  if (Array.isArray(report.meta.graphicsDifferences) && report.meta.graphicsDifferences.length) {
    lines.push(`- **Свои настройки.** От пресета отличаются ${report.meta.graphicsDifferences.join(', ')}.`);
  }
  if (report.meta.customJvmArgs) {
    lines.push(`- **Доп. аргументы JVM:** \`${report.meta.customJvmArgs}\``);
  }
  if (perf?.javaVersion || perf?.gcNames) {
    lines.push(
      `- **Java / GC / Моды:** Java ${perf.javaVersion || '?'} · GC: ${perf.gcNames || '?'} · Загружено модов: ${perf.loadedModCount ?? '?'} (Spark: ${perf.sparkLoaded ? 'да' : 'нет'})`,
    );
  }

  const load = report.systemLoad && report.systemLoad.sampleCount > 0 ? report.systemLoad : null;
  const bottleneck = detectBottleneck(report);
  lines.push('');
  lines.push('## Нагрузка на ПК во время игры (System Load)');
  lines.push(`- **Вердикт узкого места:** **${bottleneck.label}** — ${bottleneck.detail}`);
  if (!load) {
    lines.push('_Замеры нагрузки ПК отсутствуют (сессия короче 4 сек или отчёт из более старой версии лаунчера)._');
  } else {
    lines.push(`- **Окно замера:** ${load.durationSec} сек (${load.sampleCount} точек)`);
    lines.push(
      `- **CPU ПК:** средн. **${fmtNum(load.sysCpuAvgPct, '%')}** · пик **${fmtNum(load.sysCpuPeakPct, '%')}** · **Процесс Minecraft:** средн. ${fmtNum(load.mcCpuAvgPct, '%')} · пик ${fmtNum(load.mcCpuPeakPct, '%')}`,
    );
    const gpuExtras = [
      load.vramPeakMb >= 0 ? `пик VRAM ${load.vramPeakMb} МБ` : '',
      load.gpuTempPeakC > 0 ? `макс. темп. ${load.gpuTempPeakC}°C` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    lines.push(
      `- **GPU 3D:** средн. **${fmtNum(load.gpuAvgPct, '%')}** · пик **${fmtNum(load.gpuPeakPct, '%')}**${gpuExtras ? ` · ${gpuExtras}` : ''}`,
    );
    lines.push(
      `- **ОЗУ ПК во время игры:** средн. ${load.sysRamUsedAvgMb} / ${load.sysRamTotalMb} МБ · пик **${load.sysRamUsedPeakMb} МБ (${load.sysRamPeakPct}%)** · мин. свободно **${load.sysRamMinFreeMb} МБ**`,
    );
    lines.push(
      `- **Реальная память процесса Minecraft (RSS/WorkingSet):** средн. ${fmtNum(load.mcRssAvgMb, ' МБ')} · пик **${fmtNum(load.mcRssPeakMb, ' МБ')}** (при \`-Xmx${hw.ramAllocatedMb}M\`)`,
    );
    if (load.topBackgroundApps.length > 0) {
      lines.push(
        `- **Топ фоновых программ по ОЗУ:** ${load.topBackgroundApps.map((a) => `${a.name} (${a.ramMb} МБ)`).join(', ')}`,
      );
    }
    if (load.timeline.length > 0) {
      lines.push('');
      lines.push('### Таймлайн нагрузки ПК (последние точки)');
      lines.push('| Время | CPU ПК | CPU MC | GPU 3D | VRAM МБ | RAM ПК | MC RSS |');
      lines.push('|---|---:|---:|---:|---:|---:|---:|');
      const tailPoints = load.timeline.slice(-20);
      for (const pt of tailPoints) {
        const t = new Date(pt.tsMs).toISOString().slice(11, 19);
        lines.push(
          `| ${t} | ${fmtNum(pt.sysCpuPct, '%')} | ${fmtNum(pt.mcCpuPct, '%')} | ${fmtNum(pt.gpuPct, '%')} | ${fmtNum(pt.vramUsedMb)} | ${pt.sysRamPct}% | ${fmtNum(pt.mcRssMb, ' МБ')} |`,
        );
      }
    }
  }

  lines.push('');
  lines.push('## Метрики производительности (из клиента)');
  if (!perf) {
    lines.push('_Файл клиентской телеметрии (`sredizemye-perf-telemetry.json`) отсутствует — возможно, игра ещё не запускалась с обновлённым модом или упала на старте._');
  } else {
    lines.push(
      `- **FPS:** средн. **${fmtNum(perf.avgFps)}** (сессия: ${fmtNum(perf.sessionAvgFps)}) · **1% low: ${fmtNum(perf.onePercentLowFps)}** · **0.1% low: ${fmtNum(perf.zeroPointOneLowFps)}**`,
    );
    lines.push(
      `- **Frame time (мс):** p50=${fmtNum(perf.p50FrameMs)} · p95=${fmtNum(perf.p95FrameMs)} · p99=${fmtNum(perf.p99FrameMs)} · p99.9=${fmtNum(perf.p999FrameMs)} · max=${fmtNum(perf.maxFrameMs)}`,
    );
    lines.push(
      `- **Статтеры за сессию (${perf.sessionDurationSec ?? 0}с, ${perf.totalFrames ?? 0} кадров):** >50мс: ${perf.stutter50msCount ?? 0} · >100мс: ${perf.stutter100msCount} · >250мс: ${perf.stutter250msCount ?? 0}`,
    );
    lines.push(
      `- **Память JVM & GC:** Heap ${perf.heapUsedMb ?? '?'} / ${perf.heapMaxMb ?? '?'} МБ (пик: ${perf.peakHeapMb} МБ) · Non-Heap: ${perf.nonHeapUsedMb ?? '?'} МБ · Direct Buffers: ${perf.directBufferMb ?? '?'} МБ · GC пауз: ${perf.gcPauseCount ?? 0} (${perf.gcPauseMs} мс)`,
    );
    lines.push(
      `- **Экран и графика:** ${perf.windowWidth ?? '?'}x${perf.windowHeight ?? '?'} (fullscreen=${Boolean(perf.fullscreen)}, vsync=${Boolean(perf.vsync)}, maxFps=${perf.maxFpsLimit ?? '?'}) · RenderDist=${perf.renderDistance}, SimDist=${perf.simulationDistance ?? '?'}, EntityDist=${perf.entityDistanceScaling ?? '?'}%, Graphics=${perf.graphicsMode || '?'}, Particles=${perf.particlesSetting || '?'}, Clouds=${perf.cloudStatus || '?'}, Mipmap=${perf.mipmapLevels ?? '?'}`,
    );
    lines.push(
      `- **Сцена:** inWorld=${Boolean(perf.inWorld)} · ${perf.dimension || 'menu'}${perf.biome ? ` (${perf.biome})` : ''} · chunk (${perf.chunkX ?? 0}, ${perf.chunkZ ?? 0}) y=${perf.playerY ?? 0} · Entities=${perf.entityCount} · Particles=${perf.particleCount} · RenderedSections=${perf.renderedSections ?? '?'} · Ping=${perf.serverPingMs ?? '?'}ms`,
    );
    if (perf.firstWorldJoinMs && perf.firstWorldJoinMs > 0) {
      lines.push(`- **Время до входа в мир:** ${(perf.firstWorldJoinMs / 1000).toFixed(1)} сек`);
    }

    if (perf.timeline && perf.timeline.length > 0) {
      lines.push('');
      lines.push('### Игра и сервер по минутам');
      lines.push('Время окончания интервала в UTC. Звёздочкой отмечен текущий интервал. Прочерк означает отсутствие замера.');
      if (!perf.timeline.some(pt => Number.isFinite(pt.serverTps))) lines.push('Данные тиков сервера недоступны.');
      lines.push('');
      lines.push('| Время | Avg FPS | 1% Low | Фризы >100мс | Heap МБ | GC мс | Пинг мс | TPS | MSPT | Замеры сервера | Entities | Particles | Измерение |');
      lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|');
      for (const pt of perf.timeline) {
        const t = new Date(pt.tsMs).toISOString().slice(11, 19);
        lines.push(
          `| ${t}${pt.partial ? '*' : ''} | ${pt.avgFps} | ${pt.onePercentLowFps} | ${pt.stutter100ms} | ${pt.heapUsedMb} | ${fmtNum(pt.gcPauseMs)} | ${fmtNum(pt.pingMs)} | ${fmtNum(pt.serverTps)} | ${fmtNum(pt.serverMspt)} | ${fmtNum(pt.serverSamples)} | ${pt.entityCount} | ${pt.particleCount} | ${pt.dimension || 'menu'} |`,
        );
      }
    }
  }

  const configKeys = Object.keys(report.configs ?? {});
  if (configKeys.length > 0) {
    lines.push('');
    lines.push('## Ключевые конфиги графики и модов');
    for (const key of configKeys) {
      const body = String(report.configs[key] ?? '').trim();
      if (!body) continue;
      lines.push(`### ${key}`);
      lines.push('```');
      lines.push(body.slice(0, 3500));
      lines.push('```');
    }
  }

  if (report.crash.hasCrash) {
    lines.push('');
    lines.push('## Краш-отчёт');
    lines.push(`- **Причина:** ${report.crash.probableCause || report.crash.title || 'Неизвестно'}`);
    if (report.crash.exitCode !== undefined) lines.push(`- **Код выхода:** ${report.crash.exitCode}`);
    if (report.crash.crashFile) lines.push(`- **Файл:** ${report.crash.crashFile}`);
    if (report.crash.crashReportText) {
      lines.push('```');
      lines.push(report.crash.crashReportText.slice(0, 6000));
      lines.push('```');
    }
    if (report.crash.hsErrText) {
      lines.push('### JVM Native Crash (hs_err_pid)');
      lines.push('```');
      lines.push(report.crash.hsErrText.slice(0, 3000));
      lines.push('```');
    }
  }

  lines.push('');
  lines.push(`## Логи (ERROR: ${report.logs.errorCount}, WARN: ${report.logs.warnCount})`);
  if (report.logs.startupTimings.length > 0) {
    lines.push('### Тайминги запуска');
    lines.push('```');
    lines.push(report.logs.startupTimings.slice(0, 25).join('\n'));
    lines.push('```');
  }
  if (report.logs.topSignatures.length > 0) {
    lines.push('### Топ повторяющихся ошибок и предупреждений');
    for (const sig of report.logs.topSignatures.slice(0, 15)) {
      lines.push(`- **[${sig.level} ×${sig.count}]** \`${sig.sample}\``);
    }
  }
  if (report.logs.mcLatestTail.trim()) {
    lines.push('### Хвост minecraft latest.log');
    lines.push('```');
    lines.push(report.logs.mcLatestTail.slice(-10000));
    lines.push('```');
  }

  return lines.join('\n');
}

export function formatBatchDiagSummaryForAi(reports: DiagReportSummary[]): string {
  const lines: string[] = [];
  lines.push(`# Сводка БТ-тестирования производительности СРЕДИЗЕМЬЕ (${reports.length} отчётов)`);
  lines.push('');
  lines.push(
    '| Игрок | Дата (UTC) | Категория | GPU | CPU | RAM (выд/всего) | Пресет / Шейдер | Avg FPS | 1% Low | Фризы >100мс | GC мс | Пик Heap | Ошибок | Spark | Комментарий |',
  );
  lines.push('|---|---|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---|---|');
  for (const r of reports) {
    const dt = r.receivedAtMs ? new Date(r.receivedAtMs).toISOString().slice(5, 16).replace('T', ' ') : '—';
    const gpu = (r.gpuRenderer || r.physicalGpus || '—').replace(/\|/g, '/').slice(0, 40);
    const cpu = (r.cpuModel || '—').replace(/\|/g, '/').slice(0, 30);
    const ram = `${Math.round(r.ramAllocatedMb / 1024)}/${Math.round(r.ramTotalMb / 1024)} ГБ`;
    const presetShader = `${r.graphicsPreset || '?'}/${r.shaderPack && r.shaderPack !== 'off' ? r.shaderPack : 'off'}`;
    const note = (r.hasCrash ? `[CRASH: ${r.crashCause}] ` : '') + (r.note || '');
    lines.push(
      `| ${r.username} | ${dt} | ${formatDiagCategory(r.category)} | ${gpu} | ${cpu} | ${ram} | ${presetShader.replace(/\|/g, '/')} | ${fmtNum(r.avgFps)} | ${fmtNum(r.onePercentLowFps)} | ${r.stutter100msCount} | ${r.gcPauseMs} | ${r.peakHeapMb} МБ | ${r.errorCount} | ${r.sparkUrl || '—'} | ${note.replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 80)} |`,
    );
  }
  return lines.join('\n');
}
