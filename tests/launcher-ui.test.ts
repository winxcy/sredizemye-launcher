import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { memoryBudget, presetMemoryMb } from '../src/shared/memory';
import { diagnoseMinecraftCrash } from '../src/main/orchestrator';
import { lightingMode, resolveLighting } from '../src/renderer/utils/lighting';
import { launchSummary } from '../src/renderer/utils/launch-summary';
import { LaunchProgressBar } from '../src/renderer/components/LaunchProgressBar';
import { LaunchControls, ServerLine } from '../src/renderer/components/LaunchControls';
import { FriendsDialog } from '../src/renderer/components/FriendsDialog';
import { LauncherHeader } from '../src/renderer/components/LauncherHeader';
import { ADMIN_ALLOWED_UUIDS } from '../src/shared/constants';
import { ReleaseNotes } from '../src/renderer/components/ReleaseNotes';

const guest = {
  signedIn: false,
  firstInstall: true,
  packBytes: null,
  offline: false,
  quickConnect: false,
  progress: { stage: 'idle', percent: 0, message: 'Готов к запуску' } as const,
};

describe('Player-facing launch states', () => {
  it('distinguishes missing update data from an unavailable game server', () => {
    expect(launchSummary(guest).status).not.toMatch(/МБ|мин/);
    expect(launchSummary({ ...guest, offline: true })).toMatchObject({
      retry: true,
      action: 'Повторить загрузку',
    });
    const ready = launchSummary({ ...guest, packBytes: 169 * 1024 ** 2 });
    expect(ready.status).toContain('730 МБ');
    expect(ready.action).toBe('Войти и играть');
    expect(ready.status).not.toContain('мин');
  });

  it('offers an update or a new verification instead of treating a blocked pack as a network outage', () => {
    const installed = { ...guest, firstInstall: false, signedIn: true };
    expect(launchSummary({ ...installed, packProblem:'launcher-required', launcherUpdateAvailable:true }))
      .toMatchObject({retry:true,action:'К обновлению'});
    expect(launchSummary({ ...installed, packProblem:'verification' }))
      .toMatchObject({retry:true,action:'Проверить ещё раз'});
  });

  it('preserves cached play and distinguishes updating a pack from installing it', () => {
    const installed = { ...guest, firstInstall: false, signedIn: true };
    expect(launchSummary({ ...installed, offline: true })).toMatchObject({ retry: false, action: 'Играть' });
    expect(launchSummary({ ...installed, nextVersion: '2' }).action).toBe('Обновить и играть');
    expect(launchSummary({ ...guest, signedIn: true, packBytes: 10 }).action).toBe('Скачать и играть');
  });

  it('does not display completion just because a process exists', () => {
    const html = renderToStaticMarkup(
      createElement(LaunchProgressBar, {
        opening: true,
        progress: { stage: 'running', message: 'Игра запущена', percent: 100 },
      }),
    );
    expect(html).toContain('Открываем Minecraft');
    expect(html).not.toMatch(/Игра запущена|aria-valuenow|100%/);
  });

  it('shows transfer progress and time together without guessing an ETA for unknown speeds', () => {
    const render = (speedBps?: number) => renderToStaticMarkup(createElement(LaunchProgressBar, {
      opening: false,
      progress: { stage: 'syncing-pack', message: 'Моды', percent: 40, bytesTotal: 1000, bytesDownloaded: 400, speedBps },
    }));
    expect(render(20)).toContain('40% · ≈ 30 сек');
    expect(render(0)).toContain('40%');
    expect(render()).not.toContain('≈');
  });

  it('hides outdated speed and ETA while a mirror has stopped sending data', () => {
    const html = renderToStaticMarkup(createElement(LaunchProgressBar, {
      opening: false,
      progress: {
        stage: 'syncing-pack', message: 'Моды', percent: 40, bytesTotal: 1000,
        bytesDownloaded: 400, speedBps: 20, transferAt: Date.now() - 5_001,
      },
    }));
    expect(html).toContain('Ждём данные');
    expect(html).toContain('40%');
    expect(html).not.toMatch(/≈|КБ\/с/);
  });

  it('preserves the next action for guests with a generic idle message', () => {
    const progress = { ...guest.progress, message: 'Готово' };
    expect(launchSummary({ ...guest, progress, packBytes: 1 }).status).toContain('После входа');
    expect(launchSummary({ ...guest, progress, firstInstall: false }).status).toContain('Ely.by');
    expect(launchSummary({ ...guest, progress: { ...progress, message: 'Загрузка отменена' } }).status)
      .toBe('Загрузка отменена');
  });

  it('previews only the latest headline without the technical body', () => {
    const html = renderToStaticMarkup(
      createElement(ReleaseNotes, {
        items: ['Полёт (v2.3): подробности', 'Карта', 'Графика', 'Архив'],
        profile: 'test',
        version: '2.3',
        open: false,
        setOpen: () => {},
      }),
    );
    expect(html).toContain('Полёт');
    expect(html).toContain('Все изменения');
    expect(html).not.toMatch(/подробности|Карта|Графика|Архив/);
  });

  it('keeps 8 GiB advice consistent between presets, settings and crash recovery', () => {
    const crash = diagnoseMinecraftCrash(137, '', undefined, { totalRamMb: 8192, currentRamMb: 3072 });
    expect(crash.quickFix).toBeUndefined();
    expect(crash.suggestion).toContain(memoryBudget(8192).label);
    expect(crash.suggestion).not.toContain('6–8');
    expect(presetMemoryMb(8192, 'shaders')).toBe(3072);
  });

  it('offers a bounded change with both memory values when there is headroom', () => {
    const crash = diagnoseMinecraftCrash(1, 'OutOfMemoryError', undefined, {
      totalRamMb: 16384,
      currentRamMb: 6144,
    });
    expect(crash.quickFix?.targetRamMb).toBe(8192);
    expect(crash.quickFix?.label).toContain('с 6 до 8 ГБ');
    expect(crash.suggestion).toContain(memoryBudget(16384).label);
  });
});

describe('Launcher navigation', () => {
  const noop = () => {};
  const header = {
    isMac: true, maximized: false, workspace: 'home' as const, account: null, hasMap: false, mapLocked: false,
    navigate: noop, showSettings: noop, showAccount: noop, showHelp: noop, toggleMaximize: noop,
  };

  it('renders only the tools available for this account, manifest and OS', () => {
    const guestNav = renderToStaticMarkup(createElement(LauncherHeader, header));
    expect(guestNav).toContain('Войти в аккаунт');
    expect(guestNav).not.toMatch(/Карта мира|Админ-панель|Голосовой чат|Свернуть/);
    const account = { username: 'Player', uuid: ADMIN_ALLOWED_UUIDS[0], skinModel: 'classic' as const };
    const offlineNav = renderToStaticMarkup(createElement(LauncherHeader, {
      ...header, hasMap: true, isMac: false, account: { ...account, type: 'offline' },
    }));
    expect(offlineNav).toContain('Профиль Player');
    expect(offlineNav).toContain('Карта мира');
    expect(offlineNav).toContain('Свернуть');
    expect(offlineNav).not.toMatch(/Админ-панель|Голосовой чат/);
    const admin = renderToStaticMarkup(createElement(LauncherHeader, {
      ...header, account: { ...account, type: 'ely' }, workspace: 'admin',
    }));
    expect(admin).toContain('Админ-панель');
    expect(admin).toContain('Голосовой чат');
    expect(admin.match(/aria-current="page"/g)).toHaveLength(1);
  });

  it('distinguishes an unknown count from an empty server, and hides friends for guests', () => {
    const ping = { online: true, playersOnline: 0, playersMax: 25, checkedAt: new Date().toISOString() };
    const unknown = renderToStaticMarkup(createElement(ServerLine, {
      ping: { ...ping, playerCountKnown: false }, showServer: noop,
    }));
    expect(unknown).toContain('Сервер онлайн');
    expect(unknown).not.toMatch(/0 \/ 25|Друзья/);
    const empty = renderToStaticMarkup(createElement(ServerLine, { ping, showServer: noop, showFriends: noop }));
    expect(empty).toContain('0 / 25');
    expect(empty).toContain('Друзья');
  });

  it('shows the same ping on the home screen and in the server details, even when only status is available', () => {
    const render = (latencyMs?: number, online = true) => {
      const ping = { online, playersOnline: 2, playersMax: 25, latencyMs, checkedAt: new Date().toISOString() };
      return [
        renderToStaticMarkup(createElement(ServerLine, { ping, showServer: noop })),
        renderToStaticMarkup(createElement(FriendsDialog, {
          initial: 'server', canShowFriends: false, address: 'localhost', lastPing: ping, onClose: noop,
        })),
      ];
    };
    for (const view of render(232)) expect(view).toContain('232 мс');
    for (const view of render(0)) expect(view).toContain('&lt;1 мс');
    for (const view of render()) {
      expect(view).toContain('Сервер онлайн');
      expect(view).toContain('— мс');
      expect(view).not.toContain('opacity="1"');
    }
    for (const view of render(232, false)) expect(view).not.toContain(' мс');
  });

  it('keeps the launch destination next to play and separates running controls from failure recovery', () => {
    const props = {
      busy: false, opening: false, running: false, checking: false, confirmKill: false, setConfirmKill: noop,
      onError: noop, onPlay: noop, onLogs: noop, retry: false, action: 'Играть',
      headline: 'Готов к запуску', progress: guest.progress,
    };
    const idle = renderToStaticMarkup(createElement(LaunchControls, { ...props, mode: 'server' }));
    expect(idle).not.toMatch(/Способ запуска|play-options/);
    expect(idle).toContain('Сразу на сервер');
    const running = renderToStaticMarkup(createElement(LaunchControls, { ...props, running: true, confirmKill: true }));
    expect(running).toContain('Закрыть принудительно?');
    expect(running).not.toMatch(/Способ запуска|Играть/);
    const error = renderToStaticMarkup(createElement(LaunchControls, {
      ...props, headline: 'Сбой', progress: { stage: 'error', message: 'Сбой', percent: 0 },
    }));
    expect(error).toContain('Открыть журнал');
  });
});

describe('Winter lighting', () => {
  it('keeps the day and night boundaries deterministic in local time', () => {
    expect([4, 5, 8, 17, 19, 20, 23].map(hour => resolveLighting('auto', hour)))
      .toEqual(['night', 'day', 'day', 'day', 'day', 'night', 'night']);
  });

  it('respects a fixed theme and the previous static background preference', () => {
    expect(lightingMode({})).toBe('auto');
    expect(lightingMode({ timeOfDayBackground: false })).toBe('day');
    expect(lightingMode({ timeOfDayBackground: true, fixedBackground: 'night' })).toBe('auto');
    expect(resolveLighting(lightingMode({ timeOfDayBackground: false, fixedBackground: 'night' }), 12)).toBe('night');
    expect(resolveLighting('day', 23)).toBe('day');
  });
});
