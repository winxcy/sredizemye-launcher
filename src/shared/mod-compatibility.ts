import type { AdminServerModEntry, PackFileEntry } from './types';
import { isKnownServerOnlyModFilename } from './admin-mod-plan';
import { isReplayMod } from './replay-mod';

export interface ModMetadata {
  projectId: string;
  versionId?: string;
  clientSide?: string;
  serverSide?: string;
  required?: Array<{ projectId?: string; versionId?: string; title?: string; clientSide?: string; serverSide?: string }>;
}

export interface CompatibilityReport {
  errors: string[];
  warnings: string[];
  renamed: string[];
  identical: number;
  serverChecked: boolean;
}

// Direct external dependencies of the NeoForge pack. Embedded libraries (e.g.
// Flywheel, Ponder and Simulated inside Aeronautics) don't need standalone JARs.
const dependencies = new Map<string, string[]>([
  ['create-aeronautics-bundled', ['create', 'sable']],
  ['sablesublevelholdingchunkfix', ['sable']],
  ['sable', ['sablesublevelholdingchunkfix']],
  ['climbable_ropes', ['create', 'sable', 'create-aeronautics-bundled']],
  ['loconautics', ['create', 'sable', 'create-aeronautics-bundled']],
  ['railways', ['create']],
  ['sablejade', ['sable', 'jade']],
  ['backpacked', ['framework']],
  ['create-gunsmithing', ['create', 'ntgl']],
  ['ntgl', ['geckolib']],
  ['createbigcannons', ['create', 'ritchiesprojectilelib']],
  ['jei', ['mezz_config']],
  ['colorwheel_patcher', ['colorwheel']],
  ['colorwheel', ['iris']],
  ['iris', ['sodium']],
  ['moreculling', ['cloth-config']],
  ['fancymenu', ['konkrete', 'melody']],
  ['drippyloadingscreen', ['konkrete', 'fancymenu']],
]);
const knownFamilies = new Set([...dependencies.keys(), ...Array.from(dependencies.values()).flat()]);
const requiredOnBoth = new Set(['sable', 'sablesublevelholdingchunkfix', 'create', 'create-aeronautics-bundled']);

function family(name: string) {
  return name.toLowerCase().replace(/\.jar$/, '').split(/[-_+](?=(?:mc)?v?\d)/)[0]
    .replace(/[-_](neoforge|forge|fabric)$/, '');
}

export function reviewMods(
  files: PackFileEntry[],
  server?: AdminServerModEntry[],
  metadata: Record<string, ModMetadata> = {},
): CompatibilityReport {
  const report: CompatibilityReport = { errors: [], warnings: [], renamed: [], identical: 0, serverChecked: !!server };
  const { errors, warnings } = report;
  const index = (name: string, hash: string, sha1?: string) => ({
    name, hash: hash.toLowerCase(), family: family(name), meta: metadata[sha1?.toLowerCase() ?? ''],
  });
  const client = files.filter(f => /^mods\/[^/]+\.jar$/i.test(f.path)).map(f => index(f.path.slice(5), f.sha256, f.sha1));
  const remote = server?.map(f => index(f.filename, f.sha256, f.sha1));
  if (remote && !remote.length && client.length) errors.push('Сервер вернул пустой список модов. Повторите сверку.');
  for (const c of client) {
    if (isReplayMod({ path: 'mods/' + c.name, sha256: c.hash })) {
      errors.push('Replay Mod устанавливается лаунчером для отдельных аккаунтов. Уберите его из общей сборки.');
    }
    if (isKnownServerOnlyModFilename(c.name) || c.meta?.clientSide === 'unsupported') {
      errors.push(`Серверный мод попал в клиентскую сборку — ${c.name}`);
    }
  }

  function checkSide(entries: typeof client, side: 'Клиент' | 'Сервер') {
    const families = new Set(entries.map(m => m.family));
    const projects = new Set(entries.map(m => m.meta?.projectId).filter(Boolean));
    const versions = new Set(entries.map(m => m.meta?.versionId).filter(Boolean));
    const seen = new Map<string, string>();
    for (const m of entries) {
      if (!/^[a-f0-9]{64}$/.test(m.hash)) errors.push(`${side} · нет SHA-256 для ${m.name}`);
      const keys = [`sha:${m.hash}`, `name:${m.family}`];
      if (m.meta?.projectId) keys.push(`project:${m.meta.projectId}`);
      const duplicate = keys.map(k => seen.get(k)).find(Boolean);
      if (duplicate) errors.push(`${side} · два экземпляра мода — ${duplicate} и ${m.name}`);
      for (const key of keys) seen.set(key, m.name);
      for (const dep of dependencies.get(m.family) ?? []) {
        if (!families.has(dep)) errors.push(`${side} · для ${m.name} требуется ${dep}`);
      }
      for (const dep of m.meta?.required ?? []) {
        if ((side === 'Клиент' ? dep.clientSide : dep.serverSide) === 'unsupported') continue;
        if (dep.versionId ? versions.has(dep.versionId) : dep.projectId && projects.has(dep.projectId)) continue;
        // A local JAR or embedded library may satisfy a Modrinth dependency.
        const label = dep.title ?? dep.projectId ?? dep.versionId;
        warnings.push(`${side} · проверьте зависимость ${label}${dep.versionId ? ' (' + dep.versionId + ')' : ''} для ${m.name}`);
      }
      if (families.has('sable') && ['ssrd', 'entityculling'].includes(m.family)) {
        errors.push(`${side} · ${m.name} конфликтует с Sable`);
      }
    }
  }

  if (remote) {
    const byHash = new Map(client.map(c => [c.hash, c]));
    const byFamily = new Map(client.map(c => [c.family, c]));
    const byProject = new Map(client.filter(c => c.meta?.projectId).map(c => [c.meta.projectId, c]));
    const matched = new Set<typeof client[number]>();
    for (const s of remote) {
      const exact = byHash.get(s.hash);
      if (exact) {
        if (isKnownServerOnlyModFilename(s.name) && !isKnownServerOnlyModFilename(exact.name)) {
          errors.push(`Серверный мод ${s.name} на клиенте назван ${exact.name}`);
        }
        if (exact.name !== s.name) report.renamed.push(`${s.name} → ${exact.name}`);
        // Use a known canonical name even when a JAR was renamed on one side.
        if (knownFamilies.has(s.family)) exact.family = s.family;
        else s.family = exact.family;
        report.identical++;
        matched.add(exact);
        continue;
      }
      if (isKnownServerOnlyModFilename(s.name) || s.meta?.clientSide === 'unsupported') continue;
      const counterpart = (s.meta?.projectId && byProject.get(s.meta.projectId)) || byFamily.get(s.family);
      if (counterpart) {
        matched.add(counterpart);
        const detail = `Разные SHA-256 на сервере и клиенте — ${s.name} / ${counterpart.name}`;
        if (s.family === 'sredizemye-tab' && [s.name, counterpart.name].every(n => /^sredizemye-tab-2\.[12]\./i.test(n))) {
          warnings.push(`${detail}. Для замеров тиков обновите обе стороны до 2.2.`);
        } else {
          errors.push(detail);
        }
      } else if (requiredOnBoth.has(s.family) || s.meta?.clientSide === 'required') {
        errors.push(`На клиенте отсутствует обязательный мод ${s.name}`);
      } else if (!s.meta?.clientSide || s.meta.clientSide === 'unknown') {
        warnings.push(`Неизвестно, нужен ли клиенту ${s.name}`);
      }
    }
    for (const c of client) {
      if (!matched.has(c) && (requiredOnBoth.has(c.family) || c.meta?.serverSide === 'required')) {
        errors.push(`На сервере отсутствует обязательный мод ${c.name}`);
      }
    }
    checkSide(remote, 'Сервер');
  }
  checkSide(client, 'Клиент');
  return report;
}
