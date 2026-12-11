import React, { useCallback, useEffect, useRef, useState } from 'react';
import defaultBgImg from '../../../pack/branding/fortress.jpg';
import defaultBgVideo from '../../../pack/branding/fortress-loop.webm';
import {
  HeroVideoUpscaler,
  stepPllDisplayPos,
  type PllClockState,
} from '../utils/hero-video-upscaler';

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
  'absolute inset-0 w-full h-full object-cover object-center';

interface VideoFrameCallbackMeta {
  mediaTime: number;
  presentedFrames?: number;
}

type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: VideoFrameCallbackMeta) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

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

function isTimeOfDayVideoUrl(url: string): boolean {
  return /\/branding\/time-of-day\/(dawn|day|sunset|night)\.webm(\?.*|#.*)?$/i.test(url);
}

function isCrossOriginHttpUrl(url: string | null): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (typeof window === 'undefined' || !window.location?.origin) return true;
  try {
    return new URL(url, window.location.href).origin !== window.location.origin;
  } catch {
    return true;
  }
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
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const upscalerRef = useRef<HeroVideoUpscaler | null>(null);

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
  const [canvasReady, setCanvasReady] = useState(false);
  const [webglEnabled, setWebglEnabled] = useState(true);
  const [corsDisabled, setCorsDisabled] = useState(false);
  const [hideStaticImg, setHideStaticImg] = useState(false);

  const shouldMountVideo = !reducedMotion && !unmountVideo && Boolean(activeVideoSrc);
  const useWebglCanvas = shouldMountVideo && webglEnabled && !corsDisabled;
  const needsCrossOrigin = isCrossOriginHttpUrl(activeVideoSrc) && !corsDisabled;
  const mediaReady = useWebglCanvas ? canvasReady : videoReady;

  useEffect(() => {
    setImgSrc(desiredImageSrc);
  }, [desiredImageSrc]);

  useEffect(() => {
    setActiveVideoSrc(desiredVideoSrc);
    setVideoReady(false);
    setCanvasReady(false);
    setCorsDisabled(false);
    setHideStaticImg(false);
    upscalerRef.current?.resetTemporalHistory();
  }, [desiredVideoSrc]);

  // Once opaque video/canvas fade-in completes, unmount static fallback image to avoid double compositing
  useEffect(() => {
    if (!mediaReady || reducedMotion || !activeVideoSrc || unmountVideo) {
      setHideStaticImg(false);
      return;
    }
    const id = setTimeout(() => setHideStaticImg(true), 550);
    return () => clearTimeout(id);
  }, [mediaReady, reducedMotion, activeVideoSrc, unmountVideo]);

  useEffect(() => {
    if (unmountVideo) {
      setVideoReady(false);
      setCanvasReady(false);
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

  const failWebglFallback = useCallback(() => {
    if (upscalerRef.current) {
      upscalerRef.current.dispose(false);
      upscalerRef.current = null;
    }
    setCanvasReady(false);
    setWebglEnabled(false);
  }, []);

  const renderSingleFrame = useCallback(() => {
    const upscaler = upscalerRef.current;
    const video = videoRef.current;
    if (!upscaler || !video) return;

    const status = upscaler.renderFrame(video);
    if (status === 'ok') {
      setCanvasReady((prev) => (prev ? prev : true));
    } else if (status === 'fatal') {
      failWebglFallback();
    }
  }, [failWebglFallback]);

  // Initialize / dispose WebGL FSR 1.0 + Cubic B-Spline upscaler lifecycle alongside the mounted canvas
  useEffect(() => {
    if (!useWebglCanvas) {
      if (upscalerRef.current) {
        upscalerRef.current.dispose(false);
        upscalerRef.current = null;
      }
      setCanvasReady(false);
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;

    const upscaler = HeroVideoUpscaler.create(canvas);
    if (!upscaler) {
      setWebglEnabled(false);
      return;
    }
    upscalerRef.current = upscaler;

    const onContextLost = (e: Event) => {
      e.preventDefault();
      failWebglFallback();
    };
    canvas.addEventListener('webglcontextlost', onContextLost);

    const onResize = () => {
      renderSingleFrame();
    };
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            onResize();
          })
        : null;
    ro?.observe(canvas);
    window.addEventListener('resize', onResize);

    // If video already had decoded data ready (e.g. cached), render immediately
    renderSingleFrame();

    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      // Delete FBOs, textures, buffers & shader programs without poisoning StrictMode canvas reuse
      upscaler.dispose(false);
      if (upscalerRef.current === upscaler) {
        upscalerRef.current = null;
      }
    };
  }, [useWebglCanvas, renderSingleFrame, failWebglFallback]);

  // Play/pause control on underlying <video>
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !activeVideoSrc || reducedMotion || unmountVideo) return;
    if (shouldPause) {
      el.pause();
    } else {
      el.play().catch(() => {
        // Autoplay may still be pending initial load; onLoadedData will retry.
      });
    }
  }, [shouldPause, activeVideoSrc, reducedMotion, unmountVideo, corsDisabled]);

  // Decoupled 2-clock render pump:
  //   1) Video-frame clock (`requestVideoFrameCallback`, e.g. 24 fps): uploads new frame & runs EASU + RCAS into 5-frame ring
  //   2) Display-VSync clock (`requestAnimationFrame`, 60/120/144 Hz): advances centered PLL & presents C² Cubic B-Spline (~0.04 ms GPU)
  // Both clocks stop completely when paused/blurred/hidden (0% GPU/CPU).
  useEffect(() => {
    if (!useWebglCanvas) return;
    const video = videoRef.current as VideoWithFrameCallback | null;
    if (!video) return;

    if (shouldPause) {
      renderSingleFrame();
      return;
    }

    let cancelled = false;
    let vfcHandle: number | null = null;
    let rafHandle: number | null = null;

    let lastMediaTime = -1;
    let frameDurationSec = 1 / 24;
    let hasVfcTiming = false;
    let pushCount = 0;
    let lastPushTs = typeof performance !== 'undefined' ? performance.now() : 0;
    let lastRafTs: number | null = null;
    const pll: PllClockState = { displayPos: 0, initialized: false };

    const pushDecodedFrame = (mediaTime: number, nowTs: number) => {
      const upscaler = upscalerRef.current;
      if (!upscaler) return;
      const status = upscaler.pushVideoFrame(video);
      if (status === 'ok') {
        setCanvasReady((prev) => (prev ? prev : true));
        lastMediaTime = mediaTime;
        pushCount++;
        lastPushTs = nowTs;
      } else if (status === 'fatal') {
        cancelled = true;
        failWebglFallback();
      }
    };

    // Prime initial frame immediately if video is already decoded
    if (video.readyState >= 2 && !upscalerRef.current?.hasPrimedFrame()) {
      renderSingleFrame();
    }

    if (typeof video.requestVideoFrameCallback === 'function') {
      const onVideoFrame = (now: number, meta: VideoFrameCallbackMeta) => {
        if (cancelled) return;
        const m = meta.mediaTime;
        const delta = m - lastMediaTime;
        const isNewFrame = !hasVfcTiming || Math.abs(delta) > 1e-4;

        if (isNewFrame) {
          if (hasVfcTiming && delta > 0.008 && delta < 0.12) {
            frameDurationSec = frameDurationSec * 0.8 + delta * 0.2;
          }
          hasVfcTiming = true;
          pushDecodedFrame(m, now);
        }

        if (!cancelled && typeof video.requestVideoFrameCallback === 'function') {
          vfcHandle = video.requestVideoFrameCallback(onVideoFrame);
        }
      };
      vfcHandle = video.requestVideoFrameCallback(onVideoFrame);
    }

    const onDisplayVsync = (ts: number) => {
      if (cancelled) return;
      const upscaler = upscalerRef.current;
      if (upscaler) {
        // Fallback path if requestVideoFrameCallback is unavailable
        if (typeof video.requestVideoFrameCallback !== 'function' && video.readyState >= 2) {
          const ct = video.currentTime;
          if (Math.abs(ct - lastMediaTime) > 1e-4) {
            pushDecodedFrame(ct, ts);
          }
        }

        if (upscaler.hasPrimedFrame()) {
          // Disable temporal interpolation automatically if source is already >= 48 fps
          const enableInterp = hasVfcTiming && pushCount > 0 && frameDurationSec > 1 / 48;
          let relPos = 1;
          if (enableInterp) {
            const dtSec = lastRafTs !== null ? (ts - lastRafTs) / 1000 : 0;
            const elapsedSincePushSec = (ts - lastPushTs) / 1000;
            relPos = stepPllDisplayPos(pll, dtSec, pushCount, elapsedSincePushSec, frameDurationSec);
          }
          lastRafTs = ts;
          const status = upscaler.present(relPos, enableInterp);
          if (status === 'fatal') {
            cancelled = true;
            failWebglFallback();
            return;
          }
        }
      }
      if (!cancelled) {
        rafHandle = requestAnimationFrame(onDisplayVsync);
      }
    };
    rafHandle = requestAnimationFrame(onDisplayVsync);

    return () => {
      cancelled = true;
      if (vfcHandle !== null && typeof video.cancelVideoFrameCallback === 'function') {
        video.cancelVideoFrameCallback(vfcHandle);
      }
      if (rafHandle !== null) {
        cancelAnimationFrame(rafHandle);
      }
    };
  }, [useWebglCanvas, shouldPause, activeVideoSrc, renderSingleFrame, failWebglFallback]);

  const handleVideoError = () => {
    // If a custom cross-origin video failed with CORS enabled, retry once without CORS (native <video> fallback)
    if (
      activeVideoSrc &&
      needsCrossOrigin &&
      !isTimeOfDayVideoUrl(activeVideoSrc) &&
      !isDefaultFortressVideo(activeVideoSrc)
    ) {
      setVideoReady(false);
      setCanvasReady(false);
      setHideStaticImg(false);
      setCorsDisabled(true);
      return;
    }

    // If remote/time-of-day video failed (offline / 404), fall back cleanly to bundled fortress loop
    if (
      activeVideoSrc &&
      activeVideoSrc !== defaultBgVideo &&
      (isDefaultFortressImage(imageUrl) ||
        isDefaultFortressVideo(videoUrl) ||
        isTimeOfDayVideoUrl(activeVideoSrc) ||
        isDefaultFortressVideo(activeVideoSrc))
    ) {
      setVideoReady(false);
      setCanvasReady(false);
      setCorsDisabled(false);
      setHideStaticImg(false);
      setActiveVideoSrc(defaultBgVideo);
      return;
    }
    setVideoReady(false);
    setCanvasReady(false);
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

      {shouldMountVideo && activeVideoSrc && (
        <>
          <video
            ref={videoRef}
            key={`${activeVideoSrc}:${corsDisabled ? 'nocors' : 'cors'}`}
            src={activeVideoSrc}
            crossOrigin={needsCrossOrigin ? 'anonymous' : undefined}
            poster={useWebglCanvas ? undefined : imgSrc}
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
              if (useWebglCanvas) {
                upscalerRef.current?.resetTemporalHistory();
                renderSingleFrame();
              }
              if (!shouldPause) {
                videoRef.current?.play().catch(() => {});
              }
            }}
            onSeeked={() => {
              if (useWebglCanvas) {
                upscalerRef.current?.resetTemporalHistory();
                renderSingleFrame();
              }
            }}
            onError={handleVideoError}
            className={
              useWebglCanvas
                ? `${HERO_MEDIA_CLASS} opacity-0 pointer-events-none`
                : `${HERO_MEDIA_CLASS} pointer-events-none transition-opacity duration-500 ${
                    videoReady ? 'opacity-100' : 'opacity-0'
                  }`
            }
          />

          {useWebglCanvas && (
            <canvas
              ref={canvasRef}
              aria-hidden="true"
              tabIndex={-1}
              className={`absolute inset-0 w-full h-full pointer-events-none transition-opacity duration-500 ${
                canvasReady ? 'opacity-100' : 'opacity-0'
              }`}
            />
          )}
        </>
      )}
    </>
  );
});
