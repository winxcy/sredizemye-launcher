import type { PlayerObject, SkinViewer } from 'skinview3d';
import { FunctionAnimation } from 'skinview3d';

// Exact solution of a critically damped spring. The same gesture should feel
// the same at 30 Hz on battery and 120 Hz on a ProMotion display.
class Joint {
  velocity = 0;
  constructor(
    public value: number,
    private speed: number,
  ) {}

  follow(target: number, dt: number) {
    const offset = this.value - target;
    const c = this.velocity + this.speed * offset;
    const decay = Math.exp(-this.speed * dt);
    this.value = target + (offset + c * dt) * decay;
    this.velocity = (this.velocity - this.speed * c * dt) * decay;
    return this.value;
  }
}

const stance = 0.21;
const restYaw = 0.28;
const restPitch = 0.15;

export class AvatarMotion {
  private yaw = new Joint(restYaw, 22);
  private pitch = new Joint(restPitch, 20);
  private twist = new Joint(0, 9);
  private lean = new Joint(0, 7);
  private clock = 0;
  private nextBlink = 2.8;
  private targetYaw = restYaw;
  private targetPitch = restPitch;
  private watching = false;

  constructor(private readonly home = false) {
    this.yaw.value = this.targetYaw = home ? -restYaw : restYaw;
  }

  // Distances from the face in CSS pixels. Leave room for vertical motion
  // even when the cursor is all the way over by the play button.
  lookAt(dx: number, dy: number) {
    this.watching = true;
    this.targetYaw = 0.54 * Math.atan(dx / (dx < 0 ? 106 : 272)) + 0.088 * Math.atan(dx / 75);
    const distance = 115 + Math.abs(dx) * 0.36;
    this.targetPitch = 0.19 + (dy < 0 ? 0.47 : 0.27) * Math.atan(dy / distance);
  }

  relax() {
    this.watching = false;
    this.targetYaw = this.home ? -restYaw : restYaw;
    this.targetPitch = restPitch;
  }

  step(player: PlayerObject, elapsed: number) {
    const dt = Math.min(elapsed, 0.06);
    this.clock += dt;
    const t = this.clock;
    const breath = Math.sin(t * 1.68 + 0.18 * Math.sin(t * 0.78));
    const shift = Math.sin(t * 0.83) * 0.6 + Math.sin(t * 0.51) * 0.4;
    const yaw = this.yaw.follow(this.targetYaw, dt) + (this.watching ? 0.009 : 0.065) * shift;
    const pitch = this.pitch.follow(this.targetPitch, dt) - breath * 0.013;
    const { home } = this;
    const baseYaw = home ? -0.32 : stance;
    const twist = this.twist.follow((yaw - baseYaw) * 0.34, dt);
    const lean = this.lean.follow((pitch - restPitch) * 0.15, dt);
    const { head, body, leftArm, rightArm, leftLeg, rightLeg } = player.skin;

    // Keep the soles fixed. Rotate the shoulders around the spine, not
    // around each arm's individual pivot. The neck follows the chest.
    player.position.set(0, 0, 0);
    player.rotation.set(0, baseYaw, 0, 'ZXY');
    leftLeg.position.set(2.12, -12, home ? 0.58 : 0.24);
    rightLeg.position.set(-2.12, -12, home ? -0.62 : -0.44);
    leftLeg.rotation.set(0, 0.055, home ? 0.035 : 0);
    rightLeg.rotation.set(0, -0.055, home ? -0.055 : 0);
    const roll = 0.024 * shift - 0.05 * twist;
    const lift = breath * 0.144;
    const sin = Math.sin(twist);
    const cos = Math.cos(twist);
    body.rotation.set(lean, twist, roll, 'YXZ');
    body.position.set(-6 * roll, -6 + lift / 2, 6 * lean);
    head.position.set(-12 * roll, lift, 12 * lean);
    head.rotation.set(
      pitch,
      yaw - baseYaw,
      roll + 0.024 * Math.sin(yaw) + 0.012 * breath - 0.016 * this.yaw.velocity,
      'YXZ',
    );
    const follow = Math.sin(t * 1.68 - 0.48);
    for (let side = -1; side <= 1; side += 2) {
      const arm = side === 1 ? leftArm : rightArm;
      arm.position.set(side * 5 * cos - 10 * roll, -2 + lift + side * 5 * roll, 10 * lean - side * 5 * sin);
      arm.rotation.set(
        (home ? -0.09 - side * 0.11 : -0.04) + lean + side * (0.061 * shift + 0.17 * twist + 0.037 * follow),
        twist,
        side * (0.105 + 0.021 * follow) + roll,
        'YXZ',
      );
    }
    player.cape.position.set(-12 * roll - 2 * sin, 8 + lift, 12 * lean - 2 * cos);
    player.cape.rotation.set(-0.21 - 0.026 * follow - lean, Math.PI + twist, -roll, 'YXZ');

    // Lead a turn with the eyes and settle as the chin catches up.
    if (t > this.nextBlink + 0.1) this.nextBlink = t + 3 + 2.7 * Math.random();
    const blink = Math.max(0, 1 - Math.abs(t - this.nextBlink) / 0.095);
    return {
      x: Math.tanh(0.95 * yaw + 1.4 * (this.targetYaw - yaw)),
      y: Math.tanh(2.25 * (pitch - restPitch) + 2 * (this.targetPitch - pitch)),
      blink,
    };
  }
}

export type Gaze = ReturnType<AvatarMotion['step']> & { anger?: number };

export function attachAvatarMotion(viewer: SkinViewer, drawEyes: (gaze: Gaze) => void) {
  const { canvas, controls, camera } = viewer;
  const motion = new AvatarMotion();
  let pointer: { x: number; y: number } | null = null;
  let dirty = false;
  let dragging = false;
  let returning =
    Math.abs(controls.getAzimuthalAngle()) > 0.001 ||
    Math.abs(controls.getPolarAngle() - Math.PI / 2) > 0.001;
  let hold = 0;

  const aim = () => {
    dirty = false;
    if (!pointer || dragging) return;
    const rect = canvas.getBoundingClientRect();
    const x = pointer.x - rect.left;
    const y = pointer.y - rect.top;
    if (x < 0 || x > rect.width || y < 0 || y > rect.height) hold = 0;
    if (hold <= 0) motion.lookAt(x - rect.width / 2, y - rect.height * 0.19);
  };
  const move = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    pointer = { x: event.clientX, y: event.clientY };
    dirty = true;
  };
  const invalidate = () => {
    dirty = true;
  };
  const leave = (event: PointerEvent) => {
    if (event.relatedTarget !== null || event.pointerType === 'touch') return;
    pointer = null;
    motion.relax();
  };
  const start = () => {
    dragging = true;
    motion.relax();
  };
  const end = () => {
    dragging = false;
    returning = true;
    hold = 1.6;
    aim();
  };
  // OrbitControls owns the camera while dragging. Return along the shortest
  // arc once the user moves away or finishes inspecting the skin.
  viewer.animation = new FunctionAnimation((player, _, delta) => {
    const dt = Math.min(delta, 0.06);
    if (dirty) aim();
    if (returning && !dragging) {
      if (hold > 0) {
        hold -= dt;
        if (hold <= 0) aim();
      } else {
        const ease = Math.exp(-dt * 7);
        const yaw = controls.getAzimuthalAngle() * ease;
        const pitch = (controls.getPolarAngle() - Math.PI / 2) * ease;
        camera.position.setFromSphericalCoords(camera.position.length(), Math.PI / 2 + pitch, yaw);
        if (Math.abs(yaw) + Math.abs(pitch) < 0.001) {
          viewer.resetCameraPose();
          returning = false;
        }
      }
    }
    drawEyes(motion.step(player, dt));
  });
  controls.addEventListener('start', start);
  controls.addEventListener('end', end);
  window.addEventListener('pointermove', move, { passive: true });
  window.addEventListener('pointerout', leave);
  window.addEventListener('resize', invalidate);
  window.addEventListener('scroll', invalidate, true);
  return () => {
    controls.removeEventListener('start', start);
    controls.removeEventListener('end', end);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerout', leave);
    window.removeEventListener('resize', invalidate);
    window.removeEventListener('scroll', invalidate, true);
  };
}
