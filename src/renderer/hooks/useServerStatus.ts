import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { ServerPingResult } from '../../shared/types';
import { isFreshPing, PING_MAX_AGE_MS } from '../../shared/friends';

// The home screen and player list share one result. Be silent in the background,
// check again on reconnect, and never display an old sample as a live roster.
export function useServerStatus(key: string, active: boolean, cached: ServerPingResult | null) {
  const [sample, setSample] = useState<{ key: string; ping: ServerPingResult }>();
  const [checking, setChecking] = useState(false);
  const current = useRef(key);
  const request = useRef<{ key: string; promise: Promise<void> } | null>(null);
  const ping = sample?.key === key ? sample.ping : cached;
  const [, expire] = useReducer((n: number) => n + 1, 0);

  const refresh = useCallback(() => {
    if (!key || current.current !== key) return Promise.resolve();
    if (request.current?.key === key) return request.current.promise;
    setChecking(true);
    const promise = window.sredizemye
      .pingServer()
      .catch(
        (): ServerPingResult => ({
          online: false,
          playersOnline: 0,
          playersMax: 0,
          checkedAt: new Date().toISOString(),
          error: 'Не удалось проверить соединение',
        }),
      )
      .then((result) => {
        if (current.current === key) {
          setSample({ key, ping: result });
        }
      })
      .finally(() => {
        if (request.current?.promise === promise) {
          request.current = null;
          setChecking(false);
        }
      });
    request.current = { key, promise };
    return promise;
  }, [key]);

  useEffect(() => {
    current.current = key;
    setSample(undefined);
    setChecking(false);
    return () => {
      current.current = '';
    };
  }, [key]);

  const stamp = ping?.checkedAt;
  useEffect(() => {
    if (!active || !key) return;
    const age = stamp ? Date.now() - Date.parse(stamp) : NaN;
    const interval = ping?.online ? 30_000 : 15_000;
    const delay = age >= 0 ? Math.max(0, interval - age) : 0;
    const timer = window.setTimeout(refresh, delay);
    window.addEventListener('online', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', refresh);
    };
  }, [active, key, refresh, stamp, ping?.online]);

  useEffect(() => {
    if (!stamp) return;
    const delay = Date.parse(stamp) + PING_MAX_AGE_MS + 1 - Date.now();
    if (delay > 0) {
      const timer = window.setTimeout(expire, delay);
      return () => window.clearTimeout(timer);
    }
  }, [stamp]);

  return { ping: isFreshPing(ping) ? ping : null, checking, refresh };
}
