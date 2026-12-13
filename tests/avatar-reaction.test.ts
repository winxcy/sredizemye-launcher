import { describe, expect, it } from 'vitest';
import { PlayerObject } from 'skinview3d';
import { PerspectiveCamera, Raycaster, Vector2, Vector3 } from 'three';
import { AvatarReaction, pickJoint, type JointName } from '../src/renderer/utils/avatar-reaction';

const parts: JointName[] = ['head', 'body', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg'];
function setup() {
  const camera = new PerspectiveCamera(33, 1);
  camera.position.z = 4.5 + 16.5 / Math.tan(33 * Math.PI / 360) / 0.74;
  camera.updateMatrixWorld();
  const player = new PlayerObject();
  const motion = new AvatarReaction(camera.position.z);
  const ray = new Raycaster();
  motion.step(player, 0);
  const target = (joint: JointName, x = 0, y = 0) => {
    const arm = joint.endsWith('Arm');
    const center = new Vector3(arm ? (joint === 'leftArm' ? 1 : -1) : 0, joint === 'head' ? 4 : joint === 'body' ? 0 : -6, 0);
    const projected = player.skin[joint].localToWorld(center.add(new Vector3(x, y, 0))).project(camera);
    ray.setFromCamera(new Vector2(projected.x, projected.y), camera);
    return pickJoint(player, ray, () => true)!;
  };
  return { camera, player, motion, ray, target };
}

describe('Interactive character on the home screen', () => {
  it.each(parts)('identifies the actual %s mesh on both skin models', (joint) => {
    const { player, target } = setup();
    for (const model of ['slim', 'default'] as const) {
      player.skin.modelType = model;
      const hit = target(joint);
      expect(hit.joint).toBe(joint);
      expect(player.skin[joint].localToWorld(hit.local.clone()).distanceTo(hit.world)).toBeLessThan(1e-6);
    }
  });

  it('picks the face behind an empty hat and ignores empty scenery', () => {
    const { ray, camera, player, target } = setup();
    const hat = target('head');
    const face = pickJoint(player, ray, uv => uv.x < 0.5)!;
    expect(face.local.z).toBeCloseTo(4);
    expect(hat.local.z).toBeCloseTo(4.5);
    expect(pickJoint(player, ray, () => false)).toBeNull();
    ray.setFromCamera(new Vector2(-0.85, 0.82), camera);
    expect(pickJoint(player, ray, () => true)).toBeNull();
  });

  it.each(parts)('recoils at the selected %s and then relaxes without persisting the scowl', (joint) => {
    const { player, motion, target } = setup();
    const { head, body, leftArm, rightArm, leftLeg, rightLeg } = player.skin;
    motion.poke(target(joint));
    motion.step(player, 0.04);
    const gaze = motion.step(player, 0.04);
    expect(gaze.anger).toBeGreaterThan(0.6);
    if (joint === 'head') expect(head.rotation.x).toBeLessThan(-0.16);
    if (joint === 'body') expect(body.rotation.x).toBeLessThan(-0.22);
    if (joint.endsWith('Leg')) {
      expect(player.skin[joint].rotation.x).toBeLessThan(-0.65);
      expect((joint === 'leftLeg' ? rightLeg : leftLeg).rotation.x).toBe(0);
    }
    if (joint.endsWith('Arm')) {
      const opposite = joint === 'leftArm' ? rightArm : leftArm;
      expect(player.skin[joint].rotation.x).toBeLessThan(opposite.rotation.x - 0.52);
    }
    for (let i = 0; i < 90; i++) motion.step(player, 1 / 60);
    expect(motion.active).toBe(false);
    expect(motion.step(player, 0).anger).toBeUndefined();
    expect(player.position.length()).toBe(0);
  });

  it('distinguishes a tap on the wrist from a tap near the same shoulder', () => {
    const sample = (height: number) => {
      const { player, motion, target } = setup();
      const hit = target('leftArm', 0, height);
      motion.poke(hit);
      motion.step(player, 0.06);
      return player.skin.leftArm.rotation.x;
    };
    expect(sample(-3)).toBeLessThan(sample(4) - 0.1);
  });

  it.each([30, 60, 120])('keeps the held texel under the pointer at %i fps, including lift and release', (fps) => {
    const { player, motion, target, camera } = setup();
    const hit = target('body');
    const projected = hit.world.clone().project(camera);
    const goal = new Vector2(projected.x + 0.19, projected.y + 0.09);
    motion.grab(hit);
    motion.aimGrip(goal, camera);
    for (let i = 0; i < fps; i++) motion.step(player, 1 / fps);
    const actual = player.skin.body.localToWorld(hit.local.clone()).project(camera);
    expect(actual.x).toBeCloseTo(goal.x, 5);
    expect(actual.y).toBeCloseTo(goal.y, 5);
    expect(player.position.y).toBeGreaterThan(1);
    expect(Math.abs(player.rotation.z)).toBeGreaterThan(0.03);
    expect(player.skin.leftArm.rotation.z).toBeGreaterThan(0.15);
    expect(player.skin.leftLeg.rotation.z).toBeGreaterThan(0.09);
    motion.drop();
    motion.step(player, 1 / fps);
    expect(player.position.x).toBeGreaterThan(1);
    for (let i = 0; i < 2 * fps; i++) motion.step(player, 1 / fps);
    expect(player.position.length()).toBe(0);
    expect(player.rotation.z).toBe(0);
    expect(motion.active).toBe(false);
  });

  it('supports re-grabbing and fast reversals without breaking the pose', () => {
    const { player, motion, target, camera } = setup();
    const grip = target('rightArm');
    for (let round = 0; round < 2; round++) {
      motion.grab(grip);
      for (let frame = 0; frame < 85; frame++) {
        motion.aimGrip(new Vector2(5 * Math.sin(frame / 3), 5 * Math.cos(frame / 4)), camera);
        motion.step(player, 0.048);
        expect(player.position.length()).toBeLessThan(24);
        expect(Math.abs(player.rotation.z)).toBeLessThan(1.4);
        for (const part of parts) expect(player.skin[part].quaternion.length()).toBeCloseTo(1);
      }
      motion.drop();
    }
    for (let i = 0; i < 35; i++) motion.step(player, 0.05);
    expect(motion.active).toBe(false);
    expect(player.position.length()).toBe(0);
  });
});
