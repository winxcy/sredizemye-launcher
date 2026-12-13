import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { reviewMods } from '../src/shared/mod-compatibility';
import { readFriends } from '../src/main/friends';
import { friendPresence } from '../src/shared/friends';
import { SessionTiming } from '../src/renderer/components/SessionTiming';
import type { PackFileEntry, ServerPingResult } from '../src/shared/types';

function jar(name: string, contents = name): PackFileEntry {
  return {
    path: 'mods/' + name + '.jar', policy: 'managed', size: 100, urls: ['https://example.org/a.jar'],
    sha1: createHash('sha1').update(contents).digest('hex'),
    sha256: createHash('sha256').update(contents).digest('hex'),
  };
}
function onServer(...files: PackFileEntry[]) {
  return files.map(f => ({ filename: f.path.slice(5), sha256: f.sha256, sha1: f.sha1!, modifiedMs: 0, size: f.size }));
}

describe('pack review using final selection', () => {
  const sable = jar('sable-neoforge-1.21.1-2.0.6');
  const fixer = jar('sablesublevelholdingchunkfix-1.5.3');

  it('distinguishes server-only, rename, optional TAB version and a changed file with the same name', () => {
    const files = [jar('etched-5.1.0'), jar('sredizemye-tab-2.2.0'), jar('sodium-neoforge-0.8.13')];
    const server = onServer(jar('Etched-something-else', 'etched-5.1.0'), jar('sredizemye-tab-2.1.0'), jar('servercore-1.0'));
    const r = reviewMods(files, server);
    expect(r.errors).toEqual([]);
    expect(r.renamed).toEqual(['Etched-something-else.jar → etched-5.1.0.jar']);
    expect(r.identical).toBe(1);
    expect(r.warnings.join(' ')).toContain('2.2');
    expect(reviewMods(files, onServer(jar('etched-5.1.0', 'changed'))).errors.join()).toContain('SHA-256');
  });

  it('checks dependencies and conflicts on both sides, including removal of the physics fix', () => {
    expect(reviewMods([sable, fixer], onServer(sable, fixer)).errors).toEqual([]);
    expect(reviewMods([sable, fixer], onServer(sable)).errors.join()).toContain('sablesublevelholdingchunkfix');
    expect(reviewMods([sable], onServer(sable, fixer)).errors.join()).toContain('sablesublevelholdingchunkfix');
    expect(reviewMods([sable, fixer, jar('entityculling-neoforge-1.12.2'), jar('SSRD-2.1.1')]).errors).toHaveLength(2);
    expect(reviewMods([jar('iris-neoforge-1.8')]).errors.join()).toContain('sodium');
    expect(reviewMods([jar('AntiXray-1')]).errors.join()).toContain('Серверный');
    expect(reviewMods([jar('create-1.21.1'), jar('create-1.21.2')]).errors.join()).toContain('два экземпляра');
  });

  it('matches Modrinth project IDs across different names and checks external dependencies', () => {
    const a = jar('oldartifact-1');
    const b = jar('replacement-2');
    const metadata = {
      [a.sha1!]: { projectId: 'gameplay', required: [{ projectId: 'library', title: 'Library' }] },
      [b.sha1!]: { projectId: 'gameplay', clientSide: 'required' },
    };
    const review = reviewMods([a], onServer(b), metadata);
    expect(review.errors.join()).toContain('SHA-256');
    expect(review.warnings.join()).toContain('Library');
    expect(reviewMods([], onServer(b), metadata).errors.join()).toContain('replacement');
  });
});

describe('friends in the launcher', () => {
  const self = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const other = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const server = { host: 'example.org', name: 'Test', port: 25565 };

  it('reads only the active profile, account and address, drops old presence, malformed entries and duplicates', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'friends-'));
    try {
      const file = path.join(dir, 'sredizemye-friends-sync.json');
      const data = { updatedAt: Date.now(), schemaVersion: 2, profileId: 'p', serverAddress: 'EXAMPLE.ORG',
        self: { uuid: self }, friends: [{ uuid: other, name: 'Player_1', badgeEmoji: '❤️', online: true },
          { uuid: other, name: 'Duplicate' }, { uuid: self, name: 'Self' }, null] };
      fs.writeFileSync(file, JSON.stringify(data));
      expect(readFriends(dir, self.replaceAll('-', ''), 'p', server)?.friends).toEqual([
        { uuid: other.replaceAll('-', ''), name: 'Player_1', badge: '❤️' },
      ]);
      expect(readFriends(dir, other, 'p', server)).toBeNull();
      expect(readFriends(dir, self, 'wrong', server)).toBeNull();
      expect(readFriends(dir, self, 'p', { ...server, port: 25566 })).toBeNull();
      fs.writeFileSync(file, JSON.stringify({ ...data, schemaVersion: 1 }));
      expect(readFriends(dir, self, 'p', server)).toBeNull();
      fs.writeFileSync(file, '{bad');
      expect(readFriends(dir, self, 'p', server)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('requires recent UUID evidence, never treats a partial or hidden sample as complete', () => {
    const now = Date.now();
    const ping: ServerPingResult = { online: true, playersOnline: 2, playersMax: 25,
      checkedAt: new Date(now).toISOString(), playersSample: [{ name: 'Changed', id: other }] };
    expect(friendPresence(ping, now)(other)).toBe('online');
    expect(friendPresence(ping, now)(self)).toBe('unknown');
    expect(friendPresence(ping, now + 45_000)(other)).toBe('unknown');
    expect(friendPresence({ ...ping, online: false }, now)(other)).toBe('unknown');
    expect(friendPresence({ ...ping, playersOnline: 1 }, now)(self)).toBe('offline');
    expect(friendPresence({ ...ping, playerCountKnown: false, playersOnline: 0, playersSample: [] }, now)(self)).toBe('unknown');
  });
});

it('renders the same minute with zero GC, high MSPT and a gap for missing server measurements', () => {
  const point = { tsMs: 1700000000000, avgFps: 40, onePercentLowFps: 10, heapUsedMb: 2048,
    entityCount: 20, particleCount: 8, dimension: 'world', stutter100ms: 2, gcPauseMs: 0 };
  const html = renderToStaticMarkup(createElement(SessionTiming, { points: [{ ...point, serverMspt: 63.7, serverTps: 15 }] }));
  expect(html).toContain('>0</td>');
  expect(html).toContain('>63.7</td>');
  expect(renderToStaticMarkup(createElement(SessionTiming, { points: [point] }))).toContain('Данные тиков сервера недоступны');
});
