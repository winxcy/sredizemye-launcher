import type { AdminServerModEntry, PackFileEntry } from '../../../shared/types';

export type InventoryFilter = 'all' | 'client' | 'server' | 'different';
export interface ModFile {
  filename: string;
  client?: PackFileEntry;
  server?: AdminServerModEntry;
  status: 'unverified' | 'server' | 'client' | 'same' | 'renamed' | 'changed';
}
// First match by name, then by identical bytes. Keep both names in the latter
// case so an operator always knows the actual filename before disabling a mod.
export function modInventory(client: PackFileEntry[], server?: AdminServerModEntry[]) {
  const remaining = new Map(server?.map((m) => [m.filename, m]));
  const byHash = new Map<string, AdminServerModEntry[]>();
  const rows: ModFile[] = client.map((file) => {
    const filename = file.path.split('/').at(-1)!;
    const match = remaining.get(filename);
    remaining.delete(filename);
    return {
      filename,
      client: file,
      server: match,
      status: !server
        ? 'unverified'
        : !match
          ? 'client'
          : match.sha256 && match.sha256 === file.sha256
            ? 'same'
            : 'changed',
    };
  });
  for (const mod of remaining.values()) {
    if (!mod.sha256) continue;
    const items = byHash.get(mod.sha256) ?? [];
    items.push(mod);
    byHash.set(mod.sha256, items);
  }
  for (const row of rows) {
    if (row.status !== 'client' || !row.client) continue;
    const renamed = byHash.get(row.client.sha256)?.pop();
    if (!renamed) continue;
    row.server = renamed;
    row.status = 'renamed';
    remaining.delete(renamed.filename);
  }
  for (const mod of remaining.values()) rows.push({ filename: mod.filename, server: mod, status: 'server' });
  return rows.sort((a, b) => a.filename.localeCompare(b.filename, 'ru'));
}
