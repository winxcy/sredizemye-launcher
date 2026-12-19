import { useEffect, useState } from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';
import { GRAPHICS, graphicsAutoEnabled, isGraphicsPreset } from '../../shared/graphics';
import type { AppBootstrapState } from '../../shared/types';
import { ReleaseNotes } from './ReleaseNotes';

// Small pixel illustrations share the snowy palette of the wordmark.
function SnowBlock() {
  return <svg className="world-icon" viewBox="0 0 32 32" aria-hidden="true" shapeRendering="crispEdges">
    <path fill="#0a1320" d="M1 8 16 1l15 7v16l-15 7L1 24z"/>
    <path fill="#b47048" d="M2 9 16 15v15L2 23z"/>
    <path fill="#714436" d="M16 15 30 9v14l-14 7z"/>
    <path fill="#df9659" d="M3 15h3v3H3zM9 20h4v3H9zM6 22h3v2H6zM13 25h2v2h-2z"/>
    <path fill="#52363a" d="M19 18h4v3h-4zM26 20h3v2h-3zM21 24h4v2h-4zM16 26h3v2h-3z"/>
    <path fill="#366052" d="M2 10l14 5 14-6v6h-3v3h-4v-2h-3v3h-3v3h-3v-3h-4v-3H7v-2H2z"/>
    <path fill="#61a56f" d="M2 9l14 5v5h-3v-2H9v-2H5v-2H2z"/>
    <path fill="#b8dae8" d="M2 8l14 6v3h-3v-2h-3v-2H6v-1H2z"/>
    <path fill="#7498b8" d="M16 14l14-6v4h-4v1h-3v2h-4v2h-3z"/>
    <path fill="#e5f7ff" d="M2 8l14-6 14 6-14 6z"/>
    <path fill="#c0e0ec" d="M8 8h4v2H8zM18 5h3v1h-3zM17 10h5v1h-5z"/>
  </svg>;
}

function Crystal() {
  return <svg className="world-icon" viewBox="0 0 32 32" aria-hidden="true" shapeRendering="crispEdges">
    <path fill="#14253e" d="M3 17h4V9h3V6h3V3h7v4h4v7h5v7h-3v5h-5v3H7v-3H3z"/>
    <path fill="#287898" d="M3 15l10 3 3 10-9-3z"/>
    <path fill="#69dfdb" d="M3 15l6 2 7 11-9-7z"/>
    <path fill="#4385bd" d="M9 10l8-8 6 8-6 17h-4z"/>
    <path fill="#72d2f1" d="M9 10l8-8-2 11-2 14z"/>
    <path fill="#c0f8ff" d="M9 10l8-8-2 11z"/>
    <path fill="#325d93" d="M15 13l8-3-6 17h-4z"/>
    <path fill="#76c9f8" d="M17 2l6 8-8 3z"/>
    <path fill="#429596" d="M16 28l5-10 8-4-3 9z"/>
    <path fill="#89ebdb" d="M16 28l5-10 8-4z"/>
    <path fill="#b9fcff" d="M22 18l7-4-3 4zM25 4h2v2h2v2h-2v2h-2V8h-2V6h2zM4 8h2v2H4zM28 25h2v2h-2z"/>
  </svg>;
}

export function WorldBar({ state, newsOpen, setNewsOpen, onGraphics, onPack, onCheck, checking, locked, settingsOpen }: {
  state: AppBootstrapState; settingsOpen: boolean; newsOpen: boolean; setNewsOpen: (open: boolean) => void;
  onGraphics: () => void; onPack: () => void; onCheck: () => void; checking: boolean; locked: boolean;
}) {
  const manifest = state.activeManifest;
  const settings = state.settings;
  const [custom, setCustom] = useState(false);
  useEffect(() => {
    if (settingsOpen || state.isGameRunning) return;
    let cancelled = false;
    window.sredizemye.getGraphicsStatus().then(status => {
      if (!cancelled) setCustom(status.differences.length > 0);
    }).catch(() => { if (!cancelled) setCustom(false); });
    return () => { cancelled = true; };
  }, [settingsOpen, state.isGameRunning, manifest?.instanceId, settings.graphicsPreset, settings.createOptimized]);
  const preset = !custom && isGraphicsPreset(settings.graphicsPreset) ? GRAPHICS[settings.graphicsPreset].label : 'Свои настройки';
  const items = manifest?.changelog?.length ? manifest.changelog : manifest?.announcement ? [manifest.announcement] : [];
  const version = state.installedVersion || manifest?.version;
  const update = state.installedVersion && state.updateDiff?.available ? state.updateDiff.latestVersion : null;
  return <footer className="world-bar" aria-label="Сборка и настройки">
    {manifest && items.length > 0
      ? <ReleaseNotes key={manifest.profileId} items={items} profile={manifest.profileId} version={manifest.version}
          open={newsOpen} setOpen={setNewsOpen}/>
      : <button className="world-link" type="button" disabled={locked || checking} onClick={onCheck}>
          <RefreshCw size={22} className={checking ? 'animate-spin' : ''}/>
          <span><strong>{checking ? 'Проверяем обновления…' : 'Проверить обновления'}</strong>
            <small>Лаунчер {state.appVersion}</small></span>
        </button>}
    <button className="world-link" type="button" onClick={onPack} aria-haspopup="dialog" title="Версии, адрес сервера и восстановление">
      <SnowBlock/>
      <span><strong>{version ? 'Сборка ' + version : 'Сборка'}</strong>
        <small>{update ? 'Доступна ' + update : manifest ? 'Minecraft ' + manifest.minecraft : 'Версии и файлы'}</small></span>
      <ChevronRight/>
    </button>
    <button className="world-link" type="button" onClick={onGraphics} aria-haspopup="dialog" title="Графика и память">
      <Crystal/>
      <span><strong>Графика</strong>
        <small>{preset}{!custom && graphicsAutoEnabled(settings.graphicsAuto) ? ' · Авто' : ' · ' + Math.round(settings.ramMb / 1024) + ' ГБ'}</small></span>
      <ChevronRight/>
    </button>
  </footer>;
}
