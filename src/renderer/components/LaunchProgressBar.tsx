import React, { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { LaunchProgress } from '../../shared/types';

import { formatBytes } from '../utils/launch-summary';

function remaining(progress: LaunchProgress) {
  const { bytesTotal, bytesDownloaded = 0, speedBps } = progress;
  if (!bytesTotal || !speedBps || speedBps <= 0 || bytesTotal <= bytesDownloaded) return null;
  const seconds = Math.ceil((bytesTotal - bytesDownloaded) / speedBps);
  return seconds < 60 ? `≈ ${seconds} сек` : `≈ ${Math.ceil(seconds / 60)} мин`;
}

export function LaunchProgressBar({ progress, opening }: { progress: LaunchProgress; opening: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const { detail, source, speedBps, bytesTotal, bytesDownloaded, percent } = progress;
  const message = opening ? 'Открываем Minecraft…' : progress.message;
  const indeterminate = opening || percent < 0;
  const value = Math.round(Math.min(100, Math.max(0, percent)));
  const eta = remaining(progress);
  const details = [
    opening ? 'Загружаются моды' : detail,
    source && !detail?.includes(source) ? source : null,
    speedBps && speedBps > 0 ? (speedBps / 1024 ** 2).toFixed(1).replace('.', ',') + ' МБ/с' : null,
    bytesTotal ? formatBytes(bytesDownloaded ?? 0) + ' из ' + formatBytes(bytesTotal) : null,
  ]
    .filter(Boolean)
    .join('  ·  ');
  return (
    <div className="flex-1 min-w-0 space-y-2">
      <div className="flex gap-3 items-center text-[13px]">
        <span role="status" className="font-semibold mr-auto min-w-0 break-words">
          {message}
        </span>
        {!indeterminate && (
          <span className="tabular-nums text-[#92d6a7] shrink-0">{value}%{eta && ' · ' + eta}</span>
        )}
        {details && !opening && (
          <button
            className="text-zinc-300 hover:text-white shrink-0 inline-flex gap-1 items-center text-xs"
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? (
              <>
                Скрыть <ChevronUp size={14} />
              </>
            ) : (
              <>
                Подробнее <ChevronDown size={14} />
              </>
            )}
          </button>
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
          <div className="h-full mc-xp-fill" style={{ transform: `scaleX(${value / 100})` }} />
        )}
      </div>
      {expanded && !opening && details && (
        <p className="text-xs text-zinc-300 break-all max-h-14 overflow-y-auto select-text">{details}</p>
      )}
    </div>
  );
}
