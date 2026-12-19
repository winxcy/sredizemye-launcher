import { useEffect, useState } from 'react';
import type { AdminServerMetrics, AdminServerSnapshot } from '../../../shared/types';

type Sample = { at: string; metrics: AdminServerMetrics };
export function useMetricHistory(snapshot: AdminServerSnapshot | null) {
  const [history, setHistory] = useState<Sample[]>([]);
  useEffect(() => {
    if (!snapshot) {
      setHistory([]);
      return;
    }
    setHistory((rows) => {
      const last = rows.at(-1);
      if (last?.at === snapshot.capturedAt) return rows;
      const next = { at: snapshot.capturedAt, metrics: snapshot.metrics };
      if (
        last &&
        (last.metrics.uptimeSeconds > snapshot.metrics.uptimeSeconds ||
          Date.parse(next.at) - Date.parse(last.at) > 120000)
      )
        return [next];
      return [...rows.slice(-59), next];
    });
  }, [snapshot]);
  return history;
}

export type Metric = 'tps' | 'mspt' | 'ramUsedMb' | 'onlineCount';
const labels: Record<Metric, string> = {
  tps: 'TPS',
  mspt: 'Время тика',
  ramUsedMb: 'Память',
  onlineCount: 'Онлайн',
};
const format = (n: number, key: Metric) =>
  key === 'onlineCount'
    ? String(n)
    : key === 'ramUsedMb'
      ? (n / 1024).toFixed(1).replace('.', ',') + ' ГБ'
      : n.toFixed(1).replace('.', ',') + (key === 'mspt' ? ' мс' : ' TPS');
const stamp = (s: string) => new Date(s).toLocaleTimeString('ru-RU');
const limit = (m: AdminServerMetrics, key: Metric) =>
  key === 'mspt' ? 50 : key === 'tps' ? 20 : key === 'ramUsedMb' ? m.ramMaxMb : m.maxPlayers;
export function MetricHistory({
  rows,
  metric,
  select,
}: {
  rows: Sample[];
  metric: Metric;
  select: (m: Metric) => void;
}) {
  const [position, setPosition] = useState<string>();
  const current = rows.find((p) => p.at === position) ?? rows.at(-1);
  if (!current) return null;
  const max = Math.max(1, limit(current.metrics, metric), ...rows.map((p) => p.metrics[metric]));
  return (
    <section className="ad-history">
      <div className="ad-controls">
        <h3>Замеры за сеанс</h3>
        <div className="ad-chips" role="group" aria-label="График состояния сервера">
          {(Object.keys(labels) as Metric[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={metric === key}
              onClick={() => {
                setPosition(undefined);
                select(key);
              }}
            >
              {labels[key]}
            </button>
          ))}
        </div>
        <div className="ad-reading">
          <span>{stamp(current.at)}</span>
          <b>{format(current.metrics[metric], metric)}</b>
        </div>
      </div>
      {rows.length < 2 ? (
        <p>Следующий замер появится через 20 секунд в активном окне.</p>
      ) : (
        <div
          className="ad-bars"
          onMouseLeave={() => setPosition(undefined)}
          onBlur={() => setPosition(undefined)}
        >
          {rows.map(({ at, metrics }, i) => {
            const n = metrics[metric];
            const warn =
              metric === 'tps'
                ? n < 18
                : metric === 'ramUsedMb'
                  ? n >= metrics.ramMaxMb * 0.9
                  : n >= limit(metrics, metric);
            return (
              <button
                type="button"
                key={at}
                title={stamp(at) + ' · ' + format(n, metric)}
                tabIndex={current.at === at ? 0 : -1}
                aria-label={stamp(at) + ' · ' + format(n, metric)}
                data-alert={warn}
                data-current={at === current.at}
                onMouseEnter={() => setPosition(at)}
                onFocus={() => setPosition(at)}
                onClick={() => setPosition(at)}
                onKeyDown={(e) => {
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
                  e.preventDefault();
                  const next =
                    e.key === 'Home'
                      ? 0
                      : e.key === 'End'
                        ? rows.length - 1
                        : i + (e.key === 'ArrowRight' ? 1 : -1);
                  e.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
                }}
              >
                <span style={{ height: Math.max(2, (n / max) * 100) + '%' }} />
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
