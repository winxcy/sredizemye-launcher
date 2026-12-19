import { useState } from 'react';
import {
  ChartNoAxesColumn,
  Gamepad2,
  Globe2,
  Monitor,
  RefreshCw,
  Square,
  Terminal,
  UsersRound,
  WifiOff,
} from 'lucide-react';
import type { GameSummary, LaunchProgress, ServerPingResult } from '../../shared/types';
import { isReadyStatus } from '../utils/launch-summary';
import { isServerFull } from '../../shared/friends';
import { ButtonPines } from './ForestVignette';
import { Elapsed, LaunchProgressBar } from './LaunchProgressBar';
import { ServerLatency } from './ServerLatency';

export function ServerLine({
  ping,
  showServer,
  showFriends,
  checking,
  onRefresh,
}: {
  checking?: boolean;
  onRefresh?: () => void;
  ping: ServerPingResult | null;
  showServer: () => void;
  showFriends?: () => void;
}) {
  const full = isServerFull(ping);
  const online = ping?.online ? ping.friendsOnline?.length : undefined;
  const count = ping?.online && ping.playerCountKnown !== false;
  return (
    <div className="server-line" data-full={full} data-online={Boolean(ping?.online)}>
      <button
        type="button"
        className="server-status"
        onClick={showServer}
        aria-haspopup="dialog"
        title={ping?.error || 'Адрес и состояние сервера'}
      >
        {!ping || ping.online ? <i className="online-mark" /> : <WifiOff size={16} />}
        <span>
          {ping?.online
            ? full
              ? 'Сервер заполнен'
              : 'Сервер онлайн'
            : ping
              ? 'Сервер недоступен'
              : checking
                ? 'Проверка сервера…'
                : 'Проверить сервер'}
        </span>
        {count && (
          <b>
            {ping.playersOnline}
            {ping.playersMax > 0 && ' / ' + ping.playersMax}
          </b>
        )}
        <ServerLatency ping={ping} />
      </button>
      {ping && (!ping.online || full) && onRefresh && (
        <button
          type="button"
          className="retry-link"
          onClick={onRefresh}
          disabled={checking}
          aria-label={checking ? 'Проверяем сервер' : 'Проверить сервер ещё раз'}
          title="Проверить сервер ещё раз"
        >
          <RefreshCw size={14} className={checking ? 'animate-spin' : ''} />
          <span>{checking ? 'Проверяем…' : 'Проверить'}</span>
        </button>
      )}
      {showFriends && (
        <button type="button" className="friends-link" onClick={showFriends} aria-haspopup="dialog">
          <UsersRound size={16} />
          Друзья{online ? ' · ' + online : ''}
        </button>
      )}
    </div>
  );
}

interface Props {
  lastSession?: GameSummary;
  onSession?: () => void;
  onChanges?: () => void;
  ping?: ServerPingResult | null;
  quickConnect?: boolean;
  onMenuOnce?: () => void;
  onRun?: () => void;
  progress: LaunchProgress;
  opening: boolean;
  running: boolean;
  busy: boolean;
  checking: boolean;
  confirmKill: boolean;
  setConfirmKill: (confirm: boolean) => void;
  onError: (message: string) => void;
  onPlay: () => void;
  onLogs: () => void;
  retry: boolean;
  action: string;
  headline: string;
  detail?: string | null;
  mode?: 'server' | 'menu';
}

export function LaunchControls({
  progress,
  opening,
  running,
  busy,
  checking,
  confirmKill,
  setConfirmKill,
  onError,
  onPlay,
  onLogs,
  retry,
  action,
  headline,
  detail,
  mode,
  ping,
  quickConnect,
  onMenuOnce,
  onRun,
  lastSession,
  onSession,
  onChanges,
}: Props) {
  const [saving, setSaving] = useState(false);
  const choose = async (next: 'server' | 'menu') => {
    if (saving || mode === next) return;
    setSaving(true);
    try {
      await window.sredizemye.updateSettings({ quickPlayOnLaunch: next === 'server' });
    } catch {
      onError('Не удалось сохранить способ запуска');
    } finally {
      setSaving(false);
    }
  };
  if (busy || running || opening) {
    return (
      <div className="launch-activity">
        {progress.stopping ? (
          <div role="status" className="running">
            <Square size={15} />
            {progress.message}
          </div>
        ) : opening || busy ? (
          <LaunchProgressBar progress={progress} opening={opening} />
        ) : (
          <div role="status" className="running">
            <Gamepad2 size={19} />
            Игра запущена
            {progress.startedAt && <Elapsed since={progress.startedAt} />}
          </div>
        )}
        <div className="activity-actions">
          {!confirmKill && (
            <button type="button" className="activity-logs" onClick={onLogs}>
              <Terminal size={15} />
              Журнал
            </button>
          )}
          {onRun && !running && !opening && progress.stage !== 'checking-update' && (
            <button
              type="button"
              onClick={onRun}
              className="activity-run"
              title="Снежный перевал · Забег закроется при открытии Minecraft"
            >
              <Gamepad2 size={16} />
              Забег
            </button>
          )}
          {progress.stopping ? null : running ? (
            confirmKill ? (
              <>
                <span role="alert">
                  Закрыть принудительно?<small>Несохранённые данные могут пропасть.</small>
                </span>
                <button
                  type="button"
                  className="mc-btn-danger"
                  onClick={() => {
                    setConfirmKill(false);
                    window.sredizemye.killGame().catch(() => onError('Не удалось завершить Minecraft'));
                  }}
                >
                  Завершить
                </button>
                <button type="button" className="mc-btn-matte" onClick={() => setConfirmKill(false)}>
                  Назад
                </button>
              </>
            ) : (
              <button
                type="button"
                title="Принудительно завершить Minecraft"
                onClick={() => setConfirmKill(true)}
                className="mc-btn-matte inline-flex items-center gap-2"
              >
                <Square size={12} />
                Завершить
              </button>
            )
          ) : (
            progress.cancellable && (
              <button
                type="button"
                className="mc-btn-matte"
                onClick={() =>
                  window.sredizemye.cancelLaunch().catch(() => onError('Не удалось отменить загрузку'))
                }
              >
                Отмена
              </button>
            )
          )}
        </div>
      </div>
    );
  }
  const error = progress.stage === 'error';
  const fallback =
    !retry && !error && quickConnect && ping && (!ping.online || isServerFull(ping)) && onMenuOnce;
  return (
    <div className="launch-controls">
      <div className="play-row">
        <div className="play-frame">
          <button
            type="button"
            onClick={onPlay}
            disabled={saving || (retry && checking)}
            className="launch-button"
            data-long={action.length > 12}
            aria-describedby={mode ? 'selected-destination' : 'launch-summary'}
          >
            <ButtonPines />
            {retry ? (
              <RefreshCw size={21} className={checking ? 'animate-spin' : ''} />
            ) : (
              <svg viewBox="0 0 20 20" width="21" height="21" fill="currentColor" aria-hidden="true">
                <path d="M3 1h3v2h3v2h3v2h3v2h3v2h-3v2h-3v2h-3v2H6v2H3z" />
              </svg>
            )}
            <span className="launch-label">{action}</span>
          </button>
        </div>
        {lastSession && !retry && (
          <button
            className="last-session"
            type="button"
            aria-haspopup="dialog"
            onClick={onSession}
            title="Посмотреть FPS, пинг и время тика за прошлую игру"
          >
            <ChartNoAxesColumn size={19} />
            <span>
              Прошлая игра<strong>{Math.round(lastSession.avgFps)} FPS</strong>
            </span>
          </button>
        )}
      </div>
      <div id="launch-summary" className="launch-summary" data-error={error || retry}>
        {mode && (
          <span className="sr-only" id="selected-destination">
            {mode === 'menu' ? 'Открыть меню Minecraft' : 'Подключиться к серверу'}
            {fallback && '. Автоподключение может не сработать.'}
          </span>
        )}
        {mode ? (
          <div
            className="destinations"
            data-selected={mode}
            role="group"
            aria-label="После запуска Minecraft"
          >
            <button
              type="button"
              disabled={saving}
              aria-pressed={mode === 'menu'}
              onClick={() => void choose('menu')}
              title="Открывать главное меню Minecraft"
            >
              <Monitor size={15} />
              Меню Minecraft
            </button>
            <button
              type="button"
              disabled={saving}
              aria-pressed={mode === 'server'}
              onClick={() => void choose('server')}
              title="Подключаться к серверу после запуска"
            >
              <Globe2 size={15} />
              Сразу на сервер
            </button>
          </div>
        ) : (
          <span role="status">{headline}</span>
        )}
        {mode && !isReadyStatus(progress) && <p role="status">{headline}</p>}
        {fallback && <span className="launch-warning">Автоподключение может не сработать.</span>}
        {fallback && (
          <button type="button" className="menu-once" disabled={saving} onClick={onMenuOnce}>
            <Monitor size={14} />В меню на этот раз
          </button>
        )}
        {detail && detail !== headline && (
          <p title={detail} className="select-text">
            {detail}
          </p>
        )}
        {onChanges && !error && !retry && (
          <button type="button" aria-haspopup="dialog" onClick={onChanges} className="show-changes">
            Что изменится в сборке
          </button>
        )}
        {error && (
          <button type="button" onClick={onLogs}>
            Открыть журнал
          </button>
        )}
      </div>
    </div>
  );
}
