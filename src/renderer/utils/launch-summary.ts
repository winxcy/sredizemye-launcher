import type { AppBootstrapState, LaunchProgress } from '../../shared/types';

export function formatBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1).replace('.', ',') + ' ГБ';
  if (bytes > 0 && bytes < 1024 ** 2) return Math.ceil(bytes / 1024) + ' КБ';
  return Math.round(bytes / 1024 ** 2) + ' МБ';
}

interface LaunchContext {
  firstInstall: boolean;
  packProblem?: AppBootstrapState['packProblem'];
  launcherUpdateAvailable?: boolean;
  offline: boolean;
  signedIn: boolean;
  packBytes: number | null;
  nextVersion?: string;
  quickConnect: boolean;
  progress: LaunchProgress;
}

export function isReadyStatus(progress: LaunchProgress) {
  return progress.stage === 'idle' && ['Готов к запуску', 'Готово', 'Сборка готова к запуску'].includes(progress.message);
}

export function launchSummary(ctx: LaunchContext) {
  const { firstInstall, signedIn, packBytes, nextVersion, progress } = ctx;
  if (ctx.packProblem === 'launcher-required') {
    return { retry: true, action: ctx.launcherUpdateAvailable ? 'К обновлению' : 'Проверить обновления',
      status: 'Требуется новая версия лаунчера' };
  }
  if (ctx.packProblem === 'verification') {
    return { retry: true, action: 'Проверить ещё раз', status: 'Сборка не прошла проверку' };
  }
  if (firstInstall && ctx.offline) {
    return { retry: true, action: 'Повторить загрузку', status: 'Не удалось получить сборку' };
  }
  let action = 'Играть';
  if (!signedIn) action = 'Войти и играть';
  else if (firstInstall) action = 'Скачать и играть';
  else if (nextVersion) action = 'Обновить и играть';

  let status = 'Сборка готова к запуску';
  if (progress.stage === 'error' || (progress.stage === 'idle' && !isReadyStatus(progress))) {
    status = progress.message;
  } else if (firstInstall && packBytes === null) {
    status = 'Проверяем доступность сборки…';
  } else if (firstInstall && packBytes !== null) {
    // Approximate the additional Java runtime and Minecraft assets. Only show an ETA during transfer.
    const estimateMb = Math.round((packBytes / 1024 ** 2 + 560) / 10) * 10;
    status =
      (signedIn ? 'Для установки скачаем около ' : 'После входа скачаем около ') +
      formatBytes(estimateMb * 1024 ** 2);
  } else if (!signedIn) {
    status = 'Войдите через Ely.by, чтобы запустить игру';
  } else if (nextVersion) {
    status = 'Обновим сборку до версии ' + nextVersion;
  } else if (ctx.quickConnect) {
    status = 'После запуска подключимся к серверу';
  }
  return { retry: false, action, status };
}
