import type { Session } from 'electron';
import { DEFAULT_SERVER } from '../shared/constants';
import { isMapLocked } from '../shared/map-access';
import type { AppBootstrapState } from '../shared/types';
import { isExactAllowedOrigin, parseSafeExternalHttpUrl } from './security-guards';

export function resolveExternalUrl(raw: unknown, state: Pick<AppBootstrapState, 'progress' | 'isGameRunning' | 'activeManifest'>) {
  const url = parseSafeExternalHttpUrl(raw);
  if (!url || !isMapLocked(state.progress, state.isGameRunning)) return url;
  // Block deep links to either the current map or the fallback server too.
  const maps = [state.activeManifest?.server.bluemapUrl, DEFAULT_SERVER.bluemapUrl];
  return maps.some(map => map && isExactAllowedOrigin(url, map)) ? null : url;
}

// BlueMap 5.7 fetches the entire live roster and coordinates independently of SLP.
// Its optional player layer clears when the feed is absent. Block it before any
// network/cache read, on the embedded map partition only. Keep normal POIs and terrain.
export function restrictMapPlayers(mapSession: Session) {
  mapSession.webRequest.onBeforeRequest(
    { urls: ['*://*/*live/players.json*', '*://*/*assets/playerheads/*'] },
    (_request, callback) => callback({ cancel: true }),
  );
}
