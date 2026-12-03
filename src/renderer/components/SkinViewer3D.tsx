import React, { useEffect, useRef, useState } from 'react';
import { SkinViewer, IdleAnimation } from 'skinview3d';

interface Props {
  skinDataUrl?: string;
  capeDataUrl?: string;
  model?: 'classic' | 'slim';
  width?: number;
  height?: number;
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

const Fallback2DHead: React.FC<{ skinSrc: string; width: number; height: number }> = ({
  skinSrc,
  width,
  height,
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
      // Base face (8,8,8,8) + overlay helmet layer (40,8,8,8)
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
      className="flex flex-col items-center justify-center gap-2 text-center p-3"
    >
      <canvas
        ref={headCanvasRef}
        width={96}
        height={96}
        className="w-24 h-24 border-2 border-[#3c9e35] bg-[#101510]"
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
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewerRef = useRef<SkinViewer | null>(null);
  const fallbackSkinRef = useRef<string | null>(null);
  const loadGenRef = useRef(0);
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

    try {
      const viewer = new SkinViewer({
        canvas,
        width,
        height,
        skin: skinDataUrl || fallbackSkinRef.current,
      });
      viewer.zoom = 0.84;
      viewer.fov = 50;
      // Start at a flattering front three-quarter angle instead of side-on
      viewer.playerObject.rotation.y = 0.42;
      viewer.autoRotate = !reducedMotion;
      viewer.autoRotateSpeed = 0.45;
      viewer.animation = reducedMotion ? null : new IdleAnimation();
      viewer.controls.enableZoom = false;
      viewer.controls.enablePan = false;
      viewerRef.current = viewer;
      setWebglFailed(false);

      return () => {
        loadGenRef.current++;
        viewer.dispose();
        viewerRef.current = null;
      };
    } catch {
      // Graceful 2D head fallback when WebGL is unavailable (headless / old GPU / VM)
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
      />
    );
  }

  return (
    <div className="relative flex items-center justify-center">
      <canvas
        ref={canvasRef}
        className="cursor-grab active:cursor-grabbing"
        title="Потяните, чтобы покрутить скин"
      />
    </div>
  );
};
