import type { ServerPingResult } from '../../shared/types';

const thresholds = [Infinity, 250, 150, 80];

export function ServerLatency({ ping, className = '' }: {
  ping: ServerPingResult | null; className?: string;
}) {
  if (!ping?.online) return null;
  const ms = ping.latencyMs;
  const measured = ms !== undefined && Number.isFinite(ms) && ms >= 0;
  const value = measured ? (ms < 1 ? '<1' : ms) : '—';
  return (
    <span className={`ping ${className}`.trim()}
      data-quality={!measured ? 'unknown' : ms > 250 ? 'poor' : ms > 150 ? 'fair' : 'good'}
      title={measured ? 'Пинг до игрового сервера' : 'Сервер онлайн, но измерить пинг не удалось'}>
      <svg width="14" height="13" viewBox="0 0 14 13" fill="currentColor" aria-hidden="true">
        {thresholds.map((limit, index) => (
          <rect key={limit} width="2.5" height={3 * (index + 1)} x={index * 3.8} y={9 - 3 * index}
            opacity={measured && ms <= limit ? 1 : 0.28}/>
        ))}
      </svg>{value} мс
    </span>
  );
}
