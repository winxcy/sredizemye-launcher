import React, { useEffect, useRef, useState } from 'react';
import { SkinViewer, IdleAnimation } from 'skinview3d';

interface Props {
  skinDataUrl?: string;
  capeDataUrl?: string;
  model?: 'classic' | 'slim';
  width?: number;
  height?: number;
  onDoubleClick?: () => void;
}

function createDefaultRangerSkinDataUrl(): string {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;

  ctx.fillStyle = '#d9a982';
  ctx.fillRect(0, 0, 32, 16);
  ctx.fillStyle = '#3b281c';
  ctx.fillRect(8, 0, 8, 8);
  ctx.fillRect(0, 8, 8, 3);
  ctx.fillRect(16, 8, 16, 4);
  ctx.fillRect(8, 8, 8, 2);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(9, 11, 2, 1);
  ctx.fillRect(13, 11, 2, 1);
  ctx.fillStyle = '#1e5c24';
  ctx.fillRect(10, 11, 1, 1);
  ctx.fillRect(13, 11, 1, 1);
  ctx.fillStyle = '#8b5c3c';
  ctx.fillRect(10, 14, 4, 1);

  ctx.fillStyle = '#19541d';
  ctx.fillRect(16, 16, 24, 16);
  ctx.fillStyle = '#4a321f';
  ctx.fillRect(16, 28, 24, 2);
  ctx.fillStyle = '#e5a93c';
  ctx.fillRect(23, 28, 2, 2);

  ctx.fillStyle = '#144417';
  ctx.fillRect(40, 16, 16, 16);
  ctx.fillRect(32, 48, 16, 16);
  ctx.fillStyle = '#d9a982';
  ctx.fillRect(40, 29, 16, 3);
  ctx.fillRect(32, 61, 16, 3);

  ctx.fillStyle = '#252c25';
  ctx.fillRect(0, 16, 16, 16);
  ctx.fillRect(16, 48, 16, 16);
  ctx.fillStyle = '#3a2719';
  ctx.fillRect(0, 28, 16, 4);
  ctx.fillRect(16, 60, 16, 4);

  return c.toDataURL('image/png');
}

const Fallback2DHead: React.FC<{
  skinSrc: string;
  width: number;
  height: number;
  onDoubleClick?: () => void;
}> = ({
  skinSrc,
  width,
  height,
  onDoubleClick,
}) => {
  const headCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = headCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = new Image();
    img.onload = () => {
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 8, 8, 8, 8, 4, 4, 88, 88);
      if (img.width >= 64) {
        ctx.drawImage(img, 40, 8, 8, 8, 0, 0, 96, 96);
      }
    };
    img.src = skinSrc;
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

export const SkinViewer3D: React.FC<Props> = ({
  skinDataUrl,
  capeDataUrl,
  model = 'classic',
  width = 180,
  height = 200,
  onDoubleClick,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewerRef = useRef<SkinViewer | null>(null);
  const fallbackSkinRef = useRef<string | null>(null);
  const loadGenRef = useRef(0);
  const userInteractedRef = useRef(false);
  const [webglFailed, setWebglFailed] = useState(false);

  if (!fallbackSkinRef.current && typeof document !== 'undefined') {
    fallbackSkinRef.current = createDefaultRangerSkinDataUrl();
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (!fallbackSkinRef.current) {
      fallbackSkinRef.current = createDefaultRangerSkinDataUrl();
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let swayRaf = 0;
    const onPointerDown = () => {
      userInteractedRef.current = true;
    };
    canvas.addEventListener('pointerdown', onPointerDown);

    try {
      const viewer = new SkinViewer({
        canvas,
        width,
        height,
        skin: skinDataUrl || fallbackSkinRef.current,
      });
      viewer.zoom = 0.88;
      viewer.fov = 46;
      // Keep character in a flattering front 3/4 pose — never auto-spin 360° edge-on!
      const baseYaw = 0.36; // ~21° three-quarter angle
      const swayAmplitude = 0.38; // ±22° gentle breathing sway around 3/4 pose
      viewer.playerObject.rotation.y = baseYaw;
      viewer.autoRotate = false;
      viewer.animation = reducedMotion ? null : new IdleAnimation();
      viewer.controls.enableZoom = false;
      viewer.controls.enablePan = false;
      viewerRef.current = viewer;
      setWebglFailed(false);

      if (!reducedMotion) {
        const started = performance.now();
        const tick = (now: number) => {
          if (!userInteractedRef.current && viewerRef.current) {
            const elapsedSec = (now - started) / 1000;
            viewerRef.current.playerObject.rotation.y = baseYaw + Math.sin(elapsedSec * 0.55) * swayAmplitude;
          }
          swayRaf = requestAnimationFrame(tick);
        };
        swayRaf = requestAnimationFrame(tick);
      }

      return () => {
        cancelAnimationFrame(swayRaf);
        canvas.removeEventListener('pointerdown', onPointerDown);
        loadGenRef.current++;
        viewer.dispose();
        viewerRef.current = null;
      };
    } catch {
      canvas.removeEventListener('pointerdown', onPointerDown);
      setWebglFailed(true);
      return undefined;
    }
  }, [width, height]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || webglFailed) return;
    if (!fallbackSkinRef.current) {
      fallbackSkinRef.current = createDefaultRangerSkinDataUrl();
    }
    const gen = ++loadGenRef.current;
    const src = skinDataUrl || fallbackSkinRef.current;
    viewer
      .loadSkin(src, { model: model === 'slim' ? 'slim' : 'default' })
      .then(() => {
        if (gen !== loadGenRef.current) return;
      })
      .catch(() => {});
  }, [skinDataUrl, model, webglFailed]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || webglFailed) return;
    const gen = loadGenRef.current;
    if (capeDataUrl) {
      viewer
        .loadCape(capeDataUrl)
        .then(() => {
          if (gen !== loadGenRef.current) return;
        })
        .catch(() => {});
    } else {
      viewer.loadCape(null);
    }
  }, [capeDataUrl, webglFailed]);

  if (webglFailed) {
    return (
      <Fallback2DHead
        skinSrc={skinDataUrl || fallbackSkinRef.current || ''}
        width={width}
        height={height}
        onDoubleClick={onDoubleClick}
      />
    );
  }

  return (
    <div className="relative flex items-center justify-center" onDoubleClick={onDoubleClick}>
      <canvas
        ref={canvasRef}
        className="cursor-grab active:cursor-grabbing"
        title="Потяните, чтобы покрутить · 2× клик — мини-игра"
      />
    </div>
  );
};
