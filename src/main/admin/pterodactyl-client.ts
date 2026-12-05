import type { AdminPterodactylBackup, AdminPterodactylResources } from '../../shared/types';
import type { AdminSecretsStore } from './admin-secrets';

export class PterodactylClient {
  constructor(private readonly secrets: AdminSecretsStore) {}

  private resolveConfig(): { baseUrl: string; serverId: string; apiKey: string } {
    const resolved = this.secrets.getResolved();
    if (!resolved.pterodactylApiKey) {
      throw new Error('Pterodactyl API-ключ не настроен');
    }
    const parsed = new URL(resolved.pterodactylUrl);
    if (parsed.protocol !== 'https:') {
      throw new Error('URL панели Pterodactyl должен использовать HTTPS');
    }
    if (!/^[A-Za-z0-9_-]{4,32}$/.test(resolved.pterodactylServerId)) {
      throw new Error('Некорректный ID сервера Pterodactyl');
    }
    return {
      baseUrl: resolved.pterodactylUrl.replace(/\/+$/, ''),
      serverId: resolved.pterodactylServerId,
      apiKey: resolved.pterodactylApiKey,
    };
  }

  private async requestJson<T>(endpoint: string, init?: RequestInit): Promise<T> {
    const { baseUrl, serverId, apiKey } = this.resolveConfig();
    const resp = await fetch(`${baseUrl}/api/client/servers/${serverId}${endpoint}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'Application/vnd.pterodactyl.v1+json',
        'Content-Type': 'application/json',
        ...(init?.headers as Record<string, string> | undefined),
      },
      signal: init?.signal ?? AbortSignal.timeout(15_000),
    });

    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`Pterodactyl API HTTP ${resp.status}: ${txt.slice(0, 180)}`);
    }
    if (resp.status === 204) return undefined as T;
    return (await resp.json()) as T;
  }

  async getResources(): Promise<AdminPterodactylResources> {
    const res = await this.requestJson<{
      attributes: {
        current_state: string;
        resources: {
          memory_bytes: number;
          cpu_absolute: number;
          disk_bytes: number;
          uptime: number;
        };
      };
    }>('/resources');
    const attr = res.attributes;
    return {
      state: attr.current_state,
      cpuPercent: attr.resources.cpu_absolute,
      memoryBytes: attr.resources.memory_bytes,
      diskBytes: attr.resources.disk_bytes,
      uptimeMs: attr.resources.uptime,
    };
  }

  async sendPower(signal: 'start' | 'restart' | 'stop' | 'kill'): Promise<void> {
    await this.requestJson('/power', {
      method: 'POST',
      body: JSON.stringify({ signal }),
    });
  }

  async listBackups(): Promise<AdminPterodactylBackup[]> {
    const res = await this.requestJson<{
      data: Array<{
        attributes: {
          uuid: string;
          name: string;
          bytes: number;
          is_successful: boolean;
          created_at: string;
        };
      }>;
    }>('/backups?per_page=10');
    return (res.data ?? []).map((item) => ({
      uuid: item.attributes.uuid,
      name: item.attributes.name,
      bytes: item.attributes.bytes,
      isSuccessful: item.attributes.is_successful,
      createdAt: item.attributes.created_at,
    }));
  }

  async createBackup(name?: string): Promise<AdminPterodactylBackup> {
    const res = await this.requestJson<{
      attributes: {
        uuid: string;
        name: string;
        bytes: number;
        is_successful: boolean;
        created_at: string;
      };
    }>('/backups', {
      method: 'POST',
      body: JSON.stringify(name?.trim() ? { name: name.trim() } : {}),
    });
    return {
      uuid: res.attributes.uuid,
      name: res.attributes.name,
      bytes: res.attributes.bytes,
      isSuccessful: res.attributes.is_successful,
      createdAt: res.attributes.created_at,
    };
  }
}
