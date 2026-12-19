import { useMemo, useRef, useState } from 'react';
import { Search, Power } from 'lucide-react';
import type { AdminServerModEntry, PackFileEntry } from '../../../shared/types';
import { formatBytes } from '../../utils/launch-summary';
import { useAdminSearch } from './AdminControls';
import { modInventory, type InventoryFilter } from './mod-files';
const labels = {
  unverified: 'В сборке',
  server: 'Только сервер',
  client: 'Только сборка',
  same: 'Совпадает',
  changed: 'Файл отличается',
  renamed: 'Другое имя',
};
interface Props {
  client: PackFileEntry[];
  server?: AdminServerModEntry[];
  busy: boolean;
  onDisable: (filename: string) => void;
}
export function ModInventory({ client, server, busy, onDisable }: Props) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<InventoryFilter>('all');
  const search = useRef<HTMLInputElement>(null);
  useAdminSearch(search, () => setQuery(''));
  const all = useMemo(() => modInventory(client, server), [client, server]);
  const term = query.trim().toLowerCase();
  const rows = all.filter((m) => {
    if (
      (filter === 'client' && !m.client) ||
      (filter === 'server' && !m.server) ||
      (filter === 'different' && m.status === 'same')
    )
      return false;
    return (
      !term ||
      [m.filename, m.server?.filename, m.client?.sha256, m.server?.sha256].some((value) =>
        value?.toLowerCase().includes(term),
      )
    );
  });
  return (
    <section className="ad-inventory" aria-label="Файлы модов">
      <div className="ad-controls">
        <h3>
          Файлы модов{' '}
          <small>
            {rows.length} / {all.length}
          </small>
        </h3>
        {server && (
          <div className="ad-chips" aria-label="Фильтр модов" role="group">
            {(
              [
                ['all', 'Все'],
                ['client', 'Сборка'],
                ['server', 'Сервер'],
                ['different', 'Отличия'],
              ] as const
            ).map(([value, title]) => (
              <button
                type="button"
                key={value}
                data-filter={value}
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {title}
              </button>
            ))}
          </div>
        )}
        <label className="ad-search">
          <Search size={15} />
          <input
            type="search"
            ref={search}
            aria-label="Найти мод"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Имя файла или SHA-256"
          />
        </label>
      </div>
      {!server && (
        <p>Показаны моды из клиентской сборки. Нажмите «Сверить с сервером», чтобы увидеть отличия.</p>
      )}
      <div className="ad-inventory-list">
        {rows.length === 0 && (
          <p>
            {term
              ? 'Совпадений нет.'
              : filter === 'different'
                ? 'Все файлы совпадают.'
                : 'Здесь пока нет файлов.'}
          </p>
        )}
        {rows.map((row) => {
          const item = row.server;
          return (
            <div key={row.filename} data-kind={row.status}>
              <span title={row.filename}>
                {row.filename}
                {row.status === 'renamed' && <small>На сервере · {item?.filename}</small>}
              </span>
              <b>{labels[row.status]}</b>
              <span title="Размер в сборке">{row.client ? formatBytes(row.client.size) : '—'}</span>
              {server && <span title="Размер на сервере">{item ? formatBytes(item.size) : '—'}</span>}
              {server && (
                <span>
                  {item && !item.filename.toLowerCase().startsWith('sredizemye-voice-bridge') && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onDisable(item.filename)}
                      title={'Отключить на сервере · ' + item.filename}
                      aria-label={'Отключить мод ' + item.filename}
                    >
                      <Power size={14} />
                    </button>
                  )}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
