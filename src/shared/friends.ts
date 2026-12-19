import type { ServerPingResult, ServerProbe } from './types';

export function playerId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(value)
  )
    return '';
  const id = value.replace(/-/g, '').toLowerCase();
  return /^0+$/.test(id) ? '' : id;
}

export const PING_MAX_AGE_MS = 45_000;

export function isFreshPing(ping: ServerPingResult | null, now = Date.now()) {
  const age = ping ? now - Date.parse(ping.checkedAt) : NaN;
  return age >= 0 && age < PING_MAX_AGE_MS;
}

export function isServerFull(ping: ServerPingResult | null) {
  return Boolean(
    ping?.online &&
      ping.playerCountKnown !== false &&
      ping.playersMax > 0 &&
      ping.playersOnline >= ping.playersMax,
  );
}

export function friendPresence(ping: ServerProbe | null, now = Date.now()) {
  const fresh = ping?.online && isFreshPing(ping, now);
  const ids = new Set(
    fresh && (ping.playerCountKnown === false || ping.playersOnline > 0)
      ? ping.sampleIds?.map(playerId).filter(Boolean)
      : [],
  );
  const complete = fresh && ping.playerCountKnown !== false && ping.playersOnline === ids.size;
  return (uuid: string): 'online' | 'offline' | 'unknown' =>
    ids.has(playerId(uuid)) ? 'online' : complete ? 'offline' : 'unknown';
}
