import { createPortal } from 'react-dom';
import React, { useRef, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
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
  const unread = lastRead !== 0;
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

  if (!items.length) return null;
  return (
    <>
      <button className="world-link news-link" type="button" onClick={() => setOpen(true)}
        title="Все изменения" aria-label="Все изменения сборки" aria-haspopup="dialog">
        <svg viewBox="0 0 32 32" className="world-icon" aria-hidden="true" shapeRendering="crispEdges">
          <path fill="#412932" d="M2 7h3V4h21v3h4v22H5v-2H2z"/>
          <path fill="#974431" d="M3 7h23l4 3v17H5l-2-2z"/>
          <path fill="#62323a" d="M8 7h21v16H8z"/>
          <path fill="#edbb70" d="M4 7h3v15H4zM7 22h21v4H7z"/>
          <path fill="#fff1bb" d="M7 22h21v2H7z"/>
          <path fill="#bd613c" d="M3 6h3V4h20v2h3v14H6v2H3z"/>
          <path fill="#773138" d="M7 5h2v15H7zM11 7h16v11H11z"/>
          <path fill="#f0a445" d="M3 6h3V4h20v2H6v2H3zM9 6h2v14H9zM25 6h4v4h-2V8h-2zM25 18h2v-2h2v4h-4z"/>
          <path fill="#ffd36b" d="M18 7h2v3h2v2h2v1h-2v2h-2v2h-2v-2h-2v-2h-2v-1h2v-2h2z"/>
          <path fill="#fffaab" d="M18 10h2v4h-2z"/>
          <path fill="#cb3238" d="M11 22h5v8l-3-2-2 2z"/>
        </svg>
        <span><strong>Что нового{unread && <i aria-label="Есть непрочитанные изменения"/>}</strong>
          <small title={headline(items[0])}>{headline(items[0]).replace(/\s*\(v[\d.]+\)\.?$/, '')}</small></span>
        <ChevronRight/>
      </button>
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
                  const match = /^(.+?) \(v([\d.]+)\)(?:[:.]\s*|$)(.*)$/u.exec(entry);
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
