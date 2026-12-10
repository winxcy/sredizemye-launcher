import React, { useEffect, useRef, useState } from 'react';
import { SkinViewer, IdleAnimation } from 'skinview3d';
import { createDefaultRangerSkinDataUrl } from '../utils/minecraft-skin-sprites';

interface Props {
  skinDataUrl?: string;
  capeDataUrl?: string;
  model?: 'classic' | 'slim';
  width?: number;
  height?: number;
  paused?: boolean;
  onDoubleClick?: () => void;
}

const BASE_YAW = 0.36; // ~21° three-quarter angle
const SWAY_AMPLITUDE = 0.38; // ±22° gentle breathing sway around 3/4 pose

let cachedFallbackSkin: string | null = null;
function getFallbackSkin(): string {
  if (!cachedFallbackSkin && typeof document !== 'undefined') {
    cachedFallbackSkin = createDefaultRangerSkinDataUrl();
  }
  return cachedFallbackSkin ?? '';
}

const Fallback2DHead: React.FC<{
  skinSrc: string;
  width: number;
  height: number;
  onDoubleClick?: () => void;
}> = ({ skinSrc, width, height, onDoubleClick }) => {
  const headCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = headCanvasRef.current;
    if (!canvas || !skinSrc) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 8, 8, 8, 8, 4, 4, 88, 88);
      if (img.width >= 64) {
        ctx.drawImage(img, 40, 8, 8, 8, 0, 0, 96, 96);
      }
    };
    img.src = skinSrc;
    return () => {
      cancelled = true;
      img.onload = null;
    };
  }, [skinSrc]);

  return (
    <div
      style={{ width, height }}
      onDoubleClick={onDoubleClick}
      title="2× клик — мини-игра"
      className="flex flex-col items-center justify-center gap-2 text-center p-3 cursor-pointer"
    >
      <canvas
        ref={headCanvasRef}
        width={96}
        height={96}
        className="w-24 h-24 border border-white/15 bg-[#111514]"
        style={{ imageRendering: 'pixelated' }}
      />
      <span className="text-[10px] text-zinc-400">2D-превью скина</span>
    </div>
  );
};

export const SkinViewer3D: React.FC<Props> = React.memo(({
  skinDataUrl,
  capeDataUrl,
  model = 'classic',
  width = 180,
  height = 200,
  paused = false,
  onDoubleClick,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewerRef = useRef<SkinViewer | null>(null);
  const skinLoadGenRef = useRef(0);
  const capeLoadGenRef = useRef(0);
  const lastAppliedSkinRef = useRef<string | null>(null);
  const userInteractedRef = useRef(false);
  const swayPhaseSecRef = useRef(0);
  const [webglFailed, setWebglFailed] = useState(false);
  const [userInteracted, setUserInteracted] = useState(false);
  const [docHidden, setDocHidden] = useState<boolean>(
    typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false,
  );
  const [winBlurred, setWinBlurred] = useState<boolean>(
    typeof document !== 'undefined' && typeof document.hasFocus === 'function' ? !document.hasFocus() : false,
  );
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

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

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const effectivePaused = paused || docHidden || winBlurred;

  // Create WebGL SkinViewer only on mount or canvas dimension changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onPointerDown = () => {
      if (!userInteractedRef.current) {
        userInteractedRef.current = true;
        setUserInteracted(true);
      }
    };
    canvas.addEventListener('pointerdown', onPointerDown);

    try {
      const viewer = new SkinViewer({
        canvas,
        width,
        height,
      });
      // Cap HiDPI pixel ratio to 1.5x for this small 170x215 sidebar widget to cut Retina/4K GPU load
      viewer.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      viewer.zoom = 0.88;
      viewer.fov = 46;
      // Keep character in a flattering front 3/4 pose — never auto-spin 360° edge-on
      viewer.playerObject.rotation.y = BASE_YAW;
      viewer.autoRotate = false;
      viewer.controls.enableZoom = false;
      viewer.controls.enablePan = false;
      viewerRef.current = viewer;
      lastAppliedSkinRef.current = null;
      setWebglFailed(false);

      return () => {
        canvas.removeEventListener('pointerdown', onPointerDown);
        skinLoadGenRef.current++;
        capeLoadGenRef.current++;
        lastAppliedSkinRef.current = null;
        viewer.dispose();
        viewerRef.current = null;
      };
    } catch {
      canvas.removeEventListener('pointerdown', onPointerDown);
      setWebglFailed(true);
      return undefined;
    }
  }, [width, height]);

  // Toggle idle animation when reduced-motion changes
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || webglFailed) return;
    viewer.animation = reducedMotion ? null : new IdleAnimation();
  }, [reducedMotion, webglFailed, width, height]);

  // Pause / resume WebGL render loop cleanly when game is running, modal/map is open, window is hidden/blurred, or reduced-motion is static
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || webglFailed) return;
    const shouldPause = effectivePaused || (reducedMotion && !userInteracted);
    viewer.renderPaused = shouldPause;
    if (shouldPause) {
      viewer.render();
    }
  }, [effectivePaused, reducedMotion, userInteracted, webglFailed, width, height]);

  // Gentle 3/4 breathing sway — stops completely when paused, hidden, reducedMotion, or after user drags
  useEffect(() => {
    if (webglFailed || effectivePaused || reducedMotion || userInteracted) return;
    const viewer = viewerRef.current;
    if (!viewer) return;

    let swayRaf = 0;
    let lastNow = performance.now();
    const tick = (now: number) => {
      if (userInteractedRef.current || !viewerRef.current) return;
      const dt = Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
      lastNow = now;
      swayPhaseSecRef.current += dt;
      viewerRef.current.playerObject.rotation.y =
        BASE_YAW + Math.sin(swayPhaseSecRef.current * 0.55) * SWAY_AMPLITUDE;
      swayRaf = requestAnimationFrame(tick);
    };
    swayRaf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(swayRaf);
    };
  }, [webglFailed, effectivePaused, reducedMotion, userInteracted, width, height]);

  // Load skin once per unique (src, model) without double-loading on mount
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || webglFailed) return;
    const src = skinDataUrl || getFallbackSkin();
    if (!src) return;
    const skinKey = `${model}:${src}`;
    if (lastAppliedSkinRef.current === skinKey) return;

    const gen = ++skinLoadGenRef.current;
    viewer
      .loadSkin(src, { model: model === 'slim' ? 'slim' : 'default' })
      .then(() => {
        if (gen !== skinLoadGenRef.current || viewerRef.current !== viewer) return;
        lastAppliedSkinRef.current = skinKey;
        if (viewer.renderPaused) {
          viewer.render();
        }
      })
      .catch(() => {
        if (gen !== skinLoadGenRef.current || viewerRef.current !== viewer) return;
        const fallback = getFallbackSkin();
        if (src !== fallback && fallback) {
          viewer.loadSkin(fallback, { model: 'default' }).catch(() => {});
        }
      });
  }, [skinDataUrl, model, webglFailed, width, height]);

  // Load or clear cape independently with its own generation guard
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || webglFailed) return;
    const gen = ++capeLoadGenRef.current;
    if (capeDataUrl) {
      viewer
        .loadCape(capeDataUrl)
        .then(() => {
          if (gen !== capeLoadGenRef.current || viewerRef.current !== viewer) return;
          if (viewer.renderPaused) {
            viewer.render();
          }
        })
        .catch(() => {});
    } else {
      viewer.loadCape(null);
      if (viewer.renderPaused) {
        viewer.render();
      }
    }
  }, [capeDataUrl, webglFailed, width, height]);

  if (webglFailed) {
    return (
      <Fallback2DHead
        skinSrc={skinDataUrl || getFallbackSkin()}
        width={width}
        height={height}
        onDoubleClick={onDoubleClick}
      />
    );
  }

  return (
    <div
      className="relative flex items-center justify-center select-none"
      onDoubleClick={onDoubleClick}
    >
      <canvas
        ref={canvasRef}
        className="cursor-grab active:cursor-grabbing"
        title="Потяните, чтобы покрутить · 2× клик — мини-игра"
      />
    </div>
  );
});
