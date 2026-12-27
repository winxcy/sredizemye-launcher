import type { PackManifest } from '../../shared/types';
import { isReplayMod, REPLAY_MOD } from '../../shared/replay-mod';
import type { SessionCheckStatus } from '../auth/ely-yggdrasil';

// These Ely.by accounts have no implied permission to use the admin or voice bridge.
const REPLAY_PLAYERS = new Set([
  'd859c12de361424292c8c870c010eb02', // winxcy
  '24a4faf341b247b89aedf61e7d12ee79', // t0nuki
]);

// Keep the shared pack's update list independent of whoever last played on this PC.
export function sharedPack(manifest: PackManifest): PackManifest {
  const files = manifest.files.filter(file => !isReplayMod(file));
  return files.length === manifest.files.length ? manifest : { ...manifest, files };
}

export function packForSession(manifest: PackManifest, session: SessionCheckStatus): PackManifest {
  const base = sharedPack(manifest);
  if (session.status !== 'valid' || session.account.type !== 'ely' ||
      !REPLAY_PLAYERS.has(session.account.uuid.replace(/-/g, '').toLowerCase()) ||
      base.authMode !== 'ely-online' || base.packId !== 'sredizemye-pack' ||
      base.minecraft !== '1.21.1' || base.loader.type !== 'neoforge' || !base.loader.version.startsWith('21.1.')) {
    return base;
  }
  return { ...base, files: [...base.files, REPLAY_MOD] };
}
