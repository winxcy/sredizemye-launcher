import { useEffect, useRef, useState } from 'react';
import type { ScreenshotItem } from '../../shared/types';

export const photoId = (item: ScreenshotItem) => [item.filename, item.sizeBytes, item.mtimeMs].join('/');

type Variant = 'thumbnail' | 'original';
type Job = {
  run: () => Promise<Blob>;
  resolve: (blob: Blob) => void;
  reject: (err: unknown) => void;
  cancelled: () => boolean;
};

// Keep originals ahead of the thumbnail queue. Skip requests for rows that have
// already scrolled away. Cache compressed thumbnails, never decoded full images.
const jobs: Job[] = [];
let active = 0;
const thumbnails = new Map<string, Blob>();
let memory = 0;

function next() {
  while (active < 3 && jobs.length) {
    const job = jobs.shift()!;
    if (job.cancelled()) {
      job.reject(new Error('cancelled'));
      continue;
    }
    active++;
    void job
      .run()
      .then(job.resolve, job.reject)
      .finally(() => {
        active--;
        next();
      });
  }
}

export function readPhoto(
  item: ScreenshotItem,
  variant: Variant,
  profileId: string | undefined,
  cancelled = () => false,
): Promise<Blob> {
  const key = JSON.stringify([profileId, photoId(item)]);
  const cache = variant === 'thumbnail';
  const cached = cache && thumbnails.get(key);
  if (cached) {
    thumbnails.delete(key);
    thumbnails.set(key, cached);
    return Promise.resolve(cached);
  }
  return new Promise((resolve, reject) => {
    const run = async () => {
      const data = await window.sredizemye.screenshotBytes(item, variant, profileId);
      if (!data?.length) throw new Error('Нет изображения');
      const type = data[0] === 0x89 ? 'image/png' : data[0] === 0xff ? 'image/jpeg' : 'image/webp';
      const blob = new Blob([new Uint8Array(data)], { type });
      if (cache && !cancelled() && blob.size < 2 * 1024 * 1024 && !thumbnails.has(key)) {
        thumbnails.set(key, blob);
        memory += blob.size;
        while (thumbnails.size > 160 || memory > 28 * 1024 * 1024) {
          const oldest = thumbnails.keys().next().value!;
          memory -= thumbnails.get(oldest)!.size;
          thumbnails.delete(oldest);
        }
      }
      return blob;
    };
    const job = { run, resolve, reject, cancelled };
    if (cache) jobs.push(job);
    else jobs.unshift(job);
    next();
  });
}

export function useScreenshot(item: ScreenshotItem, profileId?: string, variant: Variant = 'thumbnail') {
  const ref = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string>();
  const [broken, setBroken] = useState(false);
  const id = photoId(item);
  useEffect(() => {
    let stopped = false;
    let objectUrl: string | undefined;
    let observer: IntersectionObserver | undefined;
    setBroken(false);
    setUrl(undefined);
    const fetch = () => {
      observer?.disconnect();
      void readPhoto(item, variant, profileId, () => stopped)
        .then(async (blob) => {
          if (stopped) return;
          objectUrl = URL.createObjectURL(blob);
          if (variant === 'thumbnail') {
            // A cache hit still has to be decoded. Let Chromium do that off
            // the paint path before swapping the placeholder for the photo.
            const preview = new Image();
            preview.src = objectUrl;
            await preview.decode();
            if (stopped) return;
          }
          setUrl(objectUrl);
        })
        .catch(() => {
          if (!stopped) setBroken(true);
        });
    };
    if (ref.current && variant === 'thumbnail' && 'IntersectionObserver' in window) {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) fetch();
        },
        { rootMargin: '220px' },
      );
      observer.observe(ref.current);
    } else fetch();
    return () => {
      stopped = true;
      observer?.disconnect();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [profileId, id, variant]);
  return { ref, url, broken, onError: () => setBroken(true) };
}

// Electron's native image decoder may not support the OS WebP codec.
// Use Chromium's decoder without resizing if the normal clipboard path fails.
export async function copyOriginal(item: ScreenshotItem, profileId?: string) {
  const result = await window.sredizemye.copyScreenshotToClipboard(item, profileId);
  if (result.ok) return;
  const bitmap = await createImageBitmap(await readPhoto(item, 'original', profileId));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(result.error);
    ctx.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(result.error))), 'image/png'),
    );
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } finally {
    bitmap.close();
  }
}
