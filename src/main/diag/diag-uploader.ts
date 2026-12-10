import zlib from 'zlib';
import type { DiagReportPayload, DiagSubmitResult } from '../../shared/types';
import type { ElyAuthService } from '../auth/ely-yggdrasil';
import type { LauncherLogger } from '../logger';

const MAX_UPLOAD_COMPRESSED_BYTES = 950 * 1024; // Leave margin below 1 MiB server cap

export function deriveDiagBaseUrl(bluemapUrl?: string): string | null {
  const raw = (bluemapUrl || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const basePath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.protocol}//${parsed.host}${basePath}`;
  } catch {
    return null;
  }
}

function buildBoundedGzipPayload(report: DiagReportPayload): Buffer {
  let gz = zlib.gzipSync(Buffer.from(JSON.stringify(report), 'utf8'), { level: 6 });
  if (gz.length <= MAX_UPLOAD_COMPRESSED_BYTES) {
    return gz;
  }

  // Progressively trim verbose log tails if an unusually repetitive/incompressible log exceeded cap
  const trimmed: DiagReportPayload = {
    ...report,
    logs: {
      ...report.logs,
      mcLatestTail: report.logs.mcLatestTail.slice(-25_000),
      launcherTail: report.logs.launcherTail.slice(-10_000),
    },
    crash: {
      ...report.crash,
      crashReportText: report.crash.crashReportText?.slice(0, 16_000),
      hsErrText: report.crash.hsErrText?.slice(0, 8_000),
    },
  };
  gz = zlib.gzipSync(Buffer.from(JSON.stringify(trimmed), 'utf8'), { level: 9 });
  if (gz.length > MAX_UPLOAD_COMPRESSED_BYTES) {
    throw new Error('Отчёт превышает максимально допустимый размер 1 МБ даже после сжатия.');
  }
  return gz;
}

export async function uploadDiagnosticsReport(params: {
  bluemapUrl?: string;
  auth: ElyAuthService;
  logger: LauncherLogger;
  report: DiagReportPayload;
}): Promise<DiagSubmitResult> {
  const baseUrl = deriveDiagBaseUrl(params.bluemapUrl);
  if (!baseUrl) {
    return { ok: false, error: 'Не настроен адрес сервера диагностики (bluemapUrl).' };
  }

  const account = params.auth.getCurrentAccount();
  if (!account || account.type !== 'ely') {
    return {
      ok: false,
      error: 'Для отправки отчёта на сервер нужен активный аккаунт Ely.by.',
    };
  }

  try {
    // Step 1: Request single-use Ely.by challenge from voice-bridge-mod
    const chResp = await fetch(`${baseUrl}/_diag/challenge`, {
      method: 'GET',
      headers: { 'User-Agent': 'SredizemyeLauncher/Diag' },
      signal: AbortSignal.timeout(8_000),
    });

    if (chResp.status === 404) {
      return {
        ok: false,
        error: 'Сервер ещё не обновлён до версии с приёмом БТ-отчётов — пока можно сохранить ZIP локально.',
      };
    }

    const chJson = (await chResp.json().catch(() => null)) as {
      ok?: boolean;
      challenge?: string;
      error?: string;
    } | null;
    if (!chResp.ok || !chJson?.challenge) {
      return {
        ok: false,
        error: chJson?.error || `Сервер диагностики вернул HTTP ${chResp.status}`,
      };
    }

    // Step 2: Prove Ely.by session ownership via standard joinServer
    const joinRes = await params.auth.joinMinecraftSessionServer(chJson.challenge);
    if (!joinRes.ok || !joinRes.username || !joinRes.uuid) {
      return {
        ok: false,
        error: joinRes.error || 'Не удалось подтвердить сессию Ely.by — перезайдите в аккаунт.',
      };
    }

    // Step 3: Compress & upload report
    const gzBuf = buildBoundedGzipPayload(params.report);
    const upResp = await fetch(`${baseUrl}/_diag/report`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Encoding': 'gzip',
        'User-Agent': 'SredizemyeLauncher/Diag',
        'X-Diag-Challenge': chJson.challenge,
        'X-Diag-Username': joinRes.username,
        'X-Diag-Uuid': joinRes.uuid,
      },
      body: new Uint8Array(gzBuf),
      signal: AbortSignal.timeout(20_000),
    });

    const upJson = (await upResp.json().catch(() => null)) as {
      ok?: boolean;
      id?: string;
      receivedAtMs?: number;
      sizeBytes?: number;
      error?: string;
    } | null;

    if (!upResp.ok || !upJson?.ok || !upJson.id) {
      return {
        ok: false,
        error: upJson?.error || `Ошибка загрузки отчёта (HTTP ${upResp.status})`,
      };
    }

    params.logger.info(
      'diag',
      `БТ-отчёт ${upJson.id} отправлен (${Math.round(gzBuf.length / 1024)} КБ gzip, категория: ${params.report.category}).`,
    );
    return {
      ok: true,
      reportId: upJson.id,
      receivedAtMs: upJson.receivedAtMs,
      sizeBytes: upJson.sizeBytes,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    params.logger.warn('diag', `Не удалось отправить БТ-отчёт: ${msg}`);
    return {
      ok: false,
      error: `Нет связи с сервером диагностики (${msg}). Попробуйте сохранить ZIP.`,
    };
  }
}
