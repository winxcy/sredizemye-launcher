import fs from 'fs';
import path from 'path';
import type { AdminSecretsPatch, AdminSecretsStatus } from '../../shared/types';
import type { SecretCipher } from '../auth/token-store';
import { renameSyncWithRetry } from '../sync/mirror-net';
import type { LauncherLogger } from '../logger';

export interface ResolvedAdminSecrets {
  githubToken: string | null;
  githubRepo: string;
  pterodactylApiKey: string | null;
  pterodactylUrl: string;
  pterodactylServerId: string;
}

const DEFAULT_GITHUB_REPO = 'winxcy/sredizemye-launcher';
const DEFAULT_PTERO_URL = 'https://panel.incloudgame.ru';
const DEFAULT_PTERO_SERVER_ID = '25717f29';

function extractOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin.toLowerCase();
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

export class AdminSecretsStore {
  private readonly filePath: string;
  private persisted = false;
  private persistenceWarning: string | null = null;
  private memorySecrets: ResolvedAdminSecrets = {
    githubToken: null,
    githubRepo: DEFAULT_GITHUB_REPO,
    pterodactylApiKey: null,
    pterodactylUrl: DEFAULT_PTERO_URL,
    pterodactylServerId: DEFAULT_PTERO_SERVER_ID,
  };

  constructor(
    stateDir: string,
    private readonly cipher: SecretCipher,
    private readonly logger?: LauncherLogger,
  ) {
    fs.mkdirSync(stateDir, { recursive: true });
    this.filePath = path.join(stateDir, 'admin-secrets.enc');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.filePath)) return;
    if (!this.cipher.isAvailable()) {
      this.persisted = false;
      this.persistenceWarning = 'Системное шифрование (Keychain/DPAPI) недоступно — сохранённые ключи не могут быть расшифрованы.';
      return;
    }
    try {
      const blob = fs.readFileSync(this.filePath);
      const parsed = JSON.parse(this.cipher.decrypt(blob)) as Partial<ResolvedAdminSecrets>;
      this.memorySecrets = {
        githubToken: typeof parsed.githubToken === 'string' && parsed.githubToken.trim() ? parsed.githubToken.trim() : null,
        githubRepo: typeof parsed.githubRepo === 'string' && parsed.githubRepo.trim() ? parsed.githubRepo.trim() : DEFAULT_GITHUB_REPO,
        pterodactylApiKey:
          typeof parsed.pterodactylApiKey === 'string' && parsed.pterodactylApiKey.trim()
            ? parsed.pterodactylApiKey.trim()
            : null,
        pterodactylUrl:
          typeof parsed.pterodactylUrl === 'string' && parsed.pterodactylUrl.trim()
            ? parsed.pterodactylUrl.trim().replace(/\/+$/, '')
            : DEFAULT_PTERO_URL,
        pterodactylServerId:
          typeof parsed.pterodactylServerId === 'string' && parsed.pterodactylServerId.trim()
            ? parsed.pterodactylServerId.trim()
            : DEFAULT_PTERO_SERVER_ID,
      };
      this.persisted = true;
      this.persistenceWarning = null;
      this.registerWithLogger();
    } catch {
      this.persisted = false;
      this.persistenceWarning = 'Не удалось расшифровать admin-secrets.enc';
    }
  }

  private registerWithLogger(): void {
    this.logger?.setSecret('admin:githubToken', this.memorySecrets.githubToken);
    this.logger?.setSecret('admin:pterodactylApiKey', this.memorySecrets.pterodactylApiKey);
  }

  getResolved(): ResolvedAdminSecrets {
    return { ...this.memorySecrets };
  }

  getStatus(): AdminSecretsStatus {
    return {
      hasGithubToken: Boolean(this.memorySecrets.githubToken),
      githubRepo: this.memorySecrets.githubRepo,
      hasPterodactylKey: Boolean(this.memorySecrets.pterodactylApiKey),
      pterodactylUrl: this.memorySecrets.pterodactylUrl,
      pterodactylServerId: this.memorySecrets.pterodactylServerId,
      cipherAvailable: this.cipher.isAvailable(),
      persisted: this.persisted,
      persistenceWarning: this.persistenceWarning,
    };
  }

  update(patch: AdminSecretsPatch): AdminSecretsStatus {
    const next: ResolvedAdminSecrets = { ...this.memorySecrets };
    const prevPteroOrigin = extractOrigin(this.memorySecrets.pterodactylUrl);

    if (patch.githubRepo !== undefined) {
      const repo = patch.githubRepo.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
      if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
        throw new Error('Неверный формат GitHub-репозитория (ожидается owner/repo)');
      }
      next.githubRepo = repo;
    }

    if (patch.pterodactylUrl !== undefined) {
      const rawUrl = patch.pterodactylUrl.trim().replace(/\/+$/, '');
      if (!rawUrl) {
        throw new Error('URL панели Pterodactyl не может быть пустым');
      }
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUrl);
      } catch {
        throw new Error('Некорректный URL панели Pterodactyl');
      }
      if (parsedUrl.protocol !== 'https:') {
        throw new Error('URL панели Pterodactyl должен использовать протокол https://');
      }
      next.pterodactylUrl = `${parsedUrl.origin}${parsedUrl.pathname === '/' ? '' : parsedUrl.pathname}`;
    }

    if (patch.pterodactylServerId !== undefined) {
      const sid = patch.pterodactylServerId.trim();
      if (!sid || !/^[A-Za-z0-9_-]{4,32}$/.test(sid)) {
        throw new Error('Некорректный ID сервера Pterodactyl (допустимы 4–32 символа: латиница, цифры, - и _)');
      }
      next.pterodactylServerId = sid;
    }

    if (patch.githubToken !== undefined) {
      next.githubToken = patch.githubToken && patch.githubToken.trim() ? patch.githubToken.trim() : null;
    }

    const nextPteroOrigin = extractOrigin(next.pterodactylUrl);
    if (patch.pterodactylApiKey !== undefined) {
      next.pterodactylApiKey =
        patch.pterodactylApiKey && patch.pterodactylApiKey.trim() ? patch.pterodactylApiKey.trim() : null;
    } else if (nextPteroOrigin !== prevPteroOrigin) {
      // Bind API keys strictly to their panel origin: changing URL requires entering a new key
      next.pterodactylApiKey = null;
    }

    this.memorySecrets = next;
    this.registerWithLogger();

    if (this.cipher.isAvailable()) {
      const tmp = `${this.filePath}.tmp-${process.pid}`;
      try {
        const encrypted = this.cipher.encrypt(JSON.stringify(next));
        fs.writeFileSync(tmp, encrypted, { mode: 0o600 });
        renameSyncWithRetry(tmp, this.filePath);
        this.persisted = true;
        this.persistenceWarning = null;
      } catch (err) {
        // Leave any previously saved file intact! Only clean up the failed temp file.
        try {
          if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
        } catch {
          // ignore
        }
        this.persisted = false;
        this.persistenceWarning = `Не удалось сохранить ключи на диск (активны только до перезапуска): ${
          err instanceof Error ? err.message : String(err)
        }`;
      }
    } else {
      this.persisted = false;
      this.persistenceWarning =
        'Системное шифрование (Keychain/DPAPI) недоступно — ключи хранятся только в оперативной памяти.';
    }

    return this.getStatus();
  }
}
