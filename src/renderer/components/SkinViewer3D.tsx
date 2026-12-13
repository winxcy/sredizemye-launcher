import React, { useEffect, useRef, useState } from 'react';
import { SkinViewer } from 'skinview3d';
import { createDefaultRangerSkinDataUrl } from '../utils/minecraft-skin-sprites';
import { attachAvatarMotion, AvatarMotion } from '../utils/avatar-motion';
import { createAvatarStage } from '../utils/avatar-stage';
import { CanvasAvatar } from './CanvasAvatar';
import { attachHomeAvatar } from '../utils/home-avatar';
import { prepareEyes } from '../utils/avatar-eyes';

interface Props {
  skinDataUrl?: string;
  capeDataUrl?: string;
  model?: 'classic' | 'slim';
  width?: number;
  height?: number;
  paused?: boolean;
  home?: boolean;
  onDoubleClick?: () => void;
}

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
  home = false,
  onDoubleClick,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewerRef = useRef<SkinViewer | null>(null);
  const homeRef = useRef<ReturnType<typeof attachHomeAvatar> | null>(null);
  const skinLoadGenRef = useRef(0);
  const capeLoadGenRef = useRef(0);
  const lastAppliedSkinRef = useRef<string | null>(null);
  const eyesRef = useRef<ReturnType<typeof prepareEyes>>(null);
  const [webglFailed, setWebglFailed] = useState(false);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Create WebGL SkinViewer only on mount or canvas dimension changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let created: SkinViewer | undefined;
    try {
      const viewer = new SkinViewer({
        canvas,
        width,
        height,
        pixelRatio: Math.min(window.devicePixelRatio || 1, home ? 1.25 : 1.5),
        renderPaused: true,
        enableControls: !home,
        zoom: home ? 0.74 : 0.88,
        fov: home ? 33 : 46,
      });
      created = viewer;
      viewer.autoRotate = false;
      viewer.controls.enableZoom = false;
      viewer.controls.enablePan = false;
      const stage = home ? createAvatarStage(viewer) : null;
      if (stage) {
        homeRef.current = attachHomeAvatar(viewer, (motion, gaze, reduced) => {
          eyesRef.current?.(gaze);
          stage.update(motion, gaze.anger ?? 0, reduced);
          viewer.render();
        });
      }
      viewerRef.current = viewer;
      lastAppliedSkinRef.current = null;
      setWebglFailed(false);

      return () => {
        homeRef.current?.dispose();
        homeRef.current = null;
        stage?.dispose();
        eyesRef.current = null;
        skinLoadGenRef.current++;
        capeLoadGenRef.current++;
        lastAppliedSkinRef.current = null;
        viewer.dispose();
        viewerRef.current = null;
      };
    } catch {
      created?.dispose();
      setWebglFailed(true);
      return undefined;
    }
  }, [width, height, home]);

  // Use the viewer's own frame clock so gaze, joints and rendering pause together.
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || webglFailed) return;
    if (home) return;
    if (!reducedMotion) {
      return attachAvatarMotion(viewer, gaze => eyesRef.current?.(gaze));
    }
    viewer.animation = null;
    new AvatarMotion().step(viewer.playerObject, 0);
    eyesRef.current?.(null);
    const render = () => { if (viewer.controls.enabled) viewer.render(); };
    viewer.controls.addEventListener('change', render);
    return () => viewer.controls.removeEventListener('change', render);
  }, [reducedMotion, webglFailed, width, height, home]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || webglFailed) return;
    if (home) {
      homeRef.current?.configure(paused, reducedMotion);
      return;
    }
    viewer.controls.enabled = !paused;
    viewer.renderPaused = paused || reducedMotion;
    if (viewer.renderPaused) viewer.render();
  }, [paused, reducedMotion, webglFailed, width, height, home]);

  // Load skin once per unique (src, model) without double-loading on mount
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || webglFailed) return;
    const src = skinDataUrl || getFallbackSkin();
    if (!src) return;
    const skinKey = `${model}:${src}`;
    if (lastAppliedSkinRef.current === skinKey) return;

    const gen = ++skinLoadGenRef.current;
    const load = async (url: string) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      // A stale request must never replace the current atlas or its eye animation.
      if (gen !== skinLoadGenRef.current || viewerRef.current !== viewer) return;
      viewer.loadSkin(image, { model: model === 'slim' && url !== cachedFallbackSkin ? 'slim' : 'default' });
      eyesRef.current = prepareEyes(viewer);
      lastAppliedSkinRef.current = skinKey;
      if (home) homeRef.current?.skinLoaded();
      else if (viewer.renderPaused) viewer.render();
    };
    load(src).catch(() => {
      const fallback = getFallbackSkin();
      if (src !== fallback && fallback) load(fallback).catch(() => {});
    });
    return () => { skinLoadGenRef.current++; };
  }, [skinDataUrl, model, webglFailed, width, height, home]);

  // Load or clear cape independently with its own generation guard
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || webglFailed) return;
    const gen = ++capeLoadGenRef.current;
    if (capeDataUrl) {
      const image = new Image();
      image.src = capeDataUrl;
      image.decode().then(() => {
        if (gen !== capeLoadGenRef.current || viewerRef.current !== viewer) return;
        viewer.loadCape(image);
        if (viewer.renderPaused) viewer.render();
      }).catch(() => {
        if (gen !== capeLoadGenRef.current || viewerRef.current !== viewer) return;
        viewer.loadCape(null);
        if (viewer.renderPaused) viewer.render();
      });
    } else {
      viewer.loadCape(null);
      if (viewer.renderPaused) {
        viewer.render();
      }
    }
  }, [capeDataUrl, webglFailed, width, height, home]);

  if (home && webglFailed) {
    return <CanvasAvatar src={skinDataUrl} fallback={getFallbackSkin()} model={model} paused={paused} reduced={reducedMotion}/>;
  }
  if (home) {
    return (
      <canvas ref={canvasRef} className="home-avatar" role="button" tabIndex={paused ? -1 : 0}
        aria-label={reducedMotion ? 'Персонаж. Нажмите для реакции' : 'Персонаж. Нажмите для реакции или потяните мышью'}
        aria-disabled={paused}/>
    );
  }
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
