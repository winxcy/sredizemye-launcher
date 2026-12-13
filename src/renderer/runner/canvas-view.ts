import type { PlayerObject } from 'skinview3d';
import { Mesh, PerspectiveCamera, Vector3 } from 'three';
import { gem, obstacle } from './bridge';
import { floor, laneWidth, metre, runnerPose } from './pose';
import { followCamera, type RunView } from './view';
import { hex, routeAt, sectionLength } from './route';
import { dailyLength, sight } from './run';

// The low-end path keeps the same rig, camera and collisions. Paint the visible
// faces of the six skin boxes from their existing UVs without a WebGL context.
export function canvasRunView(
  ctx: CanvasRenderingContext2D, player: PlayerObject, atlas: HTMLCanvasElement,
  cape: HTMLCanvasElement, homeCamera: PerspectiveCamera, origin: DOMRect, reduced: boolean,
): RunView {
  const { canvas } = ctx;
  const camera = homeCamera.clone();
  const follow = followCamera(camera, origin);
  const pose = runnerPose(player);
  const shapes = { crate: obstacle('crate'), arch: obstacle('arch'), fence: obstacle('fence') };
  const project = (point: Vector3) => {
    point.project(camera);
    point.x = (1 + point.x) * canvas.width / 2;
    point.y = (1 - point.y) * canvas.height / 2;
    return point;
  };
  const point = (x: number, y: number, z: number) => project(new Vector3(x, floor + y, z));
  function paintSkin() {
    const faces: { z: number; draw: () => void }[] = [];
    player.updateMatrixWorld(true);
    player.traverseVisible(mesh => {
      if (!(mesh instanceof Mesh)) return;
      const texture = mesh.parent === player.cape ? cape : atlas;
      const { position, uv } = mesh.geometry.attributes;
      const vertex = (i: number) => project(new Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld));
      for (let i = 0; i < position.count; i += 4) {
        const a = vertex(i), b = vertex(i + 1), c = vertex(i + 2);
        const z = (b.z + c.z) / 2;
        b.sub(a);
        c.sub(a);
        if (b.x * c.y - b.y * c.x <= 0) continue;
        const x = uv.getX(i) * texture.width;
        const y = (1 - uv.getY(i)) * texture.height;
        const w = uv.getX(i + 1) * texture.width - x;
        const h = (1 - uv.getY(i + 2)) * texture.height - y;
        faces.push({ z, draw() {
          ctx.setTransform(b.x, b.y, c.x, c.y, a.x, a.y);
          ctx.drawImage(texture, x, y, w, h, -0.005, -0.005, 1.01, 1.01);
        } });
      }
    });
    faces.sort((a, b) => b.z - a.z).forEach(face => face.draw());
    ctx.resetTransform();
  }
  return {
    resize() {
      canvas.width = innerWidth;
      canvas.height = innerHeight;
      ctx.imageSmoothingEnabled = false;
    },
    draw(run, intro) {
      follow(intro, run, reduced);
      camera.updateMatrixWorld();
      pose(run, intro);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = Math.min(1, intro * 1.6);
      const strip = (x: number, w: number, near: number, far: number, color: string) => {
        const corners = [point(x, 0, near), point(x + w, 0, near), point(x + w, 0, far), point(x, 0, far)];
        ctx.fillStyle = color;
        ctx.beginPath();
        corners.forEach(p => ctx.lineTo(p.x, p.y));
        ctx.fill();
      };
      const half = 1.5 * laneWidth;
      const first = Math.floor(run.distance / sectionLength);
      for (let i = first + Math.ceil(sight / sectionLength); i >= first - 1; i--) {
        const start = (run.distance - i * sectionLength) * metre;
        const near = Math.min(60, start);
        const far = Math.max(-sight * metre, start - sectionLength * metre);
        if (near <= far) continue;
        const { place } = routeAt(i * sectionLength, !!run.day);
        strip(-half, half * 2, near, far, hex(place.paving[0]));
        for (const side of [-1, 1]) {
          strip(side * (half + 3) - 4, 8, near, far, hex(place.rim));
          strip(side * laneWidth / 2 - 1, 2, near, far, hex(place.paving[1]));
          for (let j = 3; j >= 0; j--) {
            const z = start - j * 48;
            if (z > near || z < far) continue;
            strip(side * laneWidth / 2 - 1, 2, z, z - 24, hex(place.trim));
            const base = point(side * (half + 5), 0, z);
            const size = base.y - point(side * (half + 5), 1, z).y;
            ctx.fillStyle = hex(place.rim);
            ctx.fillRect(base.x - 2 * size, base.y - 23 * size, 4 * size, 24 * size);
            ctx.fillStyle = hex(place.lamp);
            ctx.fillRect(base.x - 3 * size, base.y - 22 * size, 6 * size, 7 * size);
          }
        }
      }
      if (run.day && dailyLength - run.distance < sight) {
        const finish = (run.distance - dailyLength) * metre;
        for (let i = -9; i <= 9; i++) {
          for (let j = 0; j < 2; j++) {
            const z = finish + j * 6;
            strip(i * 6 - 3, 6, z + 3, z - 3, (i + j) % 2 ? '#fff' : '#27324c');
          }
        }
      }
      const items = [...run.items].sort((a, b) => b.at - a.at);
      for (const item of items) {
        if (item.resolved || (item.kind === 'gem' && run.flying)) continue;
        const z = (run.distance - item.at) * metre;
        if (z > 6 || z < -sight * metre || item.pickedAt !== undefined) continue;
        const cx = item.lane * laneWidth;
        const size = point(cx + 1, 0, z).x - point(cx, 0, z).x;
        const blocks = item.kind === 'gem' ? gem : shapes[item.kind];
        const elevation = item.kind === 'gem' ? (item.height ?? 0.75) * metre : 0;
        for (const [x, y, , w, h, , tint, angle] of blocks) {
          const pos = point(cx + x, y + elevation, z);
          ctx.setTransform(size, 0, 0, size, pos.x, pos.y);
          ctx.rotate(-(angle ?? 0));
          ctx.fillStyle = hex(tint);
          ctx.fillRect(-w / 2, -h / 2, w, h);
        }
        ctx.resetTransform();
      }
      ctx.globalAlpha = 1;
      const feet = point(run.x * laneWidth, 0, 0);
      const radius = canvas.height * 0.055;
      ctx.fillStyle = '#15274b52';
      ctx.beginPath();
      ctx.ellipse(feet.x, feet.y, radius, radius * 0.26, 0, 0, 2 * Math.PI);
      ctx.fill();
      if (run.flying) {
        for (const ring of run.rings) {
          const z = (run.distance - ring.at) * metre;
          if (z > 6 || ring.pickedAt !== undefined) continue;
          const centre = point(ring.lane * laneWidth, 76, z);
          const radius = point(ring.lane * laneWidth + 25, 76, z).x - centre.x;
          ctx.beginPath();
          ctx.arc(centre.x, centre.y, radius, 0, Math.PI * 2);
          ctx.lineWidth = radius * 0.2;
          ctx.strokeStyle = '#a45217';
          ctx.stroke();
          ctx.lineWidth = radius * 0.14;
          ctx.strokeStyle = '#ffca3a';
          ctx.stroke();
        }
        const back = point(run.x * laneWidth, 19 + run.height * metre, 0);
        const size = canvas.height * 0.026 * run.lift;
        for (const side of [-1, 1]) for (let i = 1; i <= 7; i++) {
          ctx.fillStyle = i % 2 ? '#75dcf5' : '#cefff5';
          ctx.fillRect(back.x + side * i * size - size / 2, back.y - size * i / 3, size, size * (3.7 - i * 0.4));
        }
      }
      paintSkin();
    },
    dispose() {
      canvas.width = canvas.height = 500;
    },
  };
}
