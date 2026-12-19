import type { Session } from 'electron';

// BlueMap 5.7 fetches the entire live roster and coordinates independently of SLP.
// Its optional player layer clears when the feed is absent. Block it before any
// network/cache read, on the embedded map partition only. Keep normal POIs and terrain.
export function restrictMapPlayers(mapSession: Session) {
  mapSession.webRequest.onBeforeRequest(
    { urls: ['*://*/*live/players.json*', '*://*/*assets/playerheads/*'] },
    (_request, callback) => callback({ cancel: true }),
  );
}
