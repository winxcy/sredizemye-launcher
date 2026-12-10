import React, { useEffect, useRef, useState } from 'react';
import defaultBgImg from '../../../pack/branding/fortress.jpg';
import defaultBgVideo from '../../../pack/branding/fortress-loop.webm';

export type TimeOfDayPhase = 'dawn' | 'day' | 'sunset' | 'night';

interface HeroBackgroundProps {
  imageUrl?: string;
  videoUrl?: string;
  feedBaseUrl?: string;
  timeOfDayEnabled?: boolean;
  paused?: boolean;
  unmountVideo?: boolean;
}

const HERO_MEDIA_CLASS =
  'absolute inset-0 w-full h-full object-cover object-center scale-[1.01]';

function getLocalTimePhase(now = new Date()): TimeOfDayPhase {
  const hour = now.getHours();
  if (hour >= 5 && hour < 9) return 'dawn';
  if (hour >= 9 && hour < 17) return 'day';
  if (hour >= 17 && hour < 21) return 'sunset';
  return 'night';
}

function isVideoAssetUrl(url?: string): boolean {
  return Boolean(url && /\.(webm|mp4|ogv)(\?.*|#.*)?$/i.test(url.trim()));
}

function isDefaultFortressImage(url?: string): boolean {
  return !url || /\/fortress\.(jpg|jpeg|png|webp)(\?.*|#.*)?$/i.test(url.trim());
}

function isDefaultFortressVideo(url?: string): boolean {
  return Boolean(url && /\/fortress-loop\.(webm|mp4)(\?.*|#.*)?$/i.test(url.trim()));
}

function buildTimeOfDayVideoUrl(feedBaseUrl: string | undefined, phase: TimeOfDayPhase): string | null {
  const cleanBase = feedBaseUrl?.trim().replace(/\/+$/, '');
  if (!cleanBase || !/^https?:\/\//i.test(cleanBase)) return null;
  return `${cleanBase}/branding/time-of-day/${phase}.webm`;
}

export const HeroBackground: React.FC<HeroBackgroundProps> = React.memo(({
  imageUrl,
  videoUrl,
  feedBaseUrl,
  timeOfDayEnabled = true,
  paused = false,
  unmountVideo = false,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  const [docHidden, setDocHidden] = useState<boolean>(
    typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false,
  );
  const [winBlurred, setWinBlurred] = useState<boolean>(
    typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? !document.hasFocus() : false,
  );
  const [phase, setPhase] = useState<TimeOfDayPhase>(() => getLocalTimePhase());

  // Periodically update local time-of-day phase when enabled & not paused
  useEffect(() => {
    if (!timeOfDayEnabled || paused) return;
    setPhase(getLocalTimePhase());
    const id = setInterval(() => {
      setPhase(getLocalTimePhase());
    }, 5 * 60 * 1000);
    return () => clearInterval(id);
  }, [timeOfDayEnabled, paused]);

  // Resolve static fallback image without re-downloading bundled fortress.jpg from remote
  const desiredImageSrc =
    imageUrl && !isVideoAssetUrl(imageUrl) && !isDefaultFortressImage(imageUrl)
      ? imageUrl.trim()
      : defaultBgImg;
  const [imgSrc, setImgSrc] = useState<string>(desiredImageSrc);

  // Resolve desired video source:
  // - Explicit empty videoUrl disables video completely
  // - Custom admin videoUrl takes precedence
  // - Default fortress branding uses on-demand time-of-day WebM (when enabled + feedBaseUrl available)
  //   with graceful fallback to bundled fortress-loop.webm (avoiding redundant remote download!)
  const timeOfDayUrl = timeOfDayEnabled ? buildTimeOfDayVideoUrl(feedBaseUrl, phase) : null;
  let desiredVideoSrc: string | null = null;
  if (videoUrl !== undefined) {
    const trimmed = videoUrl.trim();
    if (!trimmed) {
      desiredVideoSrc = null;
    } else if (isDefaultFortressVideo(trimmed)) {
      desiredVideoSrc = timeOfDayUrl ?? defaultBgVideo;
    } else {
      desiredVideoSrc = trimmed;
    }
  } else if (isVideoAssetUrl(imageUrl)) {
    desiredVideoSrc = imageUrl!.trim();
  } else if (isDefaultFortressImage(imageUrl)) {
    desiredVideoSrc = timeOfDayUrl ?? defaultBgVideo;
  }

  const [activeVideoSrc, setActiveVideoSrc] = useState<string | null>(desiredVideoSrc);
  const [videoReady, setVideoReady] = useState(false);
  const [hideStaticImg, setHideStaticImg] = useState(false);

  useEffect(() => {
    setImgSrc(desiredImageSrc);
  }, [desiredImageSrc]);

  useEffect(() => {
    setActiveVideoSrc(desiredVideoSrc);
    setVideoReady(false);
    setHideStaticImg(false);
  }, [desiredVideoSrc]);

  // Once opaque video fade-in completes, unmount static fallback image to avoid double compositing
  useEffect(() => {
    if (!videoReady || reducedMotion || !activeVideoSrc || unmountVideo) {
      setHideStaticImg(false);
      return;
    }
    const id = setTimeout(() => setHideStaticImg(true), 550);
    return () => clearTimeout(id);
  }, [videoReady, reducedMotion, activeVideoSrc, unmountVideo]);

  useEffect(() => {
    if (unmountVideo) {
      setVideoReady(false);
      setHideStaticImg(false);
    }
  }, [unmountVideo]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const onVis = () => setDocHidden(document.visibilityState === 'hidden');
    const onBlur = () => setWinBlurred(true);
    const onFocus = () => setWinBlurred(false);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const shouldPause = paused || docHidden || winBlurred || reducedMotion || unmountVideo;

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !activeVideoSrc || reducedMotion) return;
    if (shouldPause) {
      el.pause();
    } else {
      el.play().catch(() => {
        // Autoplay may still be pending initial load; onLoadedData will retry.
      });
    }
  }, [shouldPause, activeVideoSrc, reducedMotion]);

  const handleVideoError = () => {
    // If remote/time-of-day video failed (offline / 404), fall back cleanly to bundled fortress loop
    if (
      activeVideoSrc &&
      activeVideoSrc !== defaultBgVideo &&
      (isDefaultFortressImage(imageUrl) ||
        isDefaultFortressVideo(videoUrl) ||
        /\/branding\/time-of-day\/(dawn|day|sunset|night)\.webm/i.test(activeVideoSrc) ||
        /fortress-loop\.(webm|mp4)/i.test(activeVideoSrc))
    ) {
      setVideoReady(false);
      setHideStaticImg(false);
      setActiveVideoSrc(defaultBgVideo);
      return;
    }
    setVideoReady(false);
    setHideStaticImg(false);
    setActiveVideoSrc(null);
  };

  return (
    <>
      {!hideStaticImg && (
        <img
          src={imgSrc}
          alt=""
          aria-hidden="true"
          onError={() => {
            if (imgSrc !== defaultBgImg) setImgSrc(defaultBgImg);
          }}
          className={HERO_MEDIA_CLASS}
        />
      )}

      {!reducedMotion && !unmountVideo && activeVideoSrc && (
        <video
          ref={videoRef}
          key={activeVideoSrc}
          src={activeVideoSrc}
          poster={imgSrc}
          autoPlay={!shouldPause}
          loop
          muted
          playsInline
          preload="auto"
          disablePictureInPicture
          disableRemotePlayback
          aria-hidden="true"
          tabIndex={-1}
          onLoadedData={() => {
            setVideoReady(true);
            if (!shouldPause) {
              videoRef.current?.play().catch(() => {});
            }
          }}
          onError={handleVideoError}
          className={`${HERO_MEDIA_CLASS} pointer-events-none transition-opacity duration-500 ${
            videoReady ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </>
  );
});
