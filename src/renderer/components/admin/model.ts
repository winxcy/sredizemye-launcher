import type { AdminPlayerRecord, AdminServerMetrics } from '../../../shared/types';

export type AdminTab = 'overview' | 'players' | 'diagnostics' | 'mods' | 'branding' | 'console' | 'setup';
export type LogFilter = 'all' | 'error' | 'warn' | 'commands';
export type PlayerFilter = 'online' | 'all' | 'banned' | 'whitelisted' | 'op';
export type SortPlayers = 'recent' | 'name' | 'time' | 'ping';

export const filters: [PlayerFilter, string][] = [
  ['online', 'В сети'],
  ['all', 'Все'],
  ['banned', 'Баны'],
  ['whitelisted', 'Белый список'],
  ['op', 'Операторы'],
];

export const duration = (seconds: number) => {
  if (seconds < 60) return '< 1 мин';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + ' мин';
  const hours = Math.floor(minutes / 60);
  return hours >= 48
    ? Math.floor(hours / 24) + ' д ' + (hours % 24) + ' ч'
    : hours + ' ч ' + (minutes % 60) + ' мин';
};
export function playerList(
  players: AdminPlayerRecord[],
  filter: PlayerFilter,
  query: string,
  sort: SortPlayers,
) {
  const term = query.trim().toLowerCase();
  const id = term.replaceAll('-', '');
  const result = players.filter(
    (p) =>
      (filter === 'all' || p[filter]) &&
      (!term ||
        p.name.toLowerCase().includes(term) ||
        (!!id && p.uuid.toLowerCase().replaceAll('-', '').includes(id))),
  );
  const names = (a: AdminPlayerRecord, b: AdminPlayerRecord) => a.name.localeCompare(b.name, 'ru');
  return result.sort((a, b) => {
    switch (sort) {
      case 'name':
        return names(a, b);
      case 'time':
        return b.totalPlaySeconds - a.totalPlaySeconds || names(a, b);
      case 'ping':
        return (b.pingMs ?? -1) - (a.pingMs ?? -1) || names(a, b);
      case 'recent':
        return Number(b.online) - Number(a.online) || b.lastSeenMs - a.lastSeenMs || names(a, b);
    }
  });
}
export const logLevel = (line: string) => {
  if (/\b(?:ERROR|FATAL|SEVERE)\b|\b[\w.$]*Exception\b|^Caused by:/i.test(line)) return 'error';
  if (/\bWARN(?:ING)?\b/i.test(line)) return 'warn';
  return 'info';
};
export const requiresConfirmation = (command: string) => {
  const action = command.trim().split(/\s/)[0].toLowerCase().replace(/^\//, '').split(':').at(-1);
  return (
    !!action &&
    [
      'stop',
      'restart',
      'kill',
      'ban',
      'ban-ip',
      'banlist-remove',
      'pardon',
      'pardon-ip',
      'kick',
      'op',
      'deop',
      'execute',
      'clear',
      'fill',
      'clone',
      'setblock',
      'whitelist',
      'reload',
      'save-off',
      'forceload',
      'function',
      'data',
      'worldborder',
    ].includes(action)
  );
};
export function serverHealth(metrics: AdminServerMetrics) {
  const tickSlow = metrics.mspt >= 50 || metrics.tps < 18;
  const memoryHigh = metrics.ramMaxMb > 0 && metrics.ramUsedMb / metrics.ramMaxMb >= 0.9;
  return { tickSlow, memoryHigh };
}
