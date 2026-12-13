import type { AdminModSyncPlan, PackFileEntry } from './types';

export const SERVER_ONLY_MOD_PREFIXES = [
  'alternate_current-',
  'antixray-',
  'bluemap-',
  'chunky-',
  'clumps-',
  'krypton_fnp-',
  'lithostitched-',
  'servercore-',
  'sredizemye-voice-bridge',
  'tectonic-',
  'terralith_',
];

export function isKnownServerOnlyModFilename(filename: string): boolean {
  const low = filename.toLowerCase();
  return SERVER_ONLY_MOD_PREFIXES.some((p) => low.startsWith(p));
}

/**
 * Combines base mod sync plan with administrator checkbox overrides and custom uploads.
 * Crucially preserves unchecked `toRemove` entries so they are NOT accidentally removed,
 * and enforces exclusion of client-unsupported / server-only mods even if toggled by caller.
 */
export function applyModSyncSelections(params: {
  syncPlan: AdminModSyncPlan | null;
  currentClientMods: PackFileEntry[];
  includedOptional: Record<string, boolean>;
  removedServerMods: Record<string, boolean>;
  addedCustomEntries: Record<string, PackFileEntry>;
}): PackFileEntry[] {
  const { syncPlan, currentClientMods, includedOptional, removedServerMods, addedCustomEntries } = params;
  const base = syncPlan ? [...syncPlan.resultingFiles] : [...currentClientMods];
  const byPath = new Map<string, PackFileEntry>(base.map((e) => [e.path.toLowerCase(), e]));

  if (syncPlan) {
    // Preserve unchecked removals from current client pack
    for (const rem of syncPlan.toRemove) {
      if (!removedServerMods[rem.filename] && rem.urls.length > 0 && rem.sha256) {
        byPath.set(rem.path.toLowerCase(), {
          path: rem.path,
          policy: 'managed',
          size: rem.size,
          sha256: rem.sha256,
          sha1: rem.sha1 || undefined,
          urls: rem.urls,
        });
      }
    }

    // Add opt-in optional/unknown mods ONLY if NOT client-unsupported or known server-only
    for (const opt of syncPlan.serverOnlySkipped) {
      const clientUnsupported = opt.clientSide === 'unsupported' || isKnownServerOnlyModFilename(opt.filename);
      if (!clientUnsupported && includedOptional[opt.filename] && opt.urls.length > 0) {
        byPath.set(opt.path.toLowerCase(), {
          path: opt.path,
          policy: 'managed',
          size: opt.size,
          sha256: opt.sha256,
          sha1: opt.sha1 || undefined,
          urls: opt.urls,
        });
      }
    }
  }

  for (const entry of Object.values(addedCustomEntries)) {
    const key = entry.path.toLowerCase();
    if (isKnownServerOnlyModFilename(key.slice('mods/'.length))) continue;
    // Local JARs have no Modrinth project ID. Never ship two versions of our own mod.
    const family = /^mods\/sredizemye-(?:tab|ru)-(?=\d)/.exec(key)?.[0];
    if (family) {
      for (const prev of byPath.keys()) {
        if (prev.startsWith(family)) byPath.delete(prev);
      }
    }
    byPath.set(key, entry);
  }

  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}
