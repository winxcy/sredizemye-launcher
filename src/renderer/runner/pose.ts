import type { PlayerObject } from 'skinview3d';
import { MathUtils } from 'three';
import type { Run } from './run';

export const metre = 16;
export const laneWidth = 38;
export const floor = -16.15;

const { smoothstep, lerp } = MathUtils;

// Capture the actual idle pose, including the direction of the player's gaze.
// Interpolate the joints on the same skeleton while the camera pulls back.
export function runnerPose(player: PlayerObject) {
  const { body, head, leftArm, rightArm, leftLeg, rightLeg } = player.skin;
  const { cape } = player;
  const limbs = [body, head, leftArm, rightArm, leftLeg, rightLeg, cape].map(part =>
    ({ part, rotation: part.quaternion.clone(), position: part.position.clone() }));
  const yaw = player.rotation.y;
  const roll = player.rotation.z;
  const origin = player.position.clone();

  return (run: Run, intro: number) => {
    const stride = smoothstep(intro, 0.35, 1);
    const turn = smoothstep(intro, 0, 0.8);
    const phase = run.distance * 1.52 + 4.4 * stride;
    const fly = run.lift;
    const jump = Math.min(1, run.height * 2.2) * (1 - fly);
    const slide = run.crouch;
    const step = Math.sin(phase);
    const lean = MathUtils.clamp(run.lane - run.x, -1, 1);
    const twist = (1 - slide) * (0.15 * step * (1 - jump) * (1 - fly) + 0.12 * lean);
    const swing = lerp(0.94 * step, 0.92, jump) * (1 - slide) * (1 - fly);
    const bounce = stride * step * step * 1.5 * (1 - slide) * (1 - fly) * (1 - jump);
    const pitch = lerp(0.21 + 0.08 * jump + 0.29 * fly, -1.19, slide);
    const hip = -4 - 8.2 * slide;
    const neck = hip + 12 * Math.cos(pitch);
    const reach = 12 * Math.sin(pitch);
    player.rotation.set(0, lerp(yaw, -Math.PI - lean * 0.19, turn), lerp(roll, -0.14 * lean, turn), 'ZXY');
    player.position.set(run.x * laneWidth, run.height * metre + bounce, -6 * slide).lerp(origin, 1 - turn);
    body.position.set(0, (hip + neck) / 2 - 8, reach / 2);
    body.rotation.set(pitch, twist, 0, 'XYZ');
    head.position.set(0, neck - 8, reach);
    head.rotation.set(0.05 - 0.26 * slide, 0.11 * lean - 0.33 * (1 - turn), 0);
    for (const side of [-1, 1]) {
      const arm = side === 1 ? leftArm : rightArm;
      const leg = side === 1 ? leftLeg : rightLeg;
      arm.position.set(side * 5, neck - 10, reach - side * 5 * twist - 0.3);
      arm.rotation.set(side * (swing * 1.05) + 0.24 - 0.92 * slide, twist, side * (0.13 + jump * 0.41 + slide * 0.23 + fly * 1.08));
      leg.position.set(side * 2, hip - 8, 0);
      leg.rotation.set(-side * swing - slide * 1.43 + fly * 0.64, 0, side * (0.04 + 0.11 * slide));
    }
    cape.position.set(-2 * twist, neck, reach - 2);
    cape.rotation.set(-0.65 + 0.11 * Math.cos(2 * phase) + 0.25 * slide - 0.52 * fly - 0.23 * jump, Math.PI + twist, 0, 'YXZ');
    if (intro < 1) {
      for (const { part, rotation, position } of limbs) {
        part.position.lerp(position, 1 - stride);
        part.quaternion.slerp(rotation, 1 - stride);
      }
    }
  };
}
