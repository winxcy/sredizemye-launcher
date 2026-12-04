import React, { useEffect, useRef, useState } from 'react';
import defaultBgImg from '../../../pack/branding/fortress.jpg';
import defaultBgVideo from '../../../pack/branding/fortress-loop.webm';

interface HeroBackgroundProps {
  imageUrl?: string;
  videoUrl?: string;
  paused?: boolean;
}

const HERO_MEDIA_CLASS =
  'absolute inset-0 w-full h-full object-cover object-center scale-[1.01] brightness-[1.1] contrast-[1.05] saturate-[1.08]';

function isVideoAssetUrl(url?: string): boolean {
  return Boolean(url && /\.(webm|mp4|ogv)(\?.*|#.*)?$/i.test(url.trim()));
}

function isDefaultFortressImage(url?: string): boolean {
  return !url || /\/fortress\.(jpg|jpeg|png|webp)(\?.*|#.*)?$/i.test(url.trim());
}

export const HeroBackground: React.FC<HeroBackgroundProps> = ({
  imageUrl,
  videoUrl,
  paused = false,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  const [docHidden, setDocHidden] = useState<boolean>(
    typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false,
  );

  // Resolve static fallback image
  const desiredImageSrc = imageUrl && !isVideoAssetUrl(imageUrl) ? imageUrl : defaultBgImg;
  const [imgSrc, setImgSrc] = useState<string>(desiredImageSrc);

  // Resolve desired video source:
  // - Explicit videoUrl from manifest takes precedence (empty string disables video)
  // - Video URL passed via imageUrl is also supported
  // - Default fortress image (or pre-manifest startup) uses the bundled fortress loop
  const desiredVideoSrc: string | null =
    videoUrl !== undefined
      ? videoUrl.trim() || null
      : isVideoAssetUrl(imageUrl)
        ? imageUrl!.trim()
        : isDefaultFortressImage(imageUrl)
          ? defaultBgVideo
          : null;

  const [activeVideoSrc, setActiveVideoSrc] = useState<string | null>(desiredVideoSrc);
  const [videoReady, setVideoReady] = useState(false);

  useEffect(() => {
    setImgSrc(desiredImageSrc);
  }, [desiredImageSrc]);

  useEffect(() => {
    setActiveVideoSrc(desiredVideoSrc);
    setVideoReady(false);
  }, [desiredVideoSrc]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVis = () => setDocHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const shouldPause = paused || docHidden || reducedMotion;

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !activeVideoSrc || reducedMotion) return;
    if (shouldPause) {
      el.pause();
    } else {
      el.play().catch(() => {
        // Autoplay may still be pending initial load; onCanPlay will retry.
      });
    }
  }, [shouldPause, activeVideoSrc, reducedMotion]);

  const handleVideoError = () => {
    // If remote video failed (e.g. offline), fall back to the bundled fortress loop when applicable
    if (
      activeVideoSrc &&
      activeVideoSrc !== defaultBgVideo &&
      (isDefaultFortressImage(imageUrl) || /fortress-loop\.(webm|mp4)/i.test(activeVideoSrc))
    ) {
      setVideoReady(false);
      setActiveVideoSrc(defaultBgVideo);
      return;
    }
    setVideoReady(false);
    setActiveVideoSrc(null);
  };

  return (
    <>
      <img
        src={imgSrc}
        alt=""
        aria-hidden="true"
        onError={() => {
          if (imgSrc !== defaultBgImg) setImgSrc(defaultBgImg);
        }}
        className={HERO_MEDIA_CLASS}
      />

      {!reducedMotion && activeVideoSrc && (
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
};
