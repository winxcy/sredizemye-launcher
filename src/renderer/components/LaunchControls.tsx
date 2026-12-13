import { ChevronDown, Gamepad2, Globe2, Monitor, RefreshCw, Square, UsersRound, WifiOff } from 'lucide-react';
import type { LaunchProgress, ServerPingResult } from '../../shared/types';
import { ButtonPines } from './ForestVignette';
import { LaunchProgressBar } from './LaunchProgressBar';
import { PlayerHeadAvatar } from './PlayerHeadAvatar';

export function ServerLine({ ping, showPlayers, showFriends }: {
  ping: ServerPingResult | null; showPlayers: () => void; showFriends?: () => void;
}) {
  const sample = ping?.online ? ping.playersSample?.slice(0, 4) ?? [] : [];
  const count = ping?.online && ping.playerCountKnown !== false;
  return (
    <div className="server-line" data-online={Boolean(ping?.online)}>
      <button type="button" className="server-status" onClick={showPlayers} aria-haspopup="dialog"
        title={ping?.error || 'Игроки, адрес и проверка сервера'}>
        {!ping || ping.online ? <i className="online-mark"/> : <WifiOff size={16}/>}
        <span>{ping?.online ? 'Сервер онлайн' : ping ? 'Сервер недоступен' : 'Проверка сервера…'}</span>
        {count && <b>{ping.playersOnline} / {ping.playersMax}</b>}
        {sample.length > 0 && <span className="heads">{sample.map(p =>
          <PlayerHeadAvatar key={p.id || p.name} name={p.name} size={24}/>
        )}</span>}
        {ping?.online && typeof ping.latencyMs === 'number' && <span className="ping">
          <svg width="14" height="13" viewBox="0 0 14 13" fill="currentColor" aria-hidden="true">
            {[3, 6, 9, 12].map((height, index) => (
              <rect key={height} width="2.5" height={height} x={index * 3.8} y={12 - height}
                opacity={ping.latencyMs! <= [Infinity, 250, 150, 80][index] ? 1 : 0.28}/>
            ))}
          </svg>{ping.latencyMs} мс
        </span>}
        {ping && !ping.online && <span className="retry-link">Проверить</span>}
      </button>
      {showFriends && <button type="button" className="friends-link" onClick={showFriends} aria-haspopup="dialog">
        <UsersRound size={16}/>Друзья
      </button>}
    </div>
  );
}

interface Props {
  progress: LaunchProgress;
  opening: boolean;
  running: boolean;
  busy: boolean;
  checking: boolean;
  confirmKill: boolean;
  setConfirmKill: (confirm: boolean) => void;
  onError: (message: string) => void;
  onPlay: () => void;
  onOptions: () => void;
  onLogs: () => void;
  onMiniGame?: () => void;
  retry: boolean;
  action: string;
  headline: string;
  detail?: string | null;
  mode?: 'server' | 'menu';
}

export function LaunchControls({
  progress, opening, running, busy, checking, confirmKill, setConfirmKill, onError, onPlay, onLogs, onOptions,
  onMiniGame, retry, action, headline, detail, mode,
}: Props) {
  if (busy || running || opening) {
    return (
      <div className="launch-activity">
        {(opening || busy) ? <LaunchProgressBar progress={progress} opening={opening}/> : (
          <div role="status" className="running"><Gamepad2 size={19}/>Игра запущена</div>
        )}
        <div className="activity-actions">
          {onMiniGame && !confirmKill && <button type="button" onClick={onMiniGame}
            className="mc-btn-matte flex items-center gap-2" title="Мини-игра на время загрузки"><Gamepad2 size={16}/>Блок-экспресс</button>}
          {running ? confirmKill ? <>
            <span>Закрыть принудительно?</span>
            <button type="button" className="mc-btn-danger" onClick={() => {
              setConfirmKill(false);
              window.sredizemye.killGame().catch(() => onError('Не удалось завершить Minecraft'));
            }}>Завершить</button>
            <button type="button" className="mc-btn-matte" onClick={() => setConfirmKill(false)}>Назад</button>
          </> : <button type="button" title="Принудительно завершить Minecraft" onClick={() => setConfirmKill(true)}
            className="mc-btn-matte inline-flex items-center gap-2"><Square size={12}/>Завершить</button>
          : progress.cancellable && <button type="button" className="mc-btn-matte" onClick={() =>
            window.sredizemye.cancelLaunch().catch(() => onError('Не удалось отменить загрузку'))}>Отмена</button>}
        </div>
      </div>
    );
  }
  const error = progress.stage === 'error';
  return (
    <div className="launch-controls">
      <div className="play-pair">
        <button type="button" onClick={onPlay} disabled={retry && checking}
          className="launch-button" aria-describedby="launch-summary">
          <ButtonPines/>
          {retry ? <RefreshCw size={21} className={checking ? 'animate-spin' : ''}/> :
            <svg viewBox="0 0 20 20" width="21" height="21" fill="currentColor" aria-hidden="true">
              <path d="M3 1h3v2h3v2h3v2h3v2h3v2h-3v2h-3v2h-3v2H6v2H3z"/>
            </svg>}
          {action}
        </button>
        <button type="button" className="play-options" onClick={onOptions} aria-label="Способ запуска"
          aria-haspopup="dialog" title="Способ запуска и выбор сезона"><ChevronDown size={20}/></button>
      </div>
      <div id="launch-summary" className="launch-summary" data-error={error || retry}>
        <span role="status">
          {mode === 'server' ? <><Globe2 size={14}/>Сразу на сервер</>
            : mode === 'menu' ? <><Monitor size={14}/>В главное меню Minecraft</> : headline}
        </span>
        {detail && detail !== headline && <p title={detail} className="select-text">{detail}</p>}
        {error && <button type="button" onClick={onLogs}>Открыть журнал</button>}
      </div>
    </div>
  );
}
