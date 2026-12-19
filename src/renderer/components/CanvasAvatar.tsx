import { useLayoutEffect, useRef } from 'react';
import { PlayerObject } from 'skinview3d';
import { loadCapeToCanvas, loadSkinToCanvas } from 'skinview-utils';
import { PerspectiveCamera, Vector3 } from 'three';
import type { JointName } from '../utils/avatar-reaction';
import { createCanvasLedge, frostyBreath, puffAt } from '../utils/avatar-stage';
import { createEyeAtlas } from '../utils/avatar-eyes';
import { attachHomeAvatar } from '../utils/home-avatar';
import { Runner, type Session } from '../runner/LazyRunner';
import type { canvasRunView } from '../runner/canvas-view';
import type { RunView } from '../runner/view';

interface Props {
  src?: string;
  capeSrc?: string;
  run?: Session;
  onRun?: (origin: DOMRect) => void;
  fallback: string;
  model: 'classic' | 'slim';
  paused: boolean;
  reduced: boolean;
}

// Low-cost front sprites for machines where WebGL context creation fails.
// Reuse the same joints, hit testing, pointer capture and motion preferences.
export function CanvasAvatar({ src, capeSrc, model, fallback, paused, reduced, run, onRun }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const controller = useRef<ReturnType<typeof attachHomeAvatar> | null>(null);
  const createView = useRef<((factory: typeof canvasRunView, origin: DOMRect, reduced: boolean) => RunView) | null>(null);

  useLayoutEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const skinCanvas = document.createElement('canvas');
    let eyes:ReturnType<typeof createEyeAtlas>=null;
    const cape = document.createElement('canvas');
    const player = new PlayerObject();
    player.backEquipment = null;
    player.skin.visible = false;
    const camera = new PerspectiveCamera(33, 1);
    camera.position.z = 4.5 + 16.5 / Math.tan(33 * Math.PI / 360) / 0.74;
    camera.updateMatrixWorld();
    const drawLedge = createCanvasLedge(camera, canvas.width);
    const vapor = frostyBreath();
    const point = new Vector3();
    const project = (part: JointName, x: number, y: number) =>
      player.skin[part].localToWorld(point.set(x, y, 0)).project(camera);
    function sprite(part: JointName, u: number, v: number, w: number, h: number, x: number, y: number, du: number, dv: number) {
      if (!ctx) return;
      const center = project(part, x, y);
      const px = (1 + center.x) * 250;
      const py = (1 - center.y) * 250;
      const axis = project(part, x, y + 1);
      const image = part==='head' && eyes ? eyes.canvas : skinCanvas;
      const scale = image.width / 64;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.atan2(250 * (axis.x + 1) - px, py - 250 * (1 - axis.y)));
      const draw = (sx: number, sy: number, edge: number) => ctx.drawImage(image,
        sx * scale, sy * scale, w * scale, h * scale, -w * 5.5 - edge, -h * 5.5 - edge, w * 11 + edge * 2, h * 11 + edge * 2);
      draw(u, v, 0);
      draw(u + du, v + dv, part === 'head' ? 5 : 2);
      ctx.restore();
    }
    const view = attachHomeAvatar({ canvas, camera, playerObject: player, skinCanvas }, (motion, gaze, lowMotion) => {
      ctx.clearRect(0, 0, 500, 500);
      if (!player.skin.visible) return;
      ctx.imageSmoothingEnabled = false;
      eyes?.update(gaze);
      drawLedge(ctx, player.position);
      const arm = player.skin.modelType === 'slim' ? 3 : 4;
      sprite('rightLeg', 4, 20, 4, 12, 0, -6, 0, 16);
      sprite('leftLeg', 20, 52, 4, 12, 0, -6, -16, 0);
      sprite('body', 20, 20, 8, 12, 0, 0, 0, 16);
      sprite('rightArm', 44, 20, arm, 12, 1 - arm / 2, -4, 0, 16);
      sprite('leftArm', 36, 52, arm, 12, arm / 2 - 1, -4, 16, 0);
      sprite('head', 8, 8, 8, 8, 0, 4, 32, 0);
      if (motion.contact && gaze.anger && !lowMotion) {
        const puff = puffAt(motion.impactAge);
        if (!puff.alpha) return;
        const head = project('head', 0, 4);
        const size = Math.round(puff.size * 11);
        ctx.globalAlpha = puff.alpha;
        for (const side of [-1, 1]) {
          ctx.drawImage(vapor, (1 + head.x) * 250 + side * puff.side * 11 - size / 2,
            (1 - head.y) * 250 - puff.rise * 11 - size / 2, size, size);
        }
        ctx.globalAlpha = 1;
      }
    }, onRun);
    createView.current = (factory, origin, reduced) => factory(ctx, player, skinCanvas, cape, camera, origin, reduced);
    controller.current = view;
    const capeImage = new Image();
    capeImage.onload = () => {
      try {
        loadCapeToCanvas(cape, capeImage);
        player.backEquipment = 'cape';
      } catch { player.backEquipment = null; }
    };
    if (capeSrc) capeImage.src = capeSrc;
    const img = new Image();
    img.onload = () => {
      try {
        loadSkinToCanvas(skinCanvas, img);
        player.skin.modelType = img.src === fallback || model === 'classic' ? 'default' : 'slim';
        eyes = createEyeAtlas(skinCanvas);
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
      capeImage.onload = null;
      createView.current = null;
      controller.current = null;
      view.dispose();
    };
  }, [src, model, fallback, capeSrc, onRun]);

  useLayoutEffect(() => {
    controller.current?.configure(paused, reduced, Boolean(run));
  }, [paused, reduced, src, model, fallback, capeSrc, onRun, Boolean(run)]);

  return <>
    <canvas ref={ref} width={500} height={500} className={run ? 'home-avatar in-run' : 'home-avatar'}
      role="button" tabIndex={paused ? -1 : 0} aria-disabled={paused} aria-hidden={Boolean(run)}
      title={run ? undefined : 'Двойной клик — забег · Один клик — реакция'}
      aria-label="Персонаж в 2D. Двойной клик или Enter — начать забег. Пробел — реакция"/>
    {run && <Runner session={run} reduced={reduced} createView={({ canvasRunView }) => createView.current!(canvasRunView, run.origin, reduced)}/>}
  </>;
}
