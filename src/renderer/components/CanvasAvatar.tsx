import { useEffect, useRef } from 'react';
import { PlayerObject } from 'skinview3d';
import { loadSkinToCanvas } from 'skinview-utils';
import { PerspectiveCamera, Vector3 } from 'three';
import type { JointName } from '../utils/avatar-reaction';
import { attachHomeAvatar } from '../utils/home-avatar';

interface Props {
  src?: string;
  fallback: string;
  model: 'classic' | 'slim';
  paused: boolean;
  reduced: boolean;
}

// Low-cost front sprites for machines where WebGL context creation fails.
// Reuse the same joints, hit testing, pointer capture and motion preferences.
export function CanvasAvatar({ src, model, fallback, paused, reduced }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const controller = useRef<ReturnType<typeof attachHomeAvatar> | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const skinCanvas = document.createElement('canvas');
    const player = new PlayerObject();
    player.skin.visible = false;
    const camera = new PerspectiveCamera(33, 1);
    camera.position.z = 4.5 + 16.5 / Math.tan(33 * Math.PI / 360) / 0.74;
    camera.updateMatrixWorld();
    const point = new Vector3();
    const project = (part: JointName, x: number, y: number) =>
      player.skin[part].localToWorld(point.set(x, y, 0)).project(camera);
    function sprite(part: JointName, u: number, v: number, w: number, h: number, x: number, y: number, du: number, dv: number) {
      if (!ctx) return;
      const center = project(part, x, y);
      const px = (1 + center.x) * 250;
      const py = (1 - center.y) * 250;
      const axis = project(part, x, y + 1);
      const scale = skinCanvas.width / 64;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.atan2(250 * (axis.x + 1) - px, py - 250 * (1 - axis.y)));
      const draw = (sx: number, sy: number, edge: number) => ctx.drawImage(skinCanvas,
        sx * scale, sy * scale, w * scale, h * scale, -w * 5.5 - edge, -h * 5.5 - edge, w * 11 + edge * 2, h * 11 + edge * 2);
      draw(u, v, 0);
      draw(u + du, v + dv, part === 'head' ? 5 : 2);
      ctx.restore();
    }
    const view = attachHomeAvatar({ canvas, camera, playerObject: player, skinCanvas }, (motion, gaze) => {
      ctx.clearRect(0, 0, 500, 500);
      if (!player.skin.visible) return;
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#233550';
      ctx.fillRect(152, 420, 196, 80);
      ctx.fillStyle = '#c0def1';
      ctx.fillRect(152, 420, 196, 14);
      const arm = player.skin.modelType === 'slim' ? 3 : 4;
      sprite('rightLeg', 4, 20, 4, 12, 0, -6, 0, 16);
      sprite('leftLeg', 20, 52, 4, 12, 0, -6, -16, 0);
      sprite('body', 20, 20, 8, 12, 0, 0, 0, 16);
      sprite('rightArm', 44, 20, arm, 12, 1 - arm / 2, -4, 0, 16);
      sprite('leftArm', 36, 52, arm, 12, arm / 2 - 1, -4, 16, 0);
      sprite('head', 8, 8, 8, 8, 0, 4, 32, 0);
      if (motion.contact && gaze.anger) {
        const head = project('head', 5, 8);
        ctx.fillStyle = '#ff6555';
        const x = (1 + head.x) * 250;
        const y = (1 - head.y) * 250;
        ctx.fillRect(x, y - 12, 6, 16);
        ctx.fillRect(x, y + 8, 6, 6);
      }
    });
    controller.current = view;
    const img = new Image();
    img.onload = () => {
      try {
        loadSkinToCanvas(skinCanvas, img);
        player.skin.modelType = img.src === fallback || model === 'classic' ? 'default' : 'slim';
        player.skin.visible = true;
        view.skinLoaded();
      } catch {
        if (img.src !== fallback) img.src = fallback;
      }
    };
    img.onerror = () => { if (img.src !== fallback) img.src = fallback; };
    img.src = src || fallback;
    return () => {
      img.onload = img.onerror = null;
      controller.current = null;
      view.dispose();
    };
  }, [src, model, fallback]);

  useEffect(() => {
    controller.current?.configure(paused, reduced);
  }, [paused, reduced, src, model, fallback]);

  return <canvas ref={ref} width={500} height={500} className="home-avatar" role="button" tabIndex={paused ? -1 : 0}
    aria-label="Персонаж в 2D. Нажмите для реакции" aria-disabled={paused}/>;
}
