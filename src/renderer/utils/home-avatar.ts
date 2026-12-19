import type { SkinViewer } from 'skinview3d';
import { Raycaster, Vector2, Vector3 } from 'three';
import { AvatarReaction, pickJoint, type Contact } from './avatar-reaction';
import type { Gaze } from './avatar-motion';

interface Press {
  id: number;
  x: number;
  y: number;
  hit: Contact;
  moved: boolean;
}

// Home owns the frame clock. OrbitControls and the viewer's automatic loop
// remain off, so the profile's rotation gesture cannot steal a grab here.
export function attachHomeAvatar(
  viewer: Pick<SkinViewer, 'canvas' | 'camera' | 'playerObject' | 'skinCanvas'>,
  render: (motion: AvatarReaction, gaze: Gaze, reduced: boolean) => void,
  onRun?: (origin: DOMRect) => void,
) {
  const { canvas, camera, playerObject: player, skinCanvas } = viewer;
  const ray = new Raycaster();
  const pointer = new Vector2();
  let motion = new AvatarReaction(camera.position.z);
  let press: Press | null = null;
  let paused = true;
  let running = false;
  let tap: { time: number; x: number; y: number; hit: Contact } | null = null;
  const repeats = (event: PointerEvent) => tap && event.timeStamp - tap.time <= 420 &&
    Math.hypot(event.clientX - tap.x, event.clientY - tap.y) <= (event.pointerType === 'touch' ? 24 : 10);
  let reduced = false;
  let frame = 0;
  let last = 0;
  let lastMove = 0;
  let hover: PointerEvent | null = null;
  let resetTimer = 0;
  let atlas: ImageData | undefined;

  const opaque = (uv: Vector2) => {
    if (!atlas) return true;
    const x = Math.min(atlas.width - 1, Math.floor(uv.x * atlas.width));
    const y = Math.min(atlas.height - 1, Math.floor((1 - uv.y) * atlas.height));
    return atlas.data[(y * atlas.width + x) * 4 + 3] !== 0;
  };
  const locate = (event: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    return pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
  };
  const pick = (event: PointerEvent) => {
    ray.setFromCamera(locate(event), camera);
    return pickJoint(player, ray, opaque);
  };

  function draw(dt: number) {
    render(motion, motion.step(player, dt), reduced);
  }
  function animate(now: number) {
    // Thirty frames per second for breathing, up to sixty during a gesture.
    const interval = motion.active || now - lastMove < 360 ? 1000 / 60 : 1000 / 30;
    if (hover) {
      canvas.style.cursor = pick(hover) ? 'grab' : '';
      hover = null;
    }
    if (now - last >= interval - 1) {
      draw(last ? (now - last) / 1000 : 0);
      last = now;
    }
    frame = requestAnimationFrame(animate);
  }
  function release() {
    const id = press?.id;
    hover = null;
    press = null;
    if (id !== undefined && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    canvas.style.cursor = '';
  }
  function cancel() {
    tap = null;
    motion.drop();
    motion.idle.relax();
    release();
  }
  function reset() {
    cancel();
    window.clearTimeout(resetTimer);
    motion = new AvatarReaction(camera.position.z);
    if (!running) draw(0);
  }
  function react(hit: Contact) {
    motion.poke(hit);
    if (!reduced) {
      // Render the first recoil immediately. Do not wait for the double-click window.
      last = performance.now();
      draw(1 / 60);
    } else {
      // One still expression, with no idle loop, sparks or physics.
      const gaze = motion.idle.step(player, 0);
      player.skin.head.rotation.x += 0.16;
      player.skin.leftArm.rotation.z += 0.16;
      player.skin.rightArm.rotation.z -= 0.16;
      render(motion, { ...gaze, anger: 1 }, true);
      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(reset, 800);
    }
  }
  function down(event: PointerEvent) {
    if (paused || press || event.button !== 0 || !event.isPrimary) return;
    // An arm can move away from the pointer before the second tap.
    const hit = pick(event) ?? (onRun && repeats(event) ? tap?.hit : null);
    if (!hit) { tap = null; return; }
    event.preventDefault();
    hover = null;
    canvas.setPointerCapture(event.pointerId);
    press = { id: event.pointerId, hit, x: event.clientX, y: event.clientY, moved: false };
    if (!reduced) canvas.style.cursor = 'grabbing';
  }
  function move(event: PointerEvent) {
    if (paused || !event.isPrimary) return;
    if (press) {
      if (event.pointerId !== press.id) return;
      const distance = Math.hypot(event.clientX - press.x, event.clientY - press.y);
      if (!press.moved && distance >= (event.pointerType === 'touch' ? 8 : 4)) {
        press.moved = true;
        if (!reduced) motion.grab(press.hit);
      }
      if (press.moved && !reduced) motion.aimGrip(locate(event), camera);
    } else if (event.pointerType !== 'touch') {
      if (reduced) {
        if (event.target === canvas) canvas.style.cursor = pick(event) ? 'pointer' : '';
        return;
      }
      hover = event.target === canvas ? event : null;
      const rect = canvas.getBoundingClientRect();
      motion.idle.lookAt(event.clientX - rect.left - rect.width * 0.48, event.clientY - rect.top - rect.height * 0.24);
      lastMove = performance.now();
    }
  }
  function up(event: PointerEvent) {
    if (!press || press.id !== event.pointerId) return;
    move(event);
    const { moved, hit } = press;
    release();
    if (moved) {
      tap = null;
      motion.drop();
    } else if (onRun && repeats(event)) {
      startRun();
    } else {
      tap = { time: event.timeStamp, x: event.clientX, y: event.clientY, hit };
      react(hit);
    }
  }
  function startRun() {
    tap = null;
    window.clearTimeout(resetTimer);
    canvas.focus({ preventScroll: true });
    onRun?.(canvas.getBoundingClientRect());
  }
  function lost(event: PointerEvent) {
    if (press?.id === event.pointerId) cancel();
  }
  function leave(event: PointerEvent) {
    if (event.relatedTarget === null && !press) motion.idle.relax();
  }
  function key(event: KeyboardEvent) {
    if (event.key === 'Escape' && press) cancel();
    if (paused || event.target !== canvas || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    if (event.repeat || press) return;
    if (event.key === 'Enter' && onRun && player.skin.visible) return startRun();
    const local = new Vector3(0, 4, 4);
    react({ joint: 'head', local, world: player.skin.head.localToWorld(local.clone()) });
  }

  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', lost);
  canvas.addEventListener('lostpointercapture', lost);
  window.addEventListener('pointermove', move, { passive: true });
  window.addEventListener('pointerout', leave);
  window.addEventListener('keydown', key);
  window.addEventListener('blur', cancel);
  return {
    skinLoaded() {
      try {
        atlas = skinCanvas.getContext('2d')?.getImageData(0, 0, skinCanvas.width, skinCanvas.height);
      } catch {
        atlas = undefined;
      }
      reset();
    },
    configure(stop: boolean, lowMotion: boolean, inRun = false) {
      running = inRun;
      paused = stop || running;
      reduced = lowMotion;
      cancelAnimationFrame(frame);
      last = 0;
      reset();
      if (!paused && !reduced) frame = requestAnimationFrame(animate);
    },
    dispose() {
      release();
      cancelAnimationFrame(frame);
      window.clearTimeout(resetTimer);
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', lost);
      canvas.removeEventListener('lostpointercapture', lost);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerout', leave);
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', cancel);
    },
  };
}
