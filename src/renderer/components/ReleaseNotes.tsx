import { createPortal } from 'react-dom';
import React, { useRef, useState } from 'react';
import { ArrowUpRight, History, X } from 'lucide-react';
import { useDialogA11y } from '../hooks/useDialogA11y';

interface Props {
  items: string[];
  profile: string;
  version: string;
  open: boolean;
  setOpen: (open: boolean) => void;
}

// Keep the full entry for the history, including technical notes from older manifests.
function headline(entry: string) {
  const title = entry.split(/\s*\(v\d[\d.]*\):|:\s+(?=[а-яё])/u, 1)[0].trim() || entry;
  // Short player-facing copy for previously signed entries. Leave all new titles as supplied.
  return title
    .replace(
      /^Фикс пропадания физических объектов Create: Aeronautics \/ Sable$/,
      'Исправили исчезновение объектов Create: Aeronautics',
    )
    .replace(/^Полный русификатор сборки$/, 'Перевели интерфейс модов и названия биомов')
    .replace(/^Чистка графики и фикс Create$/, 'Исправили текстуры хранилищ Create');
}

export function ReleaseNotes({ items, profile, version, open, setOpen }: Props) {
  const dialog = useRef<HTMLDivElement>(null);
  const key = 'srz:read-news:' + profile;
  const [seen, setSeen] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  });
  const lastRead = seen ? items.indexOf(seen) : -1;
  const latest = items.slice(0, lastRead === -1 ? 3 : Math.min(3, lastRead));
  const close = () => {
    setOpen(false);
    setSeen(items[0]);
    try {
      window.localStorage.setItem(key, items[0]);
    } catch {
      /* Session-only when storage is unavailable. */
    }
  };
  useDialogA11y(open, close, dialog);

  return (
    <>
      <section className={latest.length ? 'release-notes' : 'release-history'}>
        <div className="news-preview" aria-hidden={!latest.length}>
          <div>
            <h2>Последние изменения</h2>
            <ul>
              {(latest.length ? latest : items.slice(0, 3)).map((item, index) => (
                <li key={index} className="truncate">
                  {headline(item)}
                </li>
              ))}
            </ul>
          </div>
        </div>
        <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog">
          {latest.length ? (
            <>
              Все изменения <ArrowUpRight size={15} />
            </>
          ) : (
            <>
              <History size={16} /> История обновлений
            </>
          )}
        </button>
      </section>
      {open &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) close();
            }}
          >
            <div
              ref={dialog}
              role="dialog"
              aria-modal="true"
              aria-labelledby="news-title"
              className="mc-panel flex flex-col w-full max-w-xl max-h-[85vh]"
            >
              <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-white/10">
                <h2 id="news-title" className="text-lg font-bold">
                  История обновлений
                </h2>
                <span className="text-xs text-zinc-400 ml-auto">Сборка {version}</span>
                <button type="button" className="mc-btn-ghost p-1.5" onClick={close} aria-label="Закрыть">
                  <X size={18} />
                </button>
              </div>
              <ol tabIndex={0} className="min-h-0 overflow-y-auto px-6 divide-y divide-white/10 select-text">
                {items.map((entry, i) => {
                  const match = /^(.+?) \(v([\d.]+)\): (.*)$/u.exec(entry);
                  return (
                    <li key={i} className="py-4 text-sm text-zinc-200 leading-relaxed break-words">
                      {match ? (
                        <>
                          <h3 className="text-[#f0d195] font-semibold mb-1">
                            {match[2]} · {match[1]}
                          </h3>
                          {match[3]}
                        </>
                      ) : (
                        entry
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
