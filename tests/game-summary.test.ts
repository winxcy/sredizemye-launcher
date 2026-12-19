import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { summarizeGame } from '../src/main/diag/game-summary';
import { SessionReview } from '../src/renderer/components/SessionReview';
import type { DiagPerformanceSnapshot } from '../src/shared/types';

const snapshot = {
  sessionStartedAtMs: 1000,
  capturedAtMs: 3000000,
  sessionAvgFps: 88.7,
  firstWorldJoinMs: 15000,
  timeline: Array.from({ length: 25 }, (_, i) => ({
    tsMs: 20000 + i * 60000,
    avgFps: 90 - i,
    onePercentLowFps: 45,
    pingMs: 105,
    serverSamples: 8,
    serverTps: 20,
    serverMspt: 26,
    dimension: 'private-location',
    partial: i === 24,
  })),
} as DiagPerformanceSnapshot;

describe('Local end-of-game summary', () => {
  it('does not confuse a previous run, menu or future snapshot with a played session', () => {
    expect(summarizeGame(snapshot, 1001)).toBeUndefined();
    expect(summarizeGame(snapshot, 999, 2000000)).toBeUndefined();
    expect(summarizeGame({ ...snapshot, firstWorldJoinMs: -1 }, 999)).toBeUndefined();
    expect(summarizeGame({ ...snapshot, timeline: [] }, 999)).toBeUndefined();
    expect(summarizeGame(null, 999)).toBeUndefined();
  });
  it('sends only the displayed metrics, in time order, up to the last 20 minutes', () => {
    const report = summarizeGame(snapshot, 999)!;
    expect(report.minutes).toHaveLength(20);
    expect(report.minutes.at(-1)).toEqual({
      at: 1460000,
      fps: 66,
      low: 45,
      ping: 105,
      tps: 20,
      mspt: 26,
      partial: true,
    });
    expect(JSON.stringify(report)).not.toContain('private-location');
  });
  it('does not use invalid values or infer server lag without samples', () => {
    const one = snapshot.timeline![0];
    const report = summarizeGame(
      {
        ...snapshot,
        timeline: [
          { ...one, avgFps: NaN },
          { ...one, tsMs: 1000 },
          { ...one, tsMs: 3000001 },
          { ...one, pingMs: -1, onePercentLowFps: Infinity, serverSamples: 0, serverTps: 0 },
          one,
        ],
      },
      999,
    )!;
    expect(report.minutes).toHaveLength(1);
    expect(report.minutes[0]).toMatchObject({
      low: undefined,
      ping: undefined,
      tps: undefined,
      mspt: undefined,
    });
    const html = renderToStaticMarkup(
      createElement(SessionReview, { summary: report, onGraphics: () => {}, onClose: () => {} }),
    );
    expect(html).toContain('—');
    expect(html).not.toMatch(/Сервер не успевал|NaN|Infinity/);
  });
});
