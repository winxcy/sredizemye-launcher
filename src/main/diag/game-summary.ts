import type { DiagPerformanceSnapshot, GameSummary, SessionMinute } from '../../shared/types';

function metric(value: unknown, max: number) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max
    ? value
    : undefined;
}

// TAB rewrites its local snapshot every 15 seconds. A short launch can leave the
// previous JVM's file behind. Only send numeric display data for the current JVM.
export function summarizeGame(
  perf: DiagPerformanceSnapshot | null,
  launched: number,
  now = Date.now(),
): GameSummary | undefined {
  if (!perf || launched <= 0) return;
  const { sessionStartedAtMs: start, capturedAtMs: end, firstWorldJoinMs: join } = perf;
  const avgFps = metric(perf.sessionAvgFps, 1000);
  if (
    !start ||
    !end ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < launched ||
    end < start ||
    end > now ||
    !avgFps ||
    !Array.isArray(perf.timeline) ||
    typeof join !== 'number' ||
    !Number.isSafeInteger(join) ||
    join < 0 ||
    start + join > end
  )
    return;
  const minutes: SessionMinute[] = [];
  for (const point of perf.timeline.slice(-20)) {
    if (
      !point ||
      !Number.isSafeInteger(point.tsMs) ||
      point.tsMs < start + join ||
      point.tsMs > end ||
      point.tsMs <= (minutes.at(-1)?.at ?? 0)
    )
      continue;
    const fps = metric(point.avgFps, 1000);
    if (!fps) continue;
    const sampled = (metric(point.serverSamples, 100000) ?? 0) > 0;
    minutes.push({
      at: point.tsMs,
      fps,
      partial: point.partial === true,
      low: metric(point.onePercentLowFps, 1000),
      ping: metric(point.pingMs, 60000),
      mspt: sampled ? metric(point.serverMspt, 60000) : undefined,
      tps: sampled ? metric(point.serverTps, 10000) : undefined,
    });
  }
  return minutes.length ? { avgFps, minutes } : undefined;
}
