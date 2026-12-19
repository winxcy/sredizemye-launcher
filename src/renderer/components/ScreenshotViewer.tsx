import { useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FolderInput,
  FolderSearch,
  GripVertical,
  ImageOff,
  Maximize,
  Minus,
  Plus,
} from 'lucide-react';
import type { ScreenshotItem } from '../../shared/types';
import { photoId, useScreenshot } from '../hooks/useScreenshot';
import { formatBytes } from '../utils/launch-summary';

export function Thumbnail({ item, profileId }: { item: ScreenshotItem; profileId?: string }) {
  const { ref, url, broken, onError } = useScreenshot(item, profileId);
  return (
    <span ref={ref} className="shot-thumb">
      {broken ? (
        <ImageOff size={23} aria-label="Нет превью" />
      ) : (
        url && <img src={url} alt="" decoding="sync" draggable={false} onError={onError} />
      )}
    </span>
  );
}

export type FileOperation = 'copy' | 'move' | 'export' | 'reveal' | 'open';
interface Props {
  items: ScreenshotItem[];
  index: number;
  profileId?: string;
  isMac: boolean;
  disabled: boolean;
  copy: React.ReactNode;
  onBack: () => void;
  onShow: (index: number) => void;
  onDrag: (e: DragEvent, item: ScreenshotItem) => void;
  onAction: (op: FileOperation, files: ScreenshotItem[]) => void;
}

export function ScreenshotViewer(props: Props) {
  const { items, index, profileId, onShow } = props;
  const item = items[index];
  const offset = Math.max(0, Math.min(items.length - 9, index - 4));
  return (
    <section className="shot-viewer" aria-label="Просмотр оригинала">
      <div className="shot-tools">
        <button type="button" onClick={props.onBack} className="shot-back" title="Все снимки (Esc)">
          <ArrowLeft />
          Все снимки
        </button>
        <span className="shot-count" aria-live="polite">
          {index + 1} / {items.length}
        </span>
        <span className="shot-name" title={item.filename}>
          {item.filename}
        </span>
        <div className="shot-actions">
          {props.copy}
          <button
            type="button"
            disabled={props.disabled}
            aria-label="Скопировать в папку"
            title="Скопировать файл в папку"
            onClick={() => props.onAction('export', [item])}
          >
            <Download />
          </button>
          <button
            type="button"
            disabled={props.disabled}
            aria-label="Переместить"
            title="Переместить файл в другую папку"
            onClick={() => props.onAction('move', [item])}
          >
            <FolderInput />
          </button>
          <button
            type="button"
            disabled={props.disabled}
            aria-label="Показать файл"
            title={props.isMac ? 'Показать в Finder' : 'Показать в Проводнике'}
            onClick={() => props.onAction('reveal', [item])}
          >
            <FolderSearch />
          </button>
          <button
            type="button"
            disabled={props.disabled}
            aria-label="Открыть в приложении"
            title="Открыть в системном приложении"
            onClick={() => props.onAction('open', [item])}
          >
            <ExternalLink />
          </button>
        </div>
      </div>
      <Original key={photoId(item)} {...props} />
      {items.length > 1 && (
        <div className="shot-strip" aria-label="Лента снимков">
          {items.slice(offset, offset + 9).map((photo, i) => (
            <button
              type="button"
              key={photoId(photo)}
              onClick={() => onShow(offset + i)}
              draggable
              onDragStart={(event) => props.onDrag(event, photo)}
              title={photo.filename}
              aria-label={photo.filename}
              aria-current={i + offset === index ? 'true' : undefined}
            >
              <Thumbnail item={photo} profileId={profileId} />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function Original({ profileId, items, index, onDrag, onShow, onAction }: Props) {
  const item = items[index];
  const { url, broken, onError } = useScreenshot(item, profileId, 'original');
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const center = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const fit = size.w && view.w ? Math.min(view.w / size.w, view.h / size.h, 1) : 1;
  const scale = zoom ?? fit;
  const zmin = Math.min(0.125, fit);
  const w = Math.round(size.w * scale),
    h = Math.round(size.h * scale);
  const scrollable = w > view.w || h > view.h;
  useLayoutEffect(() => {
    const el = viewport.current!;
    const resize = () => setView({ w: el.clientWidth, h: el.clientHeight });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = viewport.current!;
    const target = center.current;
    if (!target) return;
    el.scrollLeft = target.x * w - target.left;
    el.scrollTop = target.y * h - target.top;
    center.current = null;
  }, [w, h]);
  const change = (level: number | null, clientX?: number, clientY?: number) => {
    const el = viewport.current!;
    const box = el.getBoundingClientRect();
    const left = clientX == null ? el.clientWidth / 2 : clientX - box.left;
    const top = clientY == null ? el.clientHeight / 2 : clientY - box.top;
    const fraction = (n: number) => Math.min(1, Math.max(0, n));
    center.current =
      level && w && h
        ? {
            x: fraction((el.scrollLeft + left - Math.max(0, (el.clientWidth - w) / 2)) / w),
            y: fraction((el.scrollTop + top - Math.max(0, (el.clientHeight - h) / 2)) / h),
            left,
            top,
          }
        : null;
    if (level == null) el.scrollTo(0, 0);
    setZoom(level == null ? null : Math.min(5, Math.max(zmin, level)));
  };
  // The default React wheel listener is passive. Consume the event here so the
  // native scrollbars cannot also move the image out from under the pointer.
  useLayoutEffect(() => {
    const el = viewport.current!;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY || !size.w || pan.current) return;
      event.preventDefault();
      const pixels =
        event.deltaY * (event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? el.clientHeight : 1);
      const step = Math.min(0.35, Math.max(-0.35, pixels * (event.ctrlKey ? 0.012 : 0.002)));
      change(scale * Math.exp(-step), event.clientX, event.clientY);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
  return (
    <>
      <div className="shot-stage">
        <div
          className="shot-viewport"
          ref={viewport}
          data-pan={scrollable}
          onDoubleClick={(e) => {
            if (size.w) change(zoom == null ? 1 : null, e.clientX, e.clientY);
          }}
          onPointerDown={(e) => {
            if (!scrollable || e.button !== 0) return;
            const el = e.currentTarget;
            pan.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
            el.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!pan.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            e.currentTarget.scrollLeft = pan.current.left + pan.current.x - e.clientX;
            e.currentTarget.scrollTop = pan.current.top + pan.current.y - e.clientY;
          }}
          onLostPointerCapture={() => {
            pan.current = null;
          }}
        >
          {broken ? (
            <div role="alert" className="shot-issue">
              <ImageOff />
              Не удалось открыть снимок.
              <button type="button" onClick={() => onAction('reveal', [item])}>
                Показать файл
              </button>
            </div>
          ) : !url ? (
            <span className="shot-muted" role="status">
              Загрузка оригинала…
            </span>
          ) : (
            <img
              className="shot-original"
              src={url}
              alt={item.filename}
              onError={onError}
              onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              draggable={!scrollable}
              onDragStart={(e) => onDrag(e, item)}
              style={{ width: w, height: h, visibility: size.w ? 'visible' : 'hidden' }}
            />
          )}
        </div>
        {items.length > 1 && (
          <>
            <button
              type="button"
              className="shot-prev"
              aria-label="Предыдущий снимок"
              title="Предыдущий (←)"
              onClick={() => onShow(index - 1)}
            >
              <ChevronLeft />
            </button>
            <button
              type="button"
              className="shot-next"
              aria-label="Следующий снимок"
              title="Следующий (→)"
              onClick={() => onShow(index + 1)}
            >
              <ChevronRight />
            </button>
          </>
        )}
      </div>
      <div className="shot-under">
        <span className="shot-resolution">
          {size.w ? size.w + ' × ' + size.h + ' · ' : ''}
          {formatBytes(item.sizeBytes)}
        </span>
        <div className="shot-actions" role="group" aria-label="Масштаб снимка">
          <button
            type="button"
            aria-label="Уменьшить"
            disabled={scale <= zmin || !size.w}
            onClick={() => change(scale / 1.25)}
          >
            <Minus />
          </button>
          <button
            type="button"
            className="shot-percent"
            title="Исходный размер"
            aria-label="Масштаб 100%"
            disabled={!size.w}
            onClick={() => change(1)}
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            aria-label="Увеличить"
            disabled={scale >= 5 || !size.w}
            onClick={() => change(scale * 1.25)}
          >
            <Plus />
          </button>
          <button
            type="button"
            aria-pressed={zoom === null}
            aria-label="Вписать в окно"
            title="Вписать в окно"
            onClick={() => change(null)}
          >
            <Maximize />
          </button>
        </div>
        <span
          className="shot-grip"
          draggable
          onDragStart={(e) => onDrag(e, item)}
          title="Перетащите оригинал в папку или другое приложение"
        >
          <GripVertical size={16} />
          Перетащить файл
        </span>
      </div>
    </>
  );
}
