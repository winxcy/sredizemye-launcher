import type { SkinViewer } from 'skinview3d';
import { MathUtils, type PerspectiveCamera } from 'three';
import type { createAvatarStage } from '../utils/avatar-stage';
import { createBridge } from './bridge';
import { runnerPose } from './pose';
import type { Run } from './run';

export interface RunView {
  resize(): void;
  draw(run: Run, intro: number): void;
  dispose(): void;
}

export function followCamera(camera: PerspectiveCamera, origin: DOMRect) {
  const { fov } = camera;
  const startZ = camera.position.z;
  return (intro: number, run: Run, reduced: boolean) => {
    const lift = run.lift;
    const groundSpeed = run.speed / (run.flying ? 1.35 : 1);
    const speed = reduced ? 0 : MathUtils.smoothstep(groundSpeed * (1 + 0.35 * lift), 8, 18);
    const t = MathUtils.smoothstep(intro, 0.05, 1);
    const z = MathUtils.lerp(startZ, 108 + lift * 13, t);
    // A small lateral track keeps the lane ahead visible. Leave the horizon
    // level so rapid reversals and landings never roll the player's view.
    const side = reduced ? 0 : Math.sign(run.x) * MathUtils.smoothstep(Math.abs(run.x), 0, 1);
    const height = reduced ? 0 : (1 - lift) * (run.height * 1.6 - run.crouch * 2);
    camera.position.set(side * 6, (54 + 49 * lift + height) * t, z);
    camera.rotation.x = -0.235 * t;
    // Widen the original square frustum to cover the window without moving
    // the first frame of the avatar. Ease the optical centre onto the road.
    const startTan = Math.tan(fov * Math.PI / 360) * innerHeight / origin.height;
    camera.fov = Math.atan(MathUtils.lerp(startTan, 0.5 + 0.028 * speed, t)) * 360 / Math.PI;
    const dx = innerWidth / 2 - origin.left - origin.width / 2;
    const dy = innerHeight / 2 - origin.top - origin.height / 2;
    camera.setViewOffset(innerWidth, innerHeight, dx * (1 - t), dy * (1 - t), innerWidth, innerHeight);
  };
}

export function createRunView(
  viewer: SkinViewer, stage: ReturnType<typeof createAvatarStage>, origin: DOMRect, reduced: boolean,
): RunView {
  const { camera, width, height, scene, playerObject } = viewer;
  const { fov } = camera;
  const follow = followCamera(camera, origin);
  const pose = runnerPose(playerObject);
  const bridge = createBridge(scene, reduced);

  return {
    resize() {
      // Bound the compositor's render targets even on large Retina displays.
      const scale = Math.min(1, 1600 / innerWidth, 1000 / innerHeight);
      viewer.setSize(Math.round(innerWidth * scale), Math.round(innerHeight * scale));
    },
    draw(run, intro) {
      follow(intro, run, reduced);
      pose(run, intro);
      stage.run(intro, run.height);
      bridge.draw(run, intro);
      viewer.render();
    },
    dispose() {
      bridge.dispose();
      camera.clearViewOffset();
      camera.fov = fov;
      viewer.resetCameraPose();
      viewer.setSize(width, height);
    },
  };
}
