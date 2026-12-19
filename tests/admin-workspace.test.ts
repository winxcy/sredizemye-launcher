import { describe, expect, it } from 'vitest';
import type {
  AdminPlayerRecord,
  AdminServerModEntry,
  AdminServerMetrics,
  PackFileEntry,
} from '../src/shared/types';
import {
  duration,
  logLevel,
  playerList,
  requiresConfirmation,
  serverHealth,
} from '../src/renderer/components/admin/model';
import { modInventory } from '../src/renderer/components/admin/mod-files';
const players: AdminPlayerRecord[] = ['Oak', 'Pine', 'Birch'].map((name, i) => ({
  name,
  uuid: 'aaaaaaaa-11' + i + '0-4abc-8fff-aaaabbbbcccc',
  online: i < 2,
  op: i === 0,
  whitelisted: i === 1,
  banned: i === 2,
  banReason: null,
  firstSeenMs: 1,
  lastSeenMs: 2 + i,
  totalPlaySeconds: 100 - i,
  joinCount: 1,
  pingMs: i === 2 ? null : 20 + i * 35,
  dimension: null,
}));
const metrics: AdminServerMetrics = {
  onlineCount: 2,
  maxPlayers: 25,
  tps: 20,
  mspt: 32,
  ramMaxMb: 10240,
  ramUsedMb: 6150,
  uptimeSeconds: 220,
  motd: '',
  mcVersion: '1.21.1',
  whitelistEnabled: true,
};

describe('Admin workspace', () => {
  it('filters roles individually and sorts without mutating the received snapshot', () => {
    expect(playerList(players, 'online', '', 'recent').map((p) => p.name)).toEqual(['Pine', 'Oak']);
    expect(playerList(players, 'all', '  birCH  ', 'name')).toEqual([players[2]]);
    expect(
      playerList(players, 'whitelisted', players[1].uuid.toUpperCase().replaceAll('-', ''), 'time'),
    ).toEqual([players[1]]);
    expect(playerList(players, 'banned', '', 'name')).toEqual([players[2]]);
    expect(playerList(players, 'op', '', 'name')).toEqual([players[0]]);
    expect(playerList(players, 'all', '', 'ping').map((p) => p.name)).toEqual(['Pine', 'Oak', 'Birch']);
    expect(players.map((p) => p.name)).toEqual(['Oak', 'Pine', 'Birch']);
  });
  it('does not infer a healthy tick from TPS alone, or divide by zero on missing RAM limits', () => {
    expect(serverHealth(metrics)).toEqual({ tickSlow: false, memoryHigh: false });
    expect(serverHealth({ ...metrics, mspt: 63.2, ramMaxMb: 0 })).toEqual({
      tickSlow: true,
      memoryHigh: false,
    });
    expect(serverHealth({ ...metrics, tps: 14, ramUsedMb: 9220 })).toEqual({
      tickSlow: true,
      memoryHigh: true,
    });
    expect(duration(9)).toBe('< 1 мин');
    expect(duration(3 * 86400 + 3600)).toBe('3 д 1 ч');
  });
  it('counts severity and intercepts direct administrative commands including common prefixes', () => {
    expect(logLevel('[Server thread/WARN] tick delayed')).toBe('warn');
    expect(logLevel('java.io.IOException: read failed')).toBe('error');
    expect(logLevel('Caused by: failed to read')).toBe('error');
    expect(logLevel('INFO Loaded 20 mods')).toBe('info');
    for (const command of [
      'stop',
      ' /sTop  ',
      'minecraft:op Pine',
      '/minecraft:fill',
      'kick Oak',
      'execute as @a run say ok',
      'Deop Player',
      'whitelist off',
    ]) {
      expect(requiresConfirmation(command)).toBe(true);
    }
    expect(requiresConfirmation('time query day')).toBe(false);
  });
  it('matches names first, then identical contents, without treating a missing server scan as a difference', () => {
    const file = (name: string, id: string): PackFileEntry => ({
      path: 'mods/' + name,
      sha256: id.repeat(64),
      size: 150,
      urls: [],
      policy: 'managed',
    });
    const server = (name: string, id: string): AdminServerModEntry => ({
      filename: name,
      size: 160,
      sha1: 'a'.repeat(40),
      sha256: id.repeat(64),
      modifiedMs: 0,
    });
    const pack = [file('a.jar', '1'), file('b.jar', '2'), file('c.jar', '3'), file('d.jar', '4')];
    const remote = [
      server('a.jar', '1'),
      server('b-new.jar', '2'),
      server('c.jar', 'e'),
      server('e.jar', '5'),
    ];
    expect(modInventory(pack).every((row) => row.status === 'unverified')).toBe(true);
    expect(modInventory(pack, []).every((row) => row.status === 'client')).toBe(true);
    const result = modInventory(pack, remote);
    expect(result.map((p) => p.status)).toEqual(['same', 'renamed', 'changed', 'client', 'server']);
    expect(result[1].server?.filename).toBe('b-new.jar');
    expect(result[2].server?.filename).toBe('c.jar');
  });
});
