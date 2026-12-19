import fs from 'node:fs';
import path from 'node:path';
import { friendPresence, isFreshPing, playerId } from '../shared/friends';
import type { FriendsSnapshot, ServerEndpoint, ServerPingResult, ServerProbe } from '../shared/types';

export function readFriends(
  gameDir: string,
  uuid: string,
  profileId: string,
  server: ServerEndpoint,
): FriendsSnapshot | null {
  const self = playerId(uuid);
  if (!self || !profileId) return null;
  try {
    const file = path.join(gameDir, 'sredizemye-friends-sync.json');
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > 512 * 1024) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    // Older exports do not identify the source server or profile. Wait for a new sync.
    const host = server.host.toLowerCase();
    const addr = data.serverAddress?.trim().toLowerCase();
    if (
      data.schemaVersion !== 2 ||
      data.profileId !== profileId ||
      playerId(data.self?.uuid) !== self ||
      (addr !== `${host}:${server.port}` && !(server.port === 25565 && addr === host)) ||
      !Number.isSafeInteger(data.updatedAt) ||
      data.updatedAt <= 0 ||
      data.updatedAt > Date.now() + 60_000 ||
      !Array.isArray(data.friends) ||
      data.friends.length > 200
    )
      return null;

    const seen = new Set([self]);
    const friends: FriendsSnapshot['friends'] = [];
    for (const item of data.friends) {
      const id = playerId(item?.uuid);
      if (!id || seen.has(id) || typeof item.name !== 'string' || !/^[\p{L}\p{N}_.-]{1,32}$/u.test(item.name))
        continue;
      seen.add(id);
      const badge =
        typeof item.badgeEmoji === 'string' && /^\p{Extended_Pictographic}\uFE0F?$/u.test(item.badgeEmoji)
          ? item.badgeEmoji
          : '';
      // The saved "online" flag belongs to the previous session.
      friends.push({ uuid: id, name: item.name, badge });
    }
    return { updatedAt: data.updatedAt, friends };
  } catch {
    return null;
  }
}

// Only a count crosses the public status boundary. Names and badges are taken
// from this account's TAB file, never from an untrusted name in the probe.
export function statusForLauncher(probe: ServerProbe, snapshot?: FriendsSnapshot | null): ServerPingResult {
  const { online, playersOnline, playersMax, playerCountKnown, version, latencyMs, checkedAt, error } = probe;
  const result: ServerPingResult = {
    online,
    playersOnline,
    playersMax,
    playerCountKnown,
    version,
    latencyMs,
    checkedAt,
    error,
  };
  if (!online || !isFreshPing(probe) || snapshot === undefined) return result;
  if (!snapshot || !snapshot.friends.length) {
    result.friendStatus = snapshot ? 'empty' : 'not-synced';
    return result;
  }
  const presence = friendPresence(probe);
  const visible = snapshot.friends.filter((f) => presence(f.uuid) === 'online');
  result.friendsOnline = visible
    .map(({ name, badge }) => ({ name, badge }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  result.friendStatus = snapshot.friends.some((f) => presence(f.uuid) === 'unknown') ? 'partial' : 'complete';
  return result;
}
