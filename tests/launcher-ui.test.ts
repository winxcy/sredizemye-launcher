import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { memoryBudget, presetMemoryMb } from '../src/shared/memory';
import { diagnoseMinecraftCrash } from '../src/main/orchestrator';
import { lightingMode, resolveLighting } from '../src/renderer/utils/lighting';
import { launchSummary } from '../src/renderer/utils/launch-summary';
import { LaunchProgressBar } from '../src/renderer/components/LaunchProgressBar';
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

  it('previews only three headlines without the technical body', () => {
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
    expect(html).not.toMatch(/подробности|Архив/);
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
