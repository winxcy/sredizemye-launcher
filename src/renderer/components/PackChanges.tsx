import { useState } from 'react';
import { ArrowRight, Play, Search } from 'lucide-react';
import type { PackUpdateDiff } from '../../shared/types';
import { formatBytes } from '../utils/launch-summary';
import { Panel } from './QuickPanels';

const labels = { added: 'Добавлен', updated: 'Изменён', removed: 'Исключён' };

export function PackChanges({
  diff,
  minecraft,
  loader,
  action,
  onClose,
  onPlay,
}: {
  diff: PackUpdateDiff;
  minecraft: string;
  loader: string;
  action: string;
  onClose: () => void;
  onPlay?: () => void;
}) {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const files = diff.changes ?? [];
  const rows = files.filter((entry) => entry.path.toLowerCase().includes(term));
  const bytes = files.reduce((sum, file) => sum + (file.size ?? 0), 0);
  return (
    <Panel name="changes" title="Изменения сборки" onClose={onClose}>
      <div className="pack-preview">
        <div className="pack-versions">
          <strong>
            {diff.currentVersion} <ArrowRight size={16} /> {diff.latestVersion}
          </strong>
          <span>
            Minecraft {minecraft} · {loader}
          </span>
        </div>
        {files.length > 0 ? (
          <>
            {files.length > 7 && (
              <label>
                <Search size={15} />
                <input
                  type="search"
                  placeholder="Найти файл или мод"
                  aria-label="Найти файл или мод"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            )}
            <ul className="pack-files" aria-label="Разница между версиями" tabIndex={0}>
              {rows.map((file) => (
                <li key={file.path}>
                  <span data-kind={file.kind}>{labels[file.kind]}</span>
                  <span className="select-text">{file.path}</span>
                  <small>{file.size !== undefined && formatBytes(file.size)}</small>
                </li>
              ))}
              {!rows.length && <li role="status">Совпадений нет</li>}
            </ul>
            <p>
              Изменений в составе сборки — {files.length}.
              {bytes > 0 && ' Новые и изменённые файлы занимают ' + formatBytes(bytes) + '.'}
            </p>
            <p>При запуске лаунчер проверит кэш. Загрузки Minecraft и Java учитываются отдельно.</p>
          </>
        ) : (
          <p>
            Состав файлов не изменился. Обновятся сведения о сборке
            {diff.loaderChanged || diff.minecraftChanged ? ' и версия игры или загрузчика' : ''}.
          </p>
        )}
        <div className="pack-preview-actions">
          <button type="button" className="mc-btn-matte" onClick={onClose}>
            Назад
          </button>
          <button type="button" className="mc-btn-play" onClick={onPlay} disabled={!onPlay}>
            <Play size={14} fill="currentColor" />
            {action}
          </button>
        </div>
      </div>
    </Panel>
  );
}
