import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runnerBoard } from '../src/main/runner-board';
import { standings } from '../src/renderer/runner/Standings';
import { DEFAULT_SERVER } from '../src/shared/constants';
import { sha256Buffer } from '../src/shared/crypto';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const server = { ...DEFAULT_SERVER, adminBridgePublicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
const id = '1234567890abcdef'.repeat(2);
const friend = 'abcdef1234567890'.repeat(2);
const hash = (value: string) => sha256Buffer('srz-run-id:' + value).slice(0, 32);
const account = { username: 'Ranger', uuid: id, type: 'ely', skinModel: 'classic' } as const;
const join = vi.fn(async (_proof: string) => ({ ok: true, username: account.username, uuid: id }));
const auth = { getCurrentAccount: () => account, joinMinecraftSessionServer: join };
const friends = { updatedAt: 1, friends: [{ uuid: friend, name: 'Oak', badge: '' }] };
const replay = 'v1|-|123|515|165|';

function serve(tamper = false) {
  const handler = vi.fn(async (_url: string, init: { headers: Record<string, string>; body?: string }) => {
    const body = [
      '2026-12-13', '-\t' + hash(id) + '\tRanger\t35\t165\t0',
      '-\t' + hash(friend) + '\tOak\t125\t450\t0',
      '2026-12-13\t' + hash(friend) + '\tOak\t400\t5000\t3',
      '-\t' + hash('other') + '\tFox\t125\t450\t0', '',
    ].join('\n');
    const signed = Buffer.from('srz-board-v1:' + init.headers['X-Run-Nonce'] + ':' + body);
    return new Response(tamper ? body.replace('165', '900') : body, { headers: {
      'Content-Length': String(body.length), 'X-Run-Signature': sign(null, signed, privateKey).toString('base64'),
    } });
  });
  vi.stubGlobal('fetch', handler);
  return handler;
}

afterEach(() => {
  vi.unstubAllGlobals();
  join.mockClear();
});

describe('Runner standings', () => {
  it('reads signed results without authenticating and handles ties, friends and different courses', async () => {
    serve();
    const result = await runnerBoard(server, auth, friends);
    expect(join).not.toHaveBeenCalled();
    if ('error' in result) throw Error(result.error);
    const all = standings(result.entries, false, false);
    expect(all.map(r => r.rank)).toEqual([1, 1, 3]);
    expect(all[2].self).toBe(true);
    expect(JSON.stringify(result)).not.toContain('Fox');
    expect(all[1].name).toBe('Игрок');
    const guest=await runnerBoard(server,{...auth,getCurrentAccount:()=>null},friends);
    if('error' in guest) throw Error(guest.error);
    expect(guest.entries.every(row=>row.name==='Игрок'&&!row.friend&&!row.self)).toBe(true);
    expect(standings(result.entries, false, true).map(r => r.name)).toEqual(['Oak', 'Ranger']);
    expect(standings(result.entries, true, true)).toMatchObject([{ name: 'Oak', stars: 3 }]);
  });

  it('binds publishing to the authenticated UUID, exact replay and request nonce', async () => {
    const handler = serve();
    const result = await runnerBoard(server, auth, friends, replay);
    expect('error' in result).toBe(false);
    const { headers, body } = handler.mock.calls[0][1];
    expect(body).toBe(replay);
    expect(join).toHaveBeenCalledWith(sha256Buffer(['srz-run-v1', headers['X-Run-Nonce'], id, 'Ranger', replay].join(':')).slice(0, 32));
    expect(headers['X-Run-Uuid']).toBe(id);
    expect(headers['X-Run-Player']).toBe('Ranger');
  });

  it('rejects an altered board, malformed actions and an unauthenticated submission', async () => {
    const handler = serve(true);
    expect(await runnerBoard(server, auth, null)).toHaveProperty('error');
    expect(await runnerBoard(server, auth, null, 'broken')).toHaveProperty('error');
    expect(await runnerBoard(server, { ...auth, getCurrentAccount: () => null }, null, replay)).toHaveProperty('error');
    expect(join).not.toHaveBeenCalled();
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
