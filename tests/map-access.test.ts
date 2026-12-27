import { describe, expect, it } from 'vitest';
import { resolveExternalUrl } from '../src/main/map-privacy';
import { DEFAULT_SERVER } from '../src/shared/constants';
import { isMapLocked } from '../src/shared/map-access';
import type { PackManifest } from '../src/shared/types';

describe('BlueMap access during Minecraft sessions', () => {
  it('locks from launch preparation through shutdown, except for repair-only operations', () => {
    for (const stage of ['authenticating', 'syncing-pack', 'launching', 'running'] as const) {
      expect(isMapLocked({ stage })).toBe(true);
    }
    expect(isMapLocked({ stage: 'syncing-pack', repair: true })).toBe(false);
    for (const stage of ['idle', 'error', 'checking-update'] as const) {
      expect(isMapLocked({ stage })).toBe(false);
      expect(isMapLocked({ stage }, true)).toBe(true);
    }
  });

  it('rejects active and default map origins via external links without blocking other sites', () => {
    const state = {
      progress: { stage: 'idle', percent: 0, message: '' } as const,
      isGameRunning: true,
      activeManifest: { server: { bluemapUrl: 'https://map.example.org/world/' } } as PackManifest,
    };
    const link = 'https://map.example.org:443/world/?param=1#map';
    expect(resolveExternalUrl(link, state)).toBeNull();
    expect(resolveExternalUrl(DEFAULT_SERVER.bluemapUrl, state)).toBeNull();
    expect(resolveExternalUrl('https://t.me/example', state)).toBe('https://t.me/example');
    const idle = { ...state, isGameRunning: false };
    expect(resolveExternalUrl(link, idle)).toBe(new URL(link).href);
    expect(resolveExternalUrl('file:///tmp/test', idle)).toBeNull();
    expect(resolveExternalUrl(link, { ...idle, progress: { ...state.progress, stage: 'launching' } })).toBeNull();
  });
});
