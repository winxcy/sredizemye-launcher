import type { PlayerObject } from 'skinview3d';
import { Box3, MathUtils, Raycaster, Vector2, Vector3, type PerspectiveCamera } from 'three';
import { AvatarMotion, type Gaze } from './avatar-motion';

const joints = ['head', 'body', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg'] as const;
export type JointName = typeof joints[number];
export interface Contact {
  joint: JointName;
  local: Vector3;
  world: Vector3;
}

const { clamp } = MathUtils;

// The outer layer of a skin is a box even when the hat/sleeve is transparent.
// Skip empty texels so a click can reach the face or sleeve underneath.
export function pickJoint(player: PlayerObject, ray: Raycaster, opaque: (uv: Vector2) => boolean): Contact | null {
  if (!player.skin.visible) return null;
  player.updateWorldMatrix(true, true);
  for (const hit of ray.intersectObject(player.skin, true)) {
    for (const joint of joints) {
      const part = player.skin[joint];
      if (hit.object !== part.innerLayer && hit.object !== part.outerLayer) continue;
      if (!part.visible || !hit.object.visible || (hit.uv && !opaque(hit.uv))) continue;
      return { joint, local: part.worldToLocal(hit.point.clone()), world: hit.point };
    }
  }
  return null;
}

// Damped angular springs with independent inertia in the spine and extremities.
class Spring {
  value = 0;
  speed = 0;

  step(target: number, hz: number, damping: number, dt: number) {
    const w = 2 * Math.PI * hz;
    this.speed += ((target - this.value) * w * w - 2 * damping * w * this.speed) * dt;
    this.value += this.speed * dt;
  }
}

const sideOf = (hit: Contact) => hit.joint.startsWith('left') ? 1
  : hit.joint.startsWith('right') ? -1 : hit.local.x >= 0 ? 1 : -1;

export class AvatarReaction {
  readonly idle = new AvatarMotion(true);
  private grip: Contact | null = null;
  private target = new Vector3();
  private previous = new Vector3();
  private inertia = new Vector3();
  private offset = new Vector3();
  private roll = new Spring();
  private neck = new Spring();
  private arms = [new Spring(), new Spring()];
  private legs = [new Spring(), new Spring()];
  private lift = new Spring();
  private reach = new Spring();
  private recovery = 0;
  private impact: Contact | null = null;
  private age = 0;
  private heat = 0;
  private bounds = new Box3();
  private point = new Vector3();

  get contact() { return this.impact; }
  get impactAge() { return this.age; }
  get active() { return !!(this.grip || this.impact || this.recovery > 0); }

  poke(hit: Contact) {
    this.heat = this.impact ? Math.min(1.4, this.heat + 0.18) : 1;
    this.age = 0;
    this.impact = hit;
  }

  grab(hit: Contact) {
    this.impact = null;
    this.grip = hit;
    this.previous.copy(hit.world);
    this.target.copy(hit.world);
    this.idle.relax();
  }

  // Project onto a plane at the exact depth of the surface that was grabbed.
  aimGrip(pointer: Vector2, camera: PerspectiveCamera) {
    if (!this.grip) return;
    const depth = this.point.copy(this.grip.world).project(camera).z;
    this.target.set(clamp(pointer.x, -1, 1), clamp(pointer.y, -1, 1), depth).unproject(camera);
  }

  drop() {
    if (!this.grip) return;
    this.grip = null;
    this.recovery = 1.35;
    this.inertia.multiplyScalar(0.42);
  }

  private swing(dt: number) {
    const hit = this.grip;
    const pull = hit ? hit.world.x : 0;
    const dx = hit ? this.target.x - hit.world.x : 0;
    const dy = hit ? this.target.y - hit.world.y : 0;
    const side = hit ? sideOf(hit) : 0;
    const stretch = Math.min(1, Math.hypot(dx, dy) / 8);
    if (hit && dt > 0) {
      this.point.subVectors(this.target, this.previous).divideScalar(dt).clampLength(0, 105);
      this.inertia.lerp(this.point, 1 - Math.exp(-dt * 23));
      this.previous.copy(this.target);
    }

    // Substep at most 1/120 s so long frames don't inject energy into the joints.
    const n = Math.ceil(dt * 120);
    for (let i = 0; i < n; i++) {
      const h = dt / n;
      const speed = hit ? this.inertia.x / 86 : 0;
      const hip = hit?.joint.endsWith('Leg') ? side * this.reach.value * 0.52 : 0;
      const torque = hit ? pull * stretch * 0.072 + hip - speed * 0.62 - dx * 0.015 : 0;
      this.roll.step(clamp(torque, -0.85, 0.85), 2.2, 0.55, h);
      this.neck.step(-0.45 * this.roll.value + speed * 0.26, 3.4, 0.55, h);
      this.lift.step(stretch, 3.6, 0.77, h);
      this.reach.step(clamp(dy * 0.054 + side * dx * 0.047, -0.16, 1.23), 3.5, 0.68, h);
      for (const index of [0, 1]) {
        const sign = index ? 1 : -1;
        const held = sign === side;
        const pendulum = -this.roll.value - speed * 0.68;
        const arm = held && hit?.joint.endsWith('Arm');
        const leg = held && hit?.joint.endsWith('Leg');
        const spread = this.lift.value * 0.22;
        this.arms[index].step(arm ? sign * (spread + this.reach.value * 1.29) :
          sign * spread + pendulum * 0.85, 2.45, 0.43, h);
        this.legs[index].step(leg ? sign * (spread + this.reach.value * 1.26) :
          sign * spread * 0.65 + pendulum * 0.72, 1.96, 0.5, h);
      }
      if (!hit) {
        this.inertia.x += (-115 * this.offset.x - 15 * this.inertia.x) * h;
        this.inertia.y -= 153 * h;
        this.offset.addScaledVector(this.inertia, h);
        if (this.offset.y < 0) {
          this.offset.y = 0;
          this.inertia.y = this.inertia.y < -9 ? -this.inertia.y * 0.19 : 0;
        }
      }
    }
  }

  private applySwing(player: PlayerObject, dt: number) {
    this.swing(dt);
    const { head, leftArm, rightArm, leftLeg, rightLeg } = player.skin;
    player.rotation.z = this.roll.value;
    head.rotation.z += this.neck.value;
    head.rotation.x += 0.18 * this.lift.value;
    player.cape.rotation.x -= 0.29 * this.lift.value;
    for (const i of [0, 1]) {
      const arm = i ? leftArm : rightArm;
      const leg = i ? leftLeg : rightLeg;
      const sign = i ? 1 : -1;
      arm.rotation.z += sign * clamp(sign * this.arms[i].value, -0.09, 2.33);
      arm.rotation.x -= (0.23 + sign * 0.16) * this.lift.value;
      leg.rotation.z += sign * clamp(sign * this.legs[i].value, -0.04, 1.69);
      leg.rotation.x += sign * (0.24 * this.lift.value - this.legs[i].speed * 0.025);
    }

    // Solve translation last, after changing joint angles. The grabbed texel
    // stays under the pointer until the stage boundary or ground stops it.
    player.updateWorldMatrix(true, true);
    if (this.grip) {
      const joint = player.skin[this.grip.joint];
      this.point.copy(this.grip.local).applyMatrix4(joint.matrixWorld);
      const scale = (this.cameraZ - this.point.z) / (this.cameraZ - this.target.z);
      this.offset.copy(this.target).multiplyScalar(scale).sub(this.point);
      this.offset.z = 0;
    }
    this.bounds.makeEmpty();
    // Hidden accessories (e.g. ears parented to the head) don't constrain a lift.
    for (const name of joints) {
      const part = player.skin[name];
      this.bounds.expandByObject(part.innerLayer);
      if (part.outerLayer.visible) this.bounds.expandByObject(part.outerLayer);
    }
    const { min, max } = this.bounds;
    this.offset.x = clamp(this.offset.x, -20 - min.x, 20 - max.x);
    this.offset.y = clamp(this.offset.y, -16.35 - min.y, 21.15 - max.y);
    player.position.copy(this.offset);
    if (!this.grip) this.recovery = Math.max(0, this.recovery - dt);
  }

  constructor(private readonly cameraZ: number) {}

  private flinch(player: PlayerObject, hit: Contact, gaze: Gaze) {
    const { head, body, leftArm, rightArm, leftLeg, rightLeg } = player.skin;
    const side = sideOf(hit);
    const t = this.age;
    const kick = Math.sin(t * 19) * Math.exp(-t * 6.5) * 1.65 * this.heat;
    const angry = Math.min(1, t * 9, Math.max(0, (1.35 * this.heat - t) * 3.5));
    const glance = Math.sin(Math.PI * Math.min(1, t / 0.63));
    const lower = hit.joint.endsWith('Leg');
    const face = hit.joint === 'head';
    const chest = hit.joint === 'body';
    const weight = clamp(0.4 - hit.local.y * 0.055, 0.22, 1);
    // Recoil first. Inspect the contact, then turn back to the viewer and scowl.
    head.rotation.x = MathUtils.lerp(head.rotation.x, 0.19, angry)
      + (face ? -0.48 : 0.08) * kick + (lower ? 0.53 : face ? 0 : 0.24) * glance;
    head.rotation.y += -side * (face ? 0.62 : 0.12) * kick;
    const focus = -player.rotation.y + (face ? 0 : side * (chest ? 0.22 : 0.57) * glance);
    head.rotation.y = MathUtils.lerp(head.rotation.y, focus, angry * 0.86);
    head.rotation.z += side * (0.18 * kick + 0.11 * angry);
    body.rotation.y += side * 0.16 * kick;
    body.rotation.x -= (chest ? 0.36 : 0.09) * kick;
    head.position.z -= (chest ? 2.15 : 0.52) * kick;
    player.rotation.z += side * (chest ? 0.09 : 0.046) * kick;
    player.position.y += Math.max(0, kick) * (lower || chest ? 1.1 : 0.39);
    for (const sign of [-1, 1]) {
      const arm = sign > 0 ? leftArm : rightArm;
      const leg = sign > 0 ? leftLeg : rightLeg;
      const struckArm = hit.joint === (sign > 0 ? 'leftArm' : 'rightArm');
      const struckLeg = hit.joint === (sign > 0 ? 'leftLeg' : 'rightLeg');
      arm.rotation.z += sign * (0.17 * angry + (struckArm ? 0.78 : chest ? 0.48 : 0.13) * kick);
      arm.rotation.x -= 0.19 * angry + (struckArm ? 0.77 + weight * 0.63 : face && sign === side ? 0.86 : 0.2) * kick;
      if (struckLeg) {
        leg.rotation.x -= (0.75 + weight * 0.44) * kick + 0.26 * glance;
        leg.rotation.z += sign * 0.35 * kick;
      }
    }
    gaze.anger = angry;
    gaze.blink = Math.max(gaze.blink, Math.max(0, 1 - Math.abs(t - 0.065) * 15));
    gaze.x = MathUtils.lerp(gaze.x, face ? 0 : side * glance, angry);
    gaze.y = MathUtils.lerp(gaze.y, lower ? glance : 0, angry);
  }

  step(player: PlayerObject, elapsed: number): Gaze {
    const dt = clamp(elapsed, 0, 0.06);
    const gaze = this.idle.step(player, dt);
    if (this.grip || this.recovery > 0) this.applySwing(player, dt);
    if (this.impact) {
      this.age += dt;
      if (this.age < 1.35 * this.heat) this.flinch(player, this.impact, gaze);
      else this.impact = null;
    }
    return gaze;
  }
}
