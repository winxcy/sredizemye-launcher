import type { ServerPingResult } from './types';

export function playerId(value: unknown): string {
  if (typeof value !== 'string' || !/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(value)) return '';
  const id = value.replace(/-/g, '').toLowerCase();
  return /^0+$/.test(id) ? '' : id;
}

export function friendPresence(ping: ServerPingResult | null, now = Date.now()) {
  const age = ping ? now - Date.parse(ping.checkedAt) : NaN;
  const fresh = ping?.online && age >= 0 && age < 45_000;
  const ids = new Set(fresh ? ping.playersSample?.map(p => playerId(p.id)).filter(Boolean) : []);
  const complete = fresh && ping.playerCountKnown !== false && ping.playersOnline === ids.size;
  return (uuid: string): 'online' | 'offline' | 'unknown' => ids.has(playerId(uuid)) ? 'online' : complete ? 'offline' : 'unknown';
}
