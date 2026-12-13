import fs from 'fs';
import type { ModMetadata } from '../../shared/mod-compatibility';
import path from 'path';
import crypto from 'crypto';
import yaml from 'js-yaml';
import semver from 'semver';
import type {
  AdminModrinthModHit,
  AdminModSyncItem,
  AdminModSyncPlan,
  AdminPackEditableConfig,
  AdminPublishRequest,
  AdminPublishResult,
  AdminRemotePackState,
  AdminServerModEntry,
  AdminWorkflowRunInfo,
  LoaderSpec,
  PackFileEntry,
} from '../../shared/types';
import { isKnownServerOnlyModFilename, SERVER_ONLY_MOD_PREFIXES } from '../../shared/admin-mod-plan';
import { isUserPreservedPath, validateSafeRelativePath } from '../sync/manifest';
import { validateModrinthDownloadUrl } from '../content/modrinth-content';
import type { AdminSecretsStore } from './admin-secrets';
import type { LauncherLogger } from '../logger';

export { SERVER_ONLY_MOD_PREFIXES, isKnownServerOnlyModFilename };

const MAX_MOD_BYTES = 80 * 1024 * 1024;
const DEFAULT_MODRINTH_CDN_ORIGIN = 'https://cdn.modrinth.com';
const SHA1_HEX_RE = /^[a-f0-9]{40}$/i;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const SHA512_HEX_RE = /^[a-f0-9]{128}$/i;

// Preserve these client dependencies even when the server omits them or runs a
// different custom build. Shared mods can still be updated by Modrinth project ID.
export const CLIENT_ONLY_MOD_PREFIXES = [
  'sodium-',
  'iris-',
  'colorwheel-',
  'colorwheel_patcher-',
  'moreculling-',
  'badoptimizations-',
  'dynamic-fps-',
  'cloth-config-',
  'lambdynamiclights-',
  'particlerain-',
  'presence-footsteps-',
  'sound-physics-remastered-',
  'skinlayers3d-',
  'notenoughanimations-',
  'wi-zoom-',
  'sredizemye-ru-',
  'sredizemye-tab-',
  'spark-',
  'immediatelyfast-',
  'jade-',
  'sablejade-',
  'fancymenu_',
  'drippyloadingscreen_',
  'konkrete_',
  'melody_',
  'xaerominimap-',
  'xaeroworldmap-',
  'appleskin-',
];

export interface ModrinthVersionLookupEntry extends ModMetadata {
  title?: string;
  url: string;
}

export function isClientOnlyModFilename(filename: string): boolean {
  const low = filename.toLowerCase();
  return CLIENT_ONLY_MOD_PREFIXES.some((p) => low.startsWith(p));
}

export function classifyServerMods(params: {
  serverMods: AdminServerModEntry[];
  currentClientFiles: PackFileEntry[];
  modrinthBySha1: Record<string, ModrinthVersionLookupEntry>;
  profileId?: string;
}): AdminModSyncPlan {
  const { serverMods, currentClientFiles, modrinthBySha1, profileId } = params;
  const currentModsOnly = currentClientFiles.filter((f) => f.path.toLowerCase().startsWith('mods/'));
  const nonModFiles = currentClientFiles.filter((f) => !f.path.toLowerCase().startsWith('mods/'));

  const currentByFilenameLower = new Map<string, PackFileEntry>();
  const currentBySha256 = new Map<string, PackFileEntry>();
  const currentByProjectId = new Map<string, PackFileEntry>();
  for (const entry of currentModsOnly) {
    const fn = path.posix.basename(entry.path);
    currentByFilenameLower.set(fn.toLowerCase(), entry);
    currentBySha256.set(entry.sha256.toLowerCase(), entry);
    const sha1Key = entry.sha1?.toLowerCase();
    const existingLookup = sha1Key ? modrinthBySha1[sha1Key] : undefined;
    if (existingLookup?.projectId) {
      currentByProjectId.set(existingLookup.projectId, entry);
    }
  }

  const clientOnlyKept: AdminModSyncItem[] = [];
  const nextModEntriesByPath = new Map<string, PackFileEntry>();
  for (const entry of currentModsOnly) {
    const fn = path.posix.basename(entry.path);
    if (isClientOnlyModFilename(fn)) {
      clientOnlyKept.push({
        filename: fn,
        path: entry.path,
        size: entry.size,
        sha1: entry.sha1 ?? '',
        sha256: entry.sha256,
        urls: entry.urls,
        source: 'client-only',
      });
      nextModEntriesByPath.set(entry.path.toLowerCase(), entry);
    }
  }

  const matchedClientPaths = new Set<string>(clientOnlyKept.map((i) => i.path.toLowerCase()));
  const toAdd: AdminModSyncItem[] = [];
  const serverOnlySkipped: AdminModSyncItem[] = [];
  const nonModrinthCustom: AdminModSyncItem[] = [];
  let unchangedCount = 0;

  for (const srvMod of serverMods) {
    const lookup = modrinthBySha1[srvMod.sha1.toLowerCase()];
    const existingBySha = currentBySha256.get(srvMod.sha256.toLowerCase());
    const existingByProject = lookup?.projectId ? currentByProjectId.get(lookup.projectId) : undefined;
    const existingByName = currentByFilenameLower.get(srvMod.filename.toLowerCase());
    const existing = existingBySha ?? existingByProject ?? existingByName;

    if (isKnownServerOnlyModFilename(srvMod.filename) || lookup?.clientSide === 'unsupported') {
      serverOnlySkipped.push({
        filename: srvMod.filename,
        path: `mods/${srvMod.filename}`,
        size: srvMod.size,
        sha1: srvMod.sha1,
        sha256: srvMod.sha256,
        urls: [],
        source: 'server-only',
        title: lookup?.title,
        projectId: lookup?.projectId,
        clientSide: 'unsupported',
      });
      continue;
    }

    // Identical SHA-256 already in client lock (even if filename differs, e.g. etched / ritchiesprojectilelib)
    if (existingBySha) {
      unchangedCount++;
      matchedClientPaths.add(existingBySha.path.toLowerCase());
      nextModEntriesByPath.set(existingBySha.path.toLowerCase(), existingBySha);
      continue;
    }

    if (lookup?.url) {
      // Never auto-add a BRAND-NEW Modrinth mod unless clientSide === 'required'.
      // However, if the mod is ALREADY in client mods-lock (matched by projectId or filename,
      // e.g. Create / Simple Voice Chat / JEI / Lithium which report client_side: 'optional'),
      // treat a newer server JAR as an update!
      if (lookup.clientSide !== 'required' && !existing) {
        serverOnlySkipped.push({
          filename: srvMod.filename,
          path: `mods/${srvMod.filename}`,
          size: srvMod.size,
          sha1: srvMod.sha1,
          sha256: srvMod.sha256,
          urls: [lookup.url],
          source: 'server-only',
          title: lookup.title,
          projectId: lookup.projectId,
          clientSide: lookup.clientSide ?? 'unknown',
        });
        continue;
      }

      const entry: PackFileEntry = {
        path: `mods/${srvMod.filename}`,
        policy: 'managed',
        size: srvMod.size,
        sha256: srvMod.sha256,
        sha1: srvMod.sha1,
        urls: [lookup.url],
      };
      toAdd.push({
        filename: srvMod.filename,
        path: entry.path,
        size: srvMod.size,
        sha1: srvMod.sha1,
        sha256: srvMod.sha256,
        urls: entry.urls,
        source: 'modrinth',
        title: lookup.title,
        projectId: lookup.projectId,
        clientSide: lookup.clientSide ?? 'required',
      });
      if (existing) {
        matchedClientPaths.add(existing.path.toLowerCase());
        // Replace previous entry (including if a client-only mod like xaero/appleskin also lives on server)
        nextModEntriesByPath.delete(existing.path.toLowerCase());
      }
      nextModEntriesByPath.set(entry.path.toLowerCase(), entry);
      continue;
    }

    if (existing && existing.urls.length > 0 && existing.sha256.toLowerCase() === srvMod.sha256.toLowerCase()) {
      unchangedCount++;
      matchedClientPaths.add(existing.path.toLowerCase());
      nextModEntriesByPath.set(existing.path.toLowerCase(), existing);
    } else {
      nonModrinthCustom.push({
        filename: srvMod.filename,
        path: `mods/${srvMod.filename}`,
        size: srvMod.size,
        sha1: srvMod.sha1,
        sha256: srvMod.sha256,
        urls: [],
        source: 'custom',
      });
    }
  }

  const toRemove: AdminModSyncItem[] = [];
  for (const existing of currentModsOnly) {
    if (!matchedClientPaths.has(existing.path.toLowerCase())) {
      const fn = path.posix.basename(existing.path);
      toRemove.push({
        filename: fn,
        path: existing.path,
        size: existing.size,
        sha1: existing.sha1 ?? '',
        sha256: existing.sha256,
        urls: existing.urls,
        source: 'modrinth',
      });
    }
  }

  const resultingFiles = [...nextModEntriesByPath.values(), ...nonModFiles].sort((a, b) =>
    a.path.localeCompare(b.path),
  );
  return {
    profileId,
    toAdd,
    toRemove,
    serverOnlySkipped,
    clientOnlyKept,
    nonModrinthCustom,
    unchangedCount,
    resultingFiles,
  };
}

interface PackYamlDocument {
  packId: string;
  channel: string;
  minLauncher: string;
  feedBaseUrls: string[];
  launcherManifestUrls?: string[];
  activeProfileId: string;
  profiles: Array<{
    profileId: string;
    displayName: string;
    subtitle?: string;
    announcement?: string;
    changelog?: string[];
    backgroundUrl?: string;
    backgroundVideoUrl?: string;
    wordmarkUrl?: string;
    instanceId: string;
    copyUserPrefsFrom?: string | null;
    version: string;
    minecraft: string;
    loader: LoaderSpec;
    javaMajor: number;
    recommendedRamMb: number;
    authMode: string;
    server: { name: string; host: string; port: number; bluemapUrl?: string; adminBridgePublicKey?: string };
    modsSource: string;
    managedDir?: string;
    seedOnceDir?: string;
  }>;
}

interface ModsLockDocument {
  generatedAt: string;
  profiles: Record<string, PackFileEntry[]>;
}

async function readBoundedResponseBuffer(resp: Response, maxBytes: number): Promise<Buffer> {
  const lenHeader = resp.headers.get('content-length');
  if (lenHeader) {
    const declared = Number.parseInt(lenHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Файл превышает допустимый размер (${Math.round(maxBytes / (1024 * 1024))} МБ)`);
    }
  }

  if (!resp.body) {
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`Файл превышает допустимый размер (${Math.round(maxBytes / (1024 * 1024))} МБ)`);
    }
    return buf;
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Файл превышает допустимый размер (${Math.round(maxBytes / (1024 * 1024))} МБ)`);
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks, total);
}

export class AdminGitHubPublisher {
  private readonly githubApiBase: string;
  private readonly modrinthApiBase: string;
  private readonly allowedModrinthCdnOrigin: string;

  constructor(
    private readonly secrets: AdminSecretsStore,
    private readonly logger: LauncherLogger,
    opts?: { githubApiBase?: string; modrinthApiBase?: string; allowedModrinthCdnOrigin?: string },
  ) {
    this.githubApiBase = (opts?.githubApiBase || 'https://api.github.com').replace(/\/+$/, '');
    this.modrinthApiBase = (opts?.modrinthApiBase || 'https://api.modrinth.com/v2').replace(/\/+$/, '');
    this.allowedModrinthCdnOrigin = opts?.allowedModrinthCdnOrigin || DEFAULT_MODRINTH_CDN_ORIGIN;
  }

  private requireAuth(): { token: string; owner: string; repo: string } {
    const resolved = this.secrets.getResolved();
    if (!resolved.githubToken) {
      throw new Error('GitHub токен не задан (настройте во вкладке «Подключение»)');
    }
    const [owner, repo] = resolved.githubRepo.split('/');
    if (!owner || !repo) {
      throw new Error('Некорректный формат репозитория (ожидается owner/repo)');
    }
    return { token: resolved.githubToken, owner, repo };
  }

  private async ghJson<T>(
    endpointPath: string,
    init?: RequestInit & { tokenOverride?: string },
  ): Promise<T> {
    const resolved = this.secrets.getResolved();
    const token = init?.tokenOverride ?? resolved.githubToken;
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'SredizemyeLauncherAdmin/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init?.headers as Record<string, string> | undefined),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const resp = await fetch(`${this.githubApiBase}${endpointPath}`, {
      ...init,
      headers,
      signal: init?.signal ?? AbortSignal.timeout(20_000),
    });

    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`GitHub API HTTP ${resp.status}: ${txt.slice(0, 220)}`);
    }
    if (resp.status === 204) return undefined as T;
    return (await resp.json()) as T;
  }

  async testConnection(): Promise<{ ok: boolean; error?: string; repo?: string; canPush?: boolean }> {
    try {
      const { owner, repo } = this.requireAuth();
      const data = await this.ghJson<{
        full_name: string;
        permissions?: { push?: boolean; admin?: boolean };
      }>(`/repos/${owner}/${repo}`);
      const canPush = Boolean(data.permissions?.push || data.permissions?.admin);
      if (!canPush) {
        return {
          ok: false,
          repo: data.full_name,
          canPush: false,
          error: 'Токен видит репозиторий, но без права записи (нужен Contents: Read and write)',
        };
      }
      return { ok: true, repo: data.full_name, canPush: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async getFileContentAtRef(owner: string, repo: string, filePath: string, ref: string): Promise<string> {
    const obj = await this.ghJson<{ content: string; encoding: string }>(
      `/repos/${owner}/${repo}/contents/${filePath}?ref=${encodeURIComponent(ref)}`,
    );
    if (obj.encoding === 'base64') {
      return Buffer.from(obj.content.replace(/\n/g, ''), 'base64').toString('utf8');
    }
    return obj.content;
  }

  private async fetchPackAndMods(requestedProfileId?: string, explicitRef?: string): Promise<{
    owner: string;
    repo: string;
    baseRevisionSha: string;
    doc: PackYamlDocument;
    modsLock: ModsLockDocument;
    activeProfile: PackYamlDocument['profiles'][number];
  }> {
    const resolved = this.secrets.getResolved();
    const [owner, repo] = resolved.githubRepo.split('/');
    if (!owner || !repo) throw new Error('Некорректный GitHub репозиторий');

    const baseRevisionSha =
      explicitRef ||
      (await this.ghJson<{ object: { sha: string } }>(`/repos/${owner}/${repo}/git/ref/heads/main`)).object.sha;

    const [yamlText, lockText] = await Promise.all([
      this.getFileContentAtRef(owner, repo, 'pack/pack.yaml', baseRevisionSha),
      this.getFileContentAtRef(owner, repo, 'pack/mods-lock.json', baseRevisionSha),
    ]);

    const doc = yaml.load(yamlText) as PackYamlDocument;
    const modsLock = JSON.parse(lockText) as ModsLockDocument;
    const targetId = requestedProfileId || doc.activeProfileId;
    const activeProfile = requestedProfileId
      ? doc.profiles.find((p) => p.profileId === requestedProfileId)
      : doc.profiles.find((p) => p.profileId === targetId) ?? doc.profiles[0];

    if (!activeProfile) {
      throw new Error(`Профиль «${targetId}» не найден в pack/pack.yaml`);
    }

    return { owner, repo, baseRevisionSha, doc, modsLock, activeProfile };
  }

  async loadRemotePackState(requestedProfileId?: string): Promise<AdminRemotePackState> {
    try {
      const { owner, repo, baseRevisionSha, doc, modsLock, activeProfile } =
        await this.fetchPackAndMods(requestedProfileId);
      const currentMods = modsLock.profiles[activeProfile.profileId] ?? [];
      const workflows = await this.getWorkflowRunsInternal(owner, repo).catch(() => []);

      return {
        ok: true,
        baseRevisionSha,
        config: {
          profileId: activeProfile.profileId,
          version: activeProfile.version,
          minLauncher: doc.minLauncher,
          displayName: activeProfile.displayName,
          subtitle: activeProfile.subtitle ?? '',
          announcement: activeProfile.announcement ?? '',
          changelog: Array.isArray(activeProfile.changelog) ? activeProfile.changelog.map(String) : [],
          backgroundUrl: activeProfile.backgroundUrl ?? '',
          backgroundVideoUrl: activeProfile.backgroundVideoUrl ?? '',
          wordmarkUrl: activeProfile.wordmarkUrl ?? '',
          serverName: activeProfile.server.name,
          serverHost: activeProfile.server.host,
          serverPort: activeProfile.server.port,
          bluemapUrl: activeProfile.server.bluemapUrl ?? '',
          recommendedRamMb: activeProfile.recommendedRamMb,
          minecraft: activeProfile.minecraft,
          loaderType: activeProfile.loader.type,
          loaderVersion: activeProfile.loader.version,
          modsCount: currentMods.length,
        },
        currentMods,
        workflows,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async getWorkflowRunsInternal(owner: string, repo: string): Promise<AdminWorkflowRunInfo[]> {
    const out: AdminWorkflowRunInfo[] = [];
    for (const wf of ['pack-release.yml', 'launcher-release.yml']) {
      try {
        const res = await this.ghJson<{
          workflow_runs: Array<{
            id: number;
            name: string;
            status: string;
            conclusion: string | null;
            html_url: string;
            created_at: string;
            head_branch: string;
            head_sha: string;
          }>;
        }>(`/repos/${owner}/${repo}/actions/workflows/${wf}/runs?per_page=5`);
        for (const r of res.workflow_runs ?? []) {
          out.push({
            id: r.id,
            name: r.name,
            workflowFile: wf,
            status: r.status,
            conclusion: r.conclusion,
            htmlUrl: r.html_url,
            createdAt: r.created_at,
            headBranch: r.head_branch,
            headSha: r.head_sha,
          });
        }
      } catch {
        // ignore if workflow or permission missing
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getWorkflowRuns(): Promise<AdminWorkflowRunInfo[]> {
    const resolved = this.secrets.getResolved();
    const [owner, repo] = resolved.githubRepo.split('/');
    if (!owner || !repo) return [];
    return this.getWorkflowRunsInternal(owner, repo);
  }

  async planServerModSync(serverMods: AdminServerModEntry[], requestedProfileId?: string): Promise<AdminModSyncPlan> {
    const { modsLock, activeProfile } = await this.fetchPackAndMods(requestedProfileId);
    const currentClientFiles = modsLock.profiles[activeProfile.profileId] ?? [];

    const modrinthBySha1 = await this.lookupModMetadata(serverMods, currentClientFiles);
    const plan = classifyServerMods({
      serverMods, currentClientFiles, modrinthBySha1, profileId: activeProfile.profileId,
    });
    return { ...plan, metadata: modrinthBySha1 };
  }

  async lookupModMetadata(serverMods: AdminServerModEntry[], currentClientFiles: PackFileEntry[]) {
    const sha1Set = new Set<string>();
    for (const m of serverMods) {
      const h = m.sha1?.trim().toLowerCase();
      if (h && SHA1_HEX_RE.test(h)) sha1Set.add(h);
    }
    for (const c of currentClientFiles) {
      if (!c.path.toLowerCase().startsWith('mods/')) continue;
      const h = c.sha1?.trim().toLowerCase();
      if (h && SHA1_HEX_RE.test(h)) sha1Set.add(h);
    }
    const sha1s = Array.from(sha1Set);
    const modrinthBySha1: Record<string, ModrinthVersionLookupEntry> = {};

    if (sha1s.length > 0) {
      const verResp = await fetch(`${this.modrinthApiBase}/version_files`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'SredizemyeLauncherAdmin/1.0',
        },
        body: JSON.stringify({ hashes: sha1s, algorithm: 'sha1' }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!verResp.ok) {
        throw new Error(`Modrinth API HTTP ${verResp.status}`);
      }
      const verMap = (await verResp.json()) as Record<
        string,
        {
          id?: string;
          project_id?: string;
          dependencies?: Array<{ dependency_type?: string; project_id?: string; version_id?: string }>;
          files?: Array<{ url?: string; hashes?: { sha1?: string } }>;
        }
      >;

      const projectIds = new Set<string>();
      for (const [hash, ver] of Object.entries(verMap)) {
        const matchedFile = ver.files?.find((f) => f.hashes?.sha1?.toLowerCase() === hash.toLowerCase());
        if (ver.project_id && matchedFile?.url) {
          projectIds.add(ver.project_id);
          const required = (ver.dependencies ?? [])
            .filter(d => d.dependency_type === 'required' && (d.project_id || d.version_id))
            .map(d => ({ projectId: d.project_id || undefined, versionId: d.version_id || undefined }));
          for (const dep of required) if (dep.projectId) projectIds.add(dep.projectId);
          modrinthBySha1[hash.toLowerCase()] = {
            versionId: ver.id,
            required,
            projectId: ver.project_id,
            url: matchedFile.url,
          };
        }
      }

      if (projectIds.size > 0) {
        const idsParam = encodeURIComponent(JSON.stringify([...projectIds]));
        const projResp = await fetch(`${this.modrinthApiBase}/projects?ids=${idsParam}`, {
          headers: { 'User-Agent': 'SredizemyeLauncherAdmin/1.0' },
          signal: AbortSignal.timeout(20_000),
        });
        if (!projResp.ok) {
          throw new Error(
            `Не удалось получить совместимость модов (Modrinth /projects HTTP ${projResp.status}) — повторите позже.`,
          );
        }
        const projects = (await projResp.json()) as Array<{
          id: string;
          title?: string;
          client_side?: string;
          server_side?: string;
        }>;
        const byId = new Map(projects.map((p) => [p.id, p]));
        for (const entry of Object.values(modrinthBySha1)) {
          const p = byId.get(entry.projectId);
          if (p) {
            entry.title = p.title;
            entry.clientSide = p.client_side;
            entry.serverSide = p.server_side;
          }
          for (const dep of entry.required ?? []) {
            const depProject = dep.projectId && byId.get(dep.projectId);
            if (depProject) {
              dep.title = depProject.title;
              dep.clientSide = depProject.client_side;
              dep.serverSide = depProject.server_side;
            }
          }
        }
      }
    }

    return modrinthBySha1;
  }

  async searchModrinthMods(
    query: string,
    mcVersion: string,
    loaderType: string,
  ): Promise<AdminModrinthModHit[]> {
    const facets = JSON.stringify([
      ['project_type:mod'],
      [`versions:${mcVersion}`],
      [`categories:${loaderType}`],
    ]);
    const url = `${this.modrinthApiBase}/search?query=${encodeURIComponent(query)}&facets=${encodeURIComponent(facets)}&limit=18&index=downloads`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'SredizemyeLauncherAdmin/1.0' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) throw new Error(`Modrinth поиск HTTP ${resp.status}`);
    const body = (await resp.json()) as {
      hits?: Array<{
        project_id: string;
        slug: string;
        title: string;
        description: string;
        author: string;
        icon_url?: string;
        downloads: number;
        client_side?: string;
        server_side?: string;
      }>;
    };
    return (body.hits ?? []).map((h) => ({
      projectId: h.project_id,
      slug: h.slug,
      title: h.title,
      description: h.description,
      author: h.author,
      iconUrl: h.icon_url,
      downloads: h.downloads,
      clientSide: h.client_side,
      serverSide: h.server_side,
    }));
  }

  private async lookupTargetInventory(
    entries: Array<{ label: string; sha1?: string }>,
  ): Promise<{
    byProjectId: Map<string, { versionId: string; labels: string[] }>;
    versionIds: Set<string>;
  }> {
    const byProjectId = new Map<string, { versionId: string; labels: string[] }>();
    const versionIds = new Set<string>();
    const labelsByHash = new Map<string, string[]>();
    for (const ent of entries) {
      const h = ent.sha1?.trim().toLowerCase();
      if (!h || !/^[a-f0-9]{40}$/.test(h)) continue;
      const arr = labelsByHash.get(h) ?? [];
      arr.push(ent.label);
      labelsByHash.set(h, arr);
    }
    const cleanSha1s = Array.from(labelsByHash.keys());
    if (cleanSha1s.length === 0) {
      return { byProjectId, versionIds };
    }

    const checkResp = await fetch(`${this.modrinthApiBase}/version_files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'SredizemyeLauncherAdmin/1.0' },
      body: JSON.stringify({ hashes: cleanSha1s, algorithm: 'sha1' }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!checkResp.ok) {
      throw new Error(`Не удалось проверить установленные моды на Modrinth (HTTP ${checkResp.status})`);
    }
    const verMap = (await checkResp.json()) as Record<
      string,
      { id?: string; project_id?: string }
    >;
    for (const [hash, v] of Object.entries(verMap)) {
      if (v.id) versionIds.add(v.id);
      if (v.project_id) {
        const labels = labelsByHash.get(hash.toLowerCase()) ?? [];
        const prev = byProjectId.get(v.project_id);
        if (prev) {
          prev.labels.push(...labels);
        } else {
          byProjectId.set(v.project_id, { versionId: v.id ?? '', labels: [...labels] });
        }
      }
    }
    return { byProjectId, versionIds };
  }

  async downloadModrinthModJar(params: {
    projectId: string;
    mcVersion: string;
    loaderType: string;
    serverMods: AdminServerModEntry[];
    clientEntries: PackFileEntry[];
  }): Promise<{
    data: Buffer;
    filename: string;
    size: number;
    sha1: string;
    sha256: string;
    url: string;
    clientSide: string;
  }> {
    const { projectId, mcVersion, loaderType, serverMods, clientEntries } = params;
    const projResp = await fetch(`${this.modrinthApiBase}/project/${encodeURIComponent(projectId)}`, {
      headers: { 'User-Agent': 'SredizemyeLauncherAdmin/1.0' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!projResp.ok) {
      throw new Error(`Modrinth проект HTTP ${projResp.status}`);
    }
    const projectMeta = (await projResp.json()) as {
      title?: string;
      project_type?: string;
      server_side?: string;
      client_side?: string;
    };
    const projectTitle = projectMeta.title || projectId;
    if (projectMeta.project_type && projectMeta.project_type !== 'mod') {
      throw new Error(
        `Проект «${projectTitle}» имеет тип ${projectMeta.project_type}, а не mod.`,
      );
    }
    if (projectMeta.server_side === 'unsupported') {
      throw new Error(
        `Мод «${projectTitle}» работает только на клиенте (server_side: unsupported) — его нельзя ставить на сервер.`,
      );
    }

    const verUrl = `${this.modrinthApiBase}/project/${encodeURIComponent(projectId)}/version?game_versions=${encodeURIComponent(JSON.stringify([mcVersion]))}&loaders=${encodeURIComponent(JSON.stringify([loaderType]))}`;
    const resp = await fetch(verUrl, {
      headers: { 'User-Agent': 'SredizemyeLauncherAdmin/1.0' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) throw new Error(`Modrinth версий HTTP ${resp.status}`);
    const versions = (await resp.json()) as Array<{
      id?: string;
      version_number?: string;
      version_type?: string;
      dependencies?: Array<{
        project_id?: string | null;
        version_id?: string | null;
        dependency_type?: string;
      }>;
      files?: Array<{
        url: string;
        filename: string;
        primary?: boolean;
        size: number;
        hashes?: { sha1?: string; sha512?: string };
      }>;
    }>;
    const rankVer = (t?: string): number => (t === 'release' ? 0 : t === 'beta' ? 1 : t === 'alpha' ? 2 : 0);
    const rankedVersions = versions
      .map((v, idx) => ({ v, idx, r: rankVer(v.version_type) }))
      .sort((a, b) => (a.r !== b.r ? a.r - b.r : a.idx - b.idx));
    const firstVer = rankedVersions[0]?.v;
    if (!firstVer) {
      throw new Error(`Не найдена совместимая версия для MC ${mcVersion} (${loaderType})`);
    }

    const [serverInv, clientInv] = await Promise.all([
      this.lookupTargetInventory(serverMods.map((m) => ({ label: m.filename, sha1: m.sha1 }))),
      projectMeta.client_side === 'required'
        ? this.lookupTargetInventory(clientEntries.map((c) => ({ label: path.posix.basename(c.path), sha1: c.sha1 })))
        : Promise.resolve({ byProjectId: new Map(), versionIds: new Set<string>() }),
    ]);

    const existingOnServer = serverInv.byProjectId.get(projectId);
    if (existingOnServer) {
      throw new Error(
        `Мод «${projectTitle}» уже установлен на сервере (${existingOnServer.labels.join(', ')}). Сначала отключите старую версию в списке модов сервера.`,
      );
    }
    if (projectMeta.client_side === 'required') {
      const existingOnClient = clientInv.byProjectId.get(projectId);
      if (existingOnClient) {
        throw new Error(
          `Мод «${projectTitle}» уже есть в клиентской сборке (${existingOnClient.labels.join(', ')}). Сначала обновите/удалите старую версию через сверку сборки.`,
        );
      }
    }

    // Resolve & verify ALL required dependencies (including version-pinned dependencies!) per target
    const rawRequiredDeps = (firstVer.dependencies ?? []).filter(
      (d) => d.dependency_type === 'required' && (d.project_id || d.version_id),
    );
    const resolvedDeps: Array<{ projectId: string; versionId?: string; versionNumber?: string }> = [];
    for (const dep of rawRequiredDeps) {
      let depProjectId = dep.project_id ?? undefined;
      let depVersionNumber: string | undefined;
      if (dep.version_id && !depProjectId) {
        try {
          const depVerResp = await fetch(`${this.modrinthApiBase}/version/${encodeURIComponent(dep.version_id)}`, {
            headers: { 'User-Agent': 'SredizemyeLauncherAdmin/1.0' },
            signal: AbortSignal.timeout(12_000),
          });
          if (depVerResp.ok) {
            const depVerObj = (await depVerResp.json()) as { project_id?: string; version_number?: string };
            depProjectId = depVerObj.project_id;
            depVersionNumber = depVerObj.version_number;
          }
        } catch {
          // keep unresolved
        }
      }
      resolvedDeps.push({
        projectId: depProjectId || dep.version_id || 'unknown',
        versionId: dep.version_id ?? undefined,
        versionNumber: depVersionNumber,
      });
    }

    const depMetaById = new Map<string, { title?: string; clientSide?: string }>();
    const depProjIds = Array.from(new Set(resolvedDeps.map((d) => d.projectId).filter((id) => id && id !== 'unknown')));
    if (depProjIds.length > 0) {
      try {
        const depResp = await fetch(
          `${this.modrinthApiBase}/projects?ids=${encodeURIComponent(JSON.stringify(depProjIds))}`,
          { headers: { 'User-Agent': 'SredizemyeLauncherAdmin/1.0' }, signal: AbortSignal.timeout(12_000) },
        );
        if (depResp.ok) {
          const depProjects = (await depResp.json()) as Array<{ id: string; title?: string; client_side?: string }>;
          for (const dp of depProjects) {
            depMetaById.set(dp.id, { title: dp.title, clientSide: dp.client_side });
          }
        }
      } catch {
        // fallback to IDs
      }
    }

    const missingDescriptions: string[] = [];
    for (const dep of resolvedDeps) {
      const srvOk = dep.versionId
        ? serverInv.versionIds.has(dep.versionId)
        : serverInv.byProjectId.has(dep.projectId);
      const depMeta = depMetaById.get(dep.projectId);
      const needClientCheck = projectMeta.client_side === 'required' && depMeta?.clientSide !== 'unsupported';
      const cliOk = !needClientCheck
        ? true
        : dep.versionId
          ? clientInv.versionIds.has(dep.versionId)
          : clientInv.byProjectId.has(dep.projectId);

      if (!srvOk || !cliOk) {
        const where: string[] = [];
        if (!srvOk) where.push('сервер');
        if (!cliOk) where.push('клиент');
        const label = depMeta?.title || dep.projectId;
        const verNote = dep.versionId ? ` [версия ${dep.versionNumber || dep.versionId}]` : '';
        missingDescriptions.push(`${label}${verNote} (${where.join(' + ')})`);
      }
    }
    if (missingDescriptions.length > 0) {
      throw new Error(
        `Моду требуются обязательные зависимости: ${missingDescriptions.join(', ')}. Установите или обновите их сначала.`,
      );
    }

    const jarFiles = (firstVer.files ?? []).filter(
      (f) => typeof f.filename === 'string' && f.filename.toLowerCase().endsWith('.jar'),
    );
    const file = jarFiles.find((f) => f.primary) ?? jarFiles[0];
    if (!file?.url || !file.filename) {
      throw new Error(`Не найден .jar файл для MC ${mcVersion} (${loaderType})`);
    }
    if (!Number.isInteger(file.size) || file.size <= 0 || file.size > MAX_MOD_BYTES) {
      throw new Error('Размер мода должен быть от 1 Б до 80 МБ');
    }

    validateModrinthDownloadUrl(file.url, this.allowedModrinthCdnOrigin);
    const expectedSha512 =
      typeof file.hashes?.sha512 === 'string' && SHA512_HEX_RE.test(file.hashes.sha512)
        ? file.hashes.sha512.toLowerCase()
        : undefined;
    const expectedSha1 =
      typeof file.hashes?.sha1 === 'string' && SHA1_HEX_RE.test(file.hashes.sha1)
        ? file.hashes.sha1.toLowerCase()
        : undefined;
    if (!expectedSha512 && !expectedSha1) {
      throw new Error('Modrinth не предоставил контрольную сумму (SHA-512/SHA-1) для мода');
    }

    const safeName = path.basename(file.filename);
    validateSafeRelativePath(safeName);
    if (!safeName.toLowerCase().endsWith('.jar')) {
      throw new Error(`Недопустимое имя файла мода: ${safeName}`);
    }

    // Enforce pinned CDN origin across redirect hops
    let currentUrl = file.url;
    let dlResp: Response;
    let hops = 0;
    while (true) {
      dlResp = await fetch(currentUrl, {
        redirect: 'manual',
        signal: AbortSignal.timeout(60_000),
      });
      if (dlResp.status >= 300 && dlResp.status < 400) {
        const loc = dlResp.headers.get('location');
        if (!loc || ++hops > 5) {
          throw new Error('Слишком много перенаправлений при загрузке мода с Modrinth CDN');
        }
        const nextUrl = new URL(loc, currentUrl).toString();
        validateModrinthDownloadUrl(nextUrl, this.allowedModrinthCdnOrigin);
        currentUrl = nextUrl;
        continue;
      }
      break;
    }
    if (!dlResp.ok) throw new Error(`Ошибка загрузки мода с Modrinth CDN: HTTP ${dlResp.status}`);
    const data = await readBoundedResponseBuffer(dlResp, MAX_MOD_BYTES);
    const actualSha1 = crypto.createHash('sha1').update(data).digest('hex');
    if (expectedSha512) {
      const actual512 = crypto.createHash('sha512').update(data).digest('hex');
      if (actual512 !== expectedSha512) {
        throw new Error('Контрольная сумма SHA-512 мода с Modrinth не совпала');
      }
    }
    if (expectedSha1 && actualSha1 !== expectedSha1) {
      throw new Error('Контрольная сумма SHA-1 мода с Modrinth не совпала');
    }

    return {
      data,
      filename: safeName,
      size: data.length,
      sha1: actualSha1,
      sha256: crypto.createHash('sha256').update(data).digest('hex'),
      url: file.url,
      clientSide: projectMeta.client_side ?? 'optional',
    };
  }

  async uploadCustomAssetToRelease(absFilePath: string, filename: string): Promise<string> {
    const stat = fs.statSync(absFilePath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_MOD_BYTES) {
      throw new Error('Размер загружаемого .jar должен быть от 1 Б до 80 МБ');
    }
    const data = fs.readFileSync(absFilePath);
    return this.uploadCustomAssetBufferToRelease(data, filename);
  }

  async uploadCustomAssetBufferToRelease(data: Buffer, filename: string): Promise<string> {
    const { token, owner, repo } = this.requireAuth();
    if (data.length <= 0 || data.length > MAX_MOD_BYTES) {
      throw new Error('Размер загружаемого .jar должен быть от 1 Б до 80 МБ');
    }

    const safeName = path.basename(filename);
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    // Content-addressed asset name so previously signed manifests NEVER break
    const immutableAssetName = `${sha256.slice(0, 12)}-${safeName}`;

    let release: {
      id: number;
      upload_url: string;
      assets?: Array<{ id: number; name: string; browser_download_url: string }>;
    };
    try {
      release = await this.ghJson(`/repos/${owner}/${repo}/releases/tags/pack-assets`);
    } catch {
      release = await this.ghJson(`/repos/${owner}/${repo}/releases`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tag_name: 'pack-assets',
          name: 'Custom Mod Assets',
          body: 'Неизменяемое хранилище кастомных модов для сборки Средиземье.',
          draft: false,
          prerelease: true,
          make_latest: 'false',
        }),
      });
    }

    let existing = release.assets?.find((a) => a.name === immutableAssetName);
    if (!existing && (release.assets?.length ?? 0) >= 30) {
      for (let page = 1; page <= 20; page++) {
        const pageAssets = await this.ghJson<Array<{ id: number; name: string; browser_download_url: string }>>(
          `/repos/${owner}/${repo}/releases/${release.id}/assets?per_page=100&page=${page}`,
        ).catch(() => []);
        existing = pageAssets.find((a) => a.name === immutableAssetName);
        if (existing || pageAssets.length < 100) break;
      }
    }
    if (existing?.browser_download_url) {
      return existing.browser_download_url;
    }

    const uploadBase = release.upload_url.replace(/\{.*$/, '');
    const uploadResp = await fetch(`${uploadBase}?name=${encodeURIComponent(immutableAssetName)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/java-archive',
        'Content-Length': String(data.length),
        'User-Agent': 'SredizemyeLauncherAdmin/1.0',
      },
      body: new Uint8Array(data),
      signal: AbortSignal.timeout(120_000),
    });
    if (!uploadResp.ok) {
      const errTxt = await uploadResp.text().catch(() => '');
      throw new Error(`Не удалось загрузить ${safeName} в GitHub Release: HTTP ${uploadResp.status} ${errTxt.slice(0, 150)}`);
    }
    const asset = (await uploadResp.json()) as { browser_download_url: string };
    return asset.browser_download_url;
  }

  private async stageBrandingAsset(
    pagesBase: string,
    localPath: string,
    slugPrefix: string,
    allowedExts: Set<string>,
    blobsToCreate: Array<{ repoPath: string; contentBase64: string }>,
  ): Promise<string> {
    if (!fs.existsSync(localPath)) {
      throw new Error(`Выбранный файл не найден: ${localPath}`);
    }
    const stat = fs.statSync(localPath);
    if (stat.size <= 0 || stat.size > 15 * 1024 * 1024) {
      throw new Error('Размер файла оформления должен быть от 1 Б до 15 МБ');
    }
    const ext = path.extname(localPath).toLowerCase();
    if (!allowedExts.has(ext)) {
      throw new Error(`Неподдерживаемое расширение файла оформления: ${ext}`);
    }
    const filename = `${slugPrefix}-${Date.now()}${ext}`;
    const repoPath = `pack/branding/${filename}`;
    const contentBase64 = fs.readFileSync(localPath).toString('base64');
    blobsToCreate.push({ repoPath, contentBase64 });
    return `${pagesBase}/branding/${filename}`;
  }

  async publishChanges(
    req: AdminPublishRequest & {
      resolvedBackgroundFilePath?: string | null;
      resolvedBackgroundVideoFilePath?: string | null;
      resolvedWordmarkFilePath?: string | null;
    },
  ): Promise<AdminPublishResult> {
    try {
      const { owner, repo } = this.requireAuth();
      const refObj = await this.ghJson<{ object: { sha: string } }>(`/repos/${owner}/${repo}/git/ref/heads/main`);
      const liveHeadSha = refObj.object.sha;

      if (req.expectedBaseSha && req.expectedBaseSha !== liveHeadSha) {
        return {
          ok: false,
          error: 'В репозитории уже опубликованы более свежие изменения. Обновите данные вкладки перед повторной публикацией.',
        };
      }

      const { doc, modsLock, activeProfile } = await this.fetchPackAndMods(req.profileId, liveHeadSha);
      const pagesBase = (doc.feedBaseUrls?.[0] || `https://${owner}.github.io/${repo}`).replace(/\/+$/, '');
      const blobsToCreate: Array<{ repoPath: string; contentBase64: string }> = [];

      const validateOptionalHttpUrl = (raw: string, label: string): string => {
        const trimmed = raw.trim();
        if (!trimmed) return '';
        let parsed: URL;
        try {
          parsed = new URL(trimmed);
        } catch {
          throw new Error(`Некорректный URL для ${label}: ${trimmed}`);
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new Error(`URL для ${label} должен использовать http:// или https://`);
        }
        return trimmed;
      };

      if (req.minLauncher !== undefined) {
        const minL = req.minLauncher.trim();
        if (!semver.valid(minL)) {
          throw new Error(`Некорректная SemVer-версия minLauncher: ${minL}`);
        }
        doc.minLauncher = minL;
      }
      if (req.version !== undefined && req.version.trim()) activeProfile.version = req.version.trim();
      if (req.displayName !== undefined && req.displayName.trim()) activeProfile.displayName = req.displayName.trim();
      if (req.subtitle !== undefined) activeProfile.subtitle = req.subtitle.trim();
      if (req.announcement !== undefined) activeProfile.announcement = req.announcement.trim();
      if (req.changelog !== undefined) {
        activeProfile.changelog = req.changelog.map((l) => l.trim()).filter(Boolean);
      }
      if (req.recommendedRamMb !== undefined && Number.isFinite(req.recommendedRamMb)) {
        activeProfile.recommendedRamMb = Math.max(2048, Math.min(32768, Math.round(req.recommendedRamMb)));
      }
      if (req.serverName !== undefined && req.serverName.trim()) activeProfile.server.name = req.serverName.trim();
      if (req.serverHost !== undefined && req.serverHost.trim()) activeProfile.server.host = req.serverHost.trim();
      if (req.serverPort !== undefined && Number.isFinite(req.serverPort)) {
        activeProfile.server.port = Math.max(1, Math.min(65535, Math.round(req.serverPort)));
      }
      if (req.bluemapUrl !== undefined) {
        activeProfile.server.bluemapUrl = validateOptionalHttpUrl(req.bluemapUrl, 'bluemapUrl') || undefined;
      }

      if (req.resolvedBackgroundFilePath) {
        activeProfile.backgroundUrl = await this.stageBrandingAsset(
          pagesBase,
          req.resolvedBackgroundFilePath,
          'bg',
          new Set(['.png', '.jpg', '.jpeg', '.webp']),
          blobsToCreate,
        );
      } else if (req.backgroundUrl !== undefined) {
        activeProfile.backgroundUrl = validateOptionalHttpUrl(req.backgroundUrl, 'backgroundUrl');
      }

      if (req.resolvedBackgroundVideoFilePath) {
        activeProfile.backgroundVideoUrl = await this.stageBrandingAsset(
          pagesBase,
          req.resolvedBackgroundVideoFilePath,
          'bg-loop',
          new Set(['.webm', '.mp4', '.ogv']),
          blobsToCreate,
        );
      } else if (req.backgroundVideoUrl !== undefined) {
        activeProfile.backgroundVideoUrl = validateOptionalHttpUrl(req.backgroundVideoUrl, 'backgroundVideoUrl');
      }

      if (req.resolvedWordmarkFilePath) {
        activeProfile.wordmarkUrl = await this.stageBrandingAsset(
          pagesBase,
          req.resolvedWordmarkFilePath,
          'wordmark',
          new Set(['.png', '.webp']),
          blobsToCreate,
        );
      } else if (req.wordmarkUrl !== undefined) {
        activeProfile.wordmarkUrl = validateOptionalHttpUrl(req.wordmarkUrl, 'wordmarkUrl');
      }

      const nextYamlText = yaml.dump(doc, { lineWidth: 120, noRefs: true });
      blobsToCreate.push({
        repoPath: 'pack/pack.yaml',
        contentBase64: Buffer.from(nextYamlText, 'utf8').toString('base64'),
      });

      if (req.updatedMods) {
        if (!Array.isArray(req.updatedMods)) {
          throw new Error('updatedMods должен быть массивом');
        }
        const seenPaths = new Set<string>();
        for (const entry of req.updatedMods) {
          validateSafeRelativePath(entry.path);
          const low = entry.path.toLowerCase();
          if (seenPaths.has(low)) {
            throw new Error(`Дублирующийся путь в updatedMods: ${entry.path}`);
          }
          seenPaths.add(low);
          if (isUserPreservedPath(entry.path)) {
            throw new Error(`updatedMods затрагивает защищённый пользовательский путь: ${entry.path}`);
          }
          if (entry.policy !== 'managed' && entry.policy !== 'seed-once') {
            throw new Error(`Некорректная политика для ${entry.path}`);
          }
          if (!SHA256_HEX_RE.test(entry.sha256 ?? '')) {
            throw new Error(`Некорректный SHA-256 для ${entry.path}`);
          }
          if (!Number.isInteger(entry.size) || entry.size < 0) {
            throw new Error(`Некорректный размер для ${entry.path}`);
          }
          if (!Array.isArray(entry.urls) || entry.urls.length === 0) {
            throw new Error(`Отсутствуют URL для ${entry.path}`);
          }
          for (const u of entry.urls) {
            validateOptionalHttpUrl(u, entry.path);
          }
        }
        modsLock.generatedAt = new Date().toISOString();
        modsLock.profiles[activeProfile.profileId] = req.updatedMods;
        const nextLockText = JSON.stringify(modsLock, null, 2) + '\n';
        blobsToCreate.push({
          repoPath: 'pack/mods-lock.json',
          contentBase64: Buffer.from(nextLockText, 'utf8').toString('base64'),
        });
      }

      const parentCommit = await this.ghJson<{ tree: { sha: string } }>(`/repos/${owner}/${repo}/git/commits/${liveHeadSha}`);

      const treeEntries: Array<{ path: string; mode: string; type: string; sha: string }> = [];
      for (const item of blobsToCreate) {
        const blob = await this.ghJson<{ sha: string }>(`/repos/${owner}/${repo}/git/blobs`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: item.contentBase64, encoding: 'base64' }),
        });
        treeEntries.push({ path: item.repoPath, mode: '100644', type: 'blob', sha: blob.sha });
      }

      const tree = await this.ghJson<{ sha: string }>(`/repos/${owner}/${repo}/git/trees`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_tree: parentCommit.tree.sha, tree: treeEntries }),
      });

      const commitMsg = req.commitMessage?.trim() || `admin: update ${activeProfile.displayName} v${activeProfile.version}`;
      const newCommit = await this.ghJson<{ sha: string; html_url: string }>(`/repos/${owner}/${repo}/git/commits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: commitMsg,
          tree: tree.sha,
          parents: [liveHeadSha],
        }),
      });

      await this.ghJson(`/repos/${owner}/${repo}/git/refs/heads/main`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sha: newCommit.sha, force: false }),
      });

      this.logger.info('admin', `Изменения сборки опубликованы в GitHub (${newCommit.sha.slice(0, 7)})`);
      const finalModsCount = req.updatedMods ? req.updatedMods.length : (modsLock.profiles[activeProfile.profileId]?.length ?? 0);

      return {
        ok: true,
        commitSha: newCommit.sha,
        commitUrl: newCommit.html_url || `https://github.com/${owner}/${repo}/commit/${newCommit.sha}`,
        actionsUrl: `https://github.com/${owner}/${repo}/actions`,
        publishedConfig: {
          profileId: activeProfile.profileId,
          version: activeProfile.version,
          minLauncher: doc.minLauncher,
          displayName: activeProfile.displayName,
          subtitle: activeProfile.subtitle ?? '',
          announcement: activeProfile.announcement ?? '',
          changelog: activeProfile.changelog ?? [],
          backgroundUrl: activeProfile.backgroundUrl ?? '',
          backgroundVideoUrl: activeProfile.backgroundVideoUrl ?? '',
          wordmarkUrl: activeProfile.wordmarkUrl ?? '',
          serverName: activeProfile.server.name,
          serverHost: activeProfile.server.host,
          serverPort: activeProfile.server.port,
          bluemapUrl: activeProfile.server.bluemapUrl ?? '',
          recommendedRamMb: activeProfile.recommendedRamMb,
          minecraft: activeProfile.minecraft,
          loaderType: activeProfile.loader.type,
          loaderVersion: activeProfile.loader.version,
          modsCount: finalModsCount,
        },
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
