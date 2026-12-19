import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { sha256Buffer } from '../shared/crypto';
import { playerId } from '../shared/friends';
import type { FriendsSnapshot, RunBoard, RunStanding, ServerEndpoint } from '../shared/types';
import type { ElyAuthService } from './auth/ely-yggdrasil';
import { deriveDiagBaseUrl } from './diag/diag-uploader';

const idFor = (uuid: string) => sha256Buffer('srz-run-id:' + playerId(uuid)).slice(0, 32);
const unavailable = 'Рейтинг временно недоступен. Можно играть без сети.';

export async function runnerBoard(
  server: ServerEndpoint, auth: Pick<ElyAuthService, 'getCurrentAccount' | 'joinMinecraftSessionServer'>,
  friends: FriendsSnapshot | null, replay?: string,
): Promise<RunBoard> {
  const base = deriveDiagBaseUrl(server.bluemapUrl);
  const key = server.adminBridgePublicKey;
  if (!base || !key) return { error: unavailable };
  const account = auth.getCurrentAccount();
  const uuid = account?.type === 'ely' ? playerId(account.uuid) : '';
  const nonce = randomBytes(16).toString('hex');
  const headers: Record<string, string> = { 'X-Run-Nonce': nonce };
  try {
    if (replay !== undefined) {
      if (!account || !uuid) return { error: 'Войди в Ely.by для публикации.' };
      if (typeof replay !== 'string' || replay.length > 100000 || !/^v1\|[\d-]+\|\d+\|\d+\|\d+\|[\d,]*$/.test(replay)) {
        return { error: 'Не удалось прочитать запись забега.' };
      }
      // Never forward a remote serverId or an access token to the leaderboard.
      const proof = sha256Buffer(['srz-run-v1', nonce, uuid, account.username, replay].join(':')).slice(0, 32);
      const joined = await auth.joinMinecraftSessionServer(proof);
      if (!joined.ok || playerId(joined.uuid) !== uuid || joined.username !== account.username) {
        return { error: 'Не удалось подтвердить аккаунт Ely.by. Войди снова.' };
      }
      headers['X-Run-Player'] = account.username;
      headers['X-Run-Uuid'] = uuid;
    }
    const res = await fetch(base + '/_runner', {
      method: replay ? 'POST' : 'GET', headers, body: replay, redirect: 'error', signal: AbortSignal.timeout(12000),
    });
    if (res.status === 429) return { error: 'Слишком часто. Повтори через несколько секунд.' };
    if (res.status === 401) return { error: 'Сервер не подтвердил аккаунт. Попробуй снова.' };
    if (res.status === 422) return { error: 'Сервер не подтвердил забег. Проверь дату и версию лаунчера.' };
    const signature = res.headers.get('x-run-signature');
    const length = Number(res.headers.get('content-length'));
    if (!res.ok || !signature || length <= 0 || length > 120000 || res.headers.has('content-encoding')) {
      await res.body?.cancel();
      return { error: unavailable };
    }
    const body = await res.text();
    const pub = createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' });
    if (!verify(null, Buffer.from('srz-board-v1:' + nonce + ':' + body), pub, Buffer.from(signature, 'base64'))) {
      return { error: 'Не удалось проверить подпись рейтинга.' };
    }
    const [day, ...lines] = body.trimEnd().split('\n');
    const self = uuid && idFor(uuid);
    const contacts = new Map(uuid ? friends?.friends.map(f => [idFor(f.uuid),f.name] as const) : []);
    const entries: RunStanding[] = [];
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || lines.length > 1024) return { error: unavailable };
    for (const line of lines) {
      const [mode, id, name, metres, score, stars] = line.split('\t');
      if ((mode !== '-' && mode !== day) || !/^[a-f0-9]{32}$/.test(id) || !/^\w{1,24}$/.test(name)
        || !/^\d{1,6}$/.test(metres) || !/^\d{1,9}$/.test(score) || !/^[0-3]$/.test(stars)) return { error: unavailable };
      // Keep the global ranking and ties without exposing unrelated players' names.
      const label = self === id && account ? account.username : contacts.get(id) ?? 'Игрок';
      entries.push({ daily: mode === day, name:label, metres: +metres, score: +score, stars: +stars, self: self === id, friend: contacts.has(id) });
    }
    return { day, entries, hasFriends: contacts.size > 0 };
  } catch {
    return { error: unavailable };
  }
}
