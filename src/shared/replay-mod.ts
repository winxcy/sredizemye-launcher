import type { PackFileEntry } from './types';

// Older launchers install every file in the public pack. Keep this client-only
// port pinned in the launcher and out of the shared mods-lock.json.
export const REPLAY_MOD: PackFileEntry = {
  path: 'mods/replaymod-1.21-neoforge-2.6.27.jar',
  policy: 'managed',
  size: 14834393,
  sha256: '7cf623a54e6819e7bb60221ae43ec33d8f9dea435cc32dbdd41e8f05f9b1a96f',
  sha1: '84469eabeabff1d09ae0b3f001ab1c1044be3bf2',
  urls: ['https://cdn.modrinth.com/data/phosyjFt/versions/WddxxnIc/replaymod-1.21-neoforge-2.6.27.jar'],
};

export function isReplayMod(file: Pick<PackFileEntry, 'path' | 'sha256'>): boolean {
  return /^mods\/(?:neo)?replaymod(?:[-_+.].*)?\.jar$/i.test(file.path) ||
    file.sha256.toLowerCase() === REPLAY_MOD.sha256;
}
