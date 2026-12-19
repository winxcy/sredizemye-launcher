import { useEffect, useState } from 'react';
import { Check, ChevronDown, Clock3 } from 'lucide-react';
import { TRANSFER_WINDOW_MS } from '../../shared/download-rate';
import type { LaunchProgress, LaunchStage } from '../../shared/types';
import { formatBytes } from '../utils/launch-summary';

const steps = ['Проверка', 'Java', 'Minecraft', 'Сборка', 'Запуск'];
const stageIndex: Record<LaunchStage, number> = {
  idle: -1,
  error: -1,
  'checking-update': -1,
  authenticating: 0,
  'fetching-manifest': 0,
  recovering: 0,
  'ensuring-java': 1,
  'installing-minecraft': 2,
  'installing-loader': 2,
  'syncing-pack': 3,
  preflight: 4,
  launching: 4,
  running: 4,
};

function remaining(progress: LaunchProgress) {
  const { bytesTotal, bytesDownloaded = 0, speedBps } = progress;
  if (!bytesTotal || !speedBps || speedBps <= 0 || bytesTotal <= bytesDownloaded) return null;
  const seconds = Math.ceil((bytesTotal - bytesDownloaded) / speedBps);
  return seconds < 60 ? `≈ ${seconds} сек` : `≈ ${Math.ceil(seconds / 60)} мин`;
}

function useVisibleClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: number | undefined;
    function sync() {
      window.clearInterval(timer);
      if (document.hidden) return;
      setNow(Date.now());
      timer = window.setInterval(() => setNow(Date.now()), 1000);
    }
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  return now;
}

export function Elapsed({ since }: { since: number }) {
  const now = useVisibleClock();
  return <Clock now={now} since={since} />;
}

function Clock({ since, now }: { since: number; now: number }) {
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const minutes = Math.floor(seconds / 60);
  const clock =
    minutes < 60 ? String(minutes) : Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0');
  return (
    <span className="launch-elapsed" title="С начала запуска" role="timer">
      <Clock3 size={13} />
      {clock}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}

export function LaunchProgressBar({ progress, opening }: { progress: LaunchProgress; opening: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const { detail, source, speedBps, bytesTotal, bytesDownloaded, percent } = progress;
  const message = opening ? 'Открываем Minecraft…' : progress.message;
  const step = opening ? 4 : stageIndex[progress.stage];
  const indeterminate = opening || percent < 0 || !Number.isFinite(percent);
  const value = Math.round(Math.min(100, Math.max(0, percent)));
  const now = useVisibleClock();
  const waiting = progress.transferAt !== undefined && now - progress.transferAt >= TRANSFER_WINDOW_MS;
  const eta = !waiting && remaining(progress);
  const details = [detail, source && !detail?.includes(source) ? source : null].filter(Boolean).join(' · ');
  const speed = waiting ? 'Ждём данные' : speedBps && speedBps > 0 ? formatBytes(speedBps) + '/с' : null;
  const volume =
    bytesTotal && bytesTotal > 0
      ? formatBytes(bytesDownloaded ?? 0) + ' из ' + formatBytes(bytesTotal)
      : bytesDownloaded && bytesDownloaded > 0
        ? 'Получено ' + formatBytes(bytesDownloaded)
        : null;
  const transfer = [volume, speed].filter(Boolean).join(' · ');
  const subtitle = opening ? detail || 'Загрузка модов' : transfer;
  return (
    <div className="launch-progress">
      {step >= 0 && (
        <ol className="launch-steps" aria-label={progress.repair ? 'Восстановление' : 'Этапы запуска'}>
          {steps.slice(0, progress.repair ? 4 : 5).map((name, i) => (
            <li key={name} data-done={i < step} aria-current={i === step ? 'step' : undefined}>
              <i>{i < step ? <Check size={11} strokeWidth={3} /> : i + 1}</i>
              {name}
            </li>
          ))}
        </ol>
      )}
      <div className="launch-measure">
        <strong role="status" aria-atomic="true">
          {message}
        </strong>
        {!indeterminate && (
          <span>
            {value}%{eta && ' · ' + eta}
          </span>
        )}
      </div>
      <div
        role="progressbar"
        aria-label={message}
        aria-valuenow={indeterminate ? undefined : value}
        aria-valuemin={0}
        aria-valuemax={100}
        className="mc-xp-track h-2 overflow-hidden"
      >
        {indeterminate ? (
          <div className="h-full mc-xp-indeterminate" />
        ) : (
          <div
            key={progress.stage + ':' + Boolean(transfer)}
            className="h-full mc-xp-fill"
            style={{ transform: `scaleX(${value / 100})` }}
          />
        )}
      </div>
      {(subtitle || details || progress.startedAt) && (
        <div className="launch-stats">
          {subtitle && <span role={opening || waiting ? 'status' : undefined}>{subtitle}</span>}
          {!opening && details && (
            <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Скрыть' : 'Подробнее'} <ChevronDown size={14} />
            </button>
          )}
          {progress.startedAt && <Clock now={now} since={progress.startedAt} />}
        </div>
      )}
      {expanded && !opening && details && <p className="select-text">{details}</p>}
    </div>
  );
}
