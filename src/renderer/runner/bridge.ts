import {
  AdditiveBlending, BoxGeometry, CanvasTexture, Color, Float32BufferAttribute, Fog,
  Group, InstancedMesh, MathUtils, Matrix4, MeshBasicMaterial, PlaneGeometry, type Scene,
} from 'three';
import { floor, laneWidth, metre } from './pose';
import { dailyLength, sight, type Obstacle, type Run } from './run';
import { biome, grotto, paving, skyport, type Block } from './scenery';

const span = 192;
const half = laneWidth * 1.5;
const snow = 0xe5f7ff;
const slate = 0x253652;
const gold = 0xffb644;

function pine(parts: Block[], x: number, y: number, z: number, size: number) {
  parts.push([x, y + size * 0.23, z, size * 0.09, size * 0.56, size * 0.09, 0x362b42]);
  for (let i = 0; i < 4; i++) {
    const w = size * (0.54 - i * 0.13);
    const top = y + size * (0.4 + 0.19 * i);
    parts.push([x, top - size * 0.09, z, w, size * 0.2, w, i % 2 ? 0x154352 : 0x1b5360],
      [x, top, z, w + 0.8, size * 0.08, w + 0.8, i % 2 ? 0xa3c5e4 : 0xc9e6f8]);
  }
}

function cottage(parts: Block[], x: number, y: number, z: number) {
  parts.push([x, y + 19, z, 74, 38, 54, 0x563749], [x + 22, y + 54, z - 8, 9, 32, 9, 0x3e3144]);
  for (let i = 0; i < 5; i++) {
    const w = 86 - 17 * i;
    parts.push([x, y + 40 + i * 7, z, w, 5, 65, 0x683849],
      [x, y + 43.5 + i * 7, z, w, 2, 66, snow]);
  }
  for (const side of [-1, 1]) {
    for (const dz of [-12, 12]) {
      parts.push([x + side * 37, y + 21, z + dz, 1, 13, 10, 0xffbc68],
        [x + side * 37, y + 21, z + dz, 2, 2, 11, 0x643733]);
    }
    parts.push([x + side * 17, y + 21, z + 27, 11, 14, 1, 0xffd277]);
  }
}

// One span is twelve metres long. All its paving, railings and scenery travel together.
function bridgeSpan(index: number) {
  const zone = biome(index * span / metre);
  const blocks: Block[] = [[0, -5.2, 0, 2 * half + 4, 10, span, 0x6d87ae]];
  const lights: Block[] = [];
  const ice = paving[zone];
  for (let lane = -1; lane <= 1; lane++) {
    for (let j = 0; j < 8; j++) {
      const x = lane * laneWidth;
      const z = (j - 3.5) * 24;
      const n = 5 + j * 3 + lane + index;
      blocks.push([x, -0.5, z, laneWidth - 0.45, 1, 23.7, ice[n % 5]],
        [x - 10 + n % 4 * 5, 0, z + 4, 6, 0.12, 2.5, 0xd5e9f6],
        [x + 10 - n % 3 * 4, 0, z - 6, 2.8, 0.1, 2.8, 0xa4c4e2]);
    }
  }
  for (const side of [-1, 1]) {
    const x = (half + 3) * side;
    blocks.push([side * 19, 0, 0, 1.6, 0.28, span, 0x789ec7],
      [x, 0, 0, 6, 6, span, 0x4a6587], [x, 3.5, 0, 6.3, 1.6, span, snow],
      [x, 10, 0, 2, 2.5, span, slate], [x, 11.5, 0, 2.4, 1, span, 0xc1d8f6]);
    for (let j = -2; j < 2; j++) {
      const z = j * 48;
      blocks.push([side * 19, 0.16, z, 2.3, 0.2, 20, 0xf7fcff],
        [x, 7, z, 5, 14, 5, slate], [x, 14, z, 6, 2, 6, snow]);
    }
    if (zone === 1) {
      grotto(blocks, lights, side, 3 * index + side);
      blocks.push([x, 21, 48, 4, 24, 4, 0x402e69], [x, 35, 48, 9, 9, 8, 0x54fbec, Math.PI / 4]);
      lights.push([x, 35, 53, 44, 44, 1, 0x42ebff]);
      continue;
    }
    const z = 48;
    blocks.push([x, 17, z, 4, 34, 4, slate], [x, 20, z, 5, 2, 5, 0xbc7841],
      [x, 32, z, 9, 3, 9, 0x493441], [x, 38, z, 7, 10, 7, gold],
      [x, 39, z, 7.2, 5, 7.2, 0xffefab], [x, 44, z, 11, 2, 11, slate],
      [x, 46, z, 11.4, 2.5, 11.4, snow], [x, 48, z, 6, 2, 6, snow]);
    lights.push([x, 38, z + 4, 38, 38, 1, 0xff8f29]);
    if (zone === 2) {
      skyport(blocks, lights, side, 3 * index + side);
      continue;
    }
    // Snow banks at different heights, with occasional warm windows.
    const n = index * 3 + side + 1;
    const y = -12 - (n % 4) * 7;
    blocks.push([side * 193, y - 46, 0, 224, 92, span, 0x435778],
      [side * 193, y, 0, 224, 9, span, 0x9cbbdb]);
    for (let i = 0; i < 4; i++) {
      pine(blocks, side * (155 + (i * 29 + n * 7) % 72), y, i * 49 - 72, 82 + (n * 13 + i * 37) % 75);
    }
    if (side === (index % 2 === 0 ? -1 : 1)) {
      cottage(blocks, side * 121, y + 4, -24);
    } else {
      pine(blocks, side * 110, y, -34, 75 + n % 5 * 8);
    }
    pine(blocks, side * (96 + n % 4 * 8), y, 54, 54 + n % 4 * 12);
  }
  return { blocks, lights };
}

export function obstacle(kind: Obstacle): Block[] {
  const out: Block[] = [];
  if (kind === 'crate') {
    out.push([0, 17, 0, 29, 34, 19, 0x834431], [0, 35, 0, 31, 3, 22, snow]);
    for (const side of [-1, 1]) {
      out.push([side * 13, 17, 0, 4, 34, 20, 0x472e34], [0, 17 + side * 14, 0, 30, 4, 21, 0xbd7841],
        [0, 17, 10.6, 3.5, 31, 1, 0xffbf67, side * 0.76]);
    }
  } else {
    const high = kind === 'arch';
    const y = high ? 24 : 8;
    const top = high ? 30 : 13;
    const color = high ? 0x136283 : 0xba363f;
    for (const side of [-1, 1]) {
      out.push([side * 14, top / 2, 0, 3.6, top, 5, slate],
        [side * 14, top, 0, 4.4, 2, 5.5, snow],
        [side * 11.5, y, 3, 3, 7, 0.8, 0xffd582]);
      for (const offset of [-4, 4]) {
        out.push([offset + side * 1.45, y, 3, 2, 5.4, 0.9, 0xffffff, (high ? -1 : 1) * side * 0.73]);
      }
    }
    out.push([0, y, 0, 32, 10, 5, slate], [0, y, 0, 32.1, 8, 5.2, color]);
  }
  return out;
}

function halo() {
  const source = document.createElement('canvas');
  source.width = source.height = 64;
  const ctx = source.getContext('2d')!;
  const fade = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  fade.addColorStop(0, '#fff');
  fade.addColorStop(0.26, '#ffffff77');
  fade.addColorStop(1, '#ffffff00');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, 64, 64);
  return new CanvasTexture(source);
}

export function createBridge(scene: Scene, reduced: boolean) {
  const root = new Group();
  const box = new BoxGeometry();
  // Bake face shading into the unit cube so snow and bright signs stay readable
  // independently of the lights on the character.
  const colors = [];
  for (let i = 0; i < 24; i++) {
    const normal = box.attributes.normal;
    const light = normal.getY(i) > 0 ? 1 : normal.getZ(i) > 0 ? 0.86 : 0.65;
    colors.push(light, light, Math.min(1, light + 0.08));
  }
  box.setAttribute('color', new Float32BufferAttribute(colors, 3));
  const plane = new PlaneGeometry();
  const solid = new MeshBasicMaterial({ vertexColors: true });
  const glow = new MeshBasicMaterial({
    transparent: true, opacity: 0.72, depthWrite: false, map: halo(), blending: AdditiveBlending, fog: false,
  });
  const matrix = new Matrix4();
  const color = new Color();
  const meshes: InstancedMesh[] = [];
  function batch(capacity: number, light = false) {
    const mesh = new InstancedMesh(light ? plane : box, light ? glow : solid, capacity);
    mesh.count = 0;
    meshes.push(mesh);
    root.add(mesh);
    return mesh;
  }
  function add(mesh: InstancedMesh, x: number, y: number, z: number, w: number, h: number, d: number, tint: number, roll = 0) {
    const c = Math.cos(roll), s = Math.sin(roll);
    matrix.set(w * c, -h * s, 0, x, w * s, h * c, 0, y, 0, 0, d, z, 0, 0, 0, 1);
    mesh.setMatrixAt(mesh.count, matrix);
    mesh.setColorAt(mesh.count++, color.setHex(tint));
  }
  function upload(mesh: InstancedMesh, blocks: Block[]) {
    mesh.count = 0;
    blocks.forEach(block => add(mesh, ...block));
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }
  const spans = Array.from({ length: 7 }, () => ({
    stones: batch(256), lamps: batch(18, true), section: -1,
  }));
  const shapes = { fence: obstacle('fence'), arch: obstacle('arch'), crate: obstacle('crate') };
  const props = batch(640);
  const gleams = batch(96, true);
  props.frustumCulled = gleams.frustumCulled = false;
  const fog = scene.fog;
  const haze = new Fog(0x96b5d4, 180, sight * metre);
  scene.fog = haze;
  scene.add(root);

  function draw(run: Run, intro: number) {
    const reveal = MathUtils.smoothstep(intro, 0.2, 0.94);
    const travel = run.distance * metre;
    const loop = spans.length * span;
    const y = floor - 46 * (1 - reveal);
    root.visible = intro > 0.18;
    haze.color.setHex([0x96b5d4, 0x674a99, 0xedb790][run.zone]);
    spans.forEach((part, i) => {
      const { stones, lamps } = part;
      const z = ((travel + i * span + loop - span) % loop) - loop + span;
      const index = Math.max(0, Math.round((travel - z) / span));
      if (index !== part.section) {
        part.section = index;
        const { blocks, lights } = bridgeSpan(index);
        upload(stones, blocks);
        upload(lamps, lights);
      }
      const height = y - Math.max(0, -z * 0.3) * (1 - reveal);
      stones.position.set(0, height, z);
      lamps.position.copy(stones.position);
    });
    props.count = gleams.count = 0;
    props.visible = gleams.visible = reveal > 0.8;
    for (const item of run.items) {
      const z = travel - item.at * metre;
      if (z > 64 || z < -sight * metre + 12) continue;
      const x = item.lane * laneWidth;
      if (item.kind !== 'gem') {
        if (item.resolved && !run.flying) continue;
        const drop = MathUtils.smoothstep(z, 1, 48) * 40;
        add(props, x, y + 0.12 - drop, z, 33, 0.18, item.kind === 'crate' ? 23 : 8, 0x7d9abc);
        for (const [dx, dy, dz, w, h, d, tint, roll] of shapes[item.kind]) {
          add(props, x + dx, y + dy - drop, z + dz, w, h, d, tint, roll);
        }
      } else if (item.pickedAt !== undefined) {
        const age = (run.time - item.pickedAt) / 0.31;
        if (age >= 1 || reduced) continue;
        for (let i = 0; i < 7; i++) {
          const a = i * 2.4;
          const r = 2 * (1 - age);
          add(props, x + Math.cos(a) * age * 22, y + 15 + age * (14 + 16 * Math.sin(a)), 6, r, r, r, 0xffce53, a);
        }
      } else {
        if (run.flying) continue;
        const cy = y + (item.height ?? 0.75) * metre + (reduced ? 0 : Math.sin(run.time * 4 + item.at) * 0.77);
        const tilt = Math.PI / 4;
        add(props, x, cy, z, 7, 7, 2, 0xcc6822, tilt);
        add(props, x, cy, z + 0.8, 5.8, 5.8, 2, 0xffc431, tilt);
        add(props, x, cy + 0.55, z + 1.5, 3.6, 3.6, 1.4, 0xfff69a, tilt);
        if (z > -500) add(gleams, x, cy, z + 2.5, 17, 17, 1, 0xffb526);
      }
    }
    const px = run.x * laneWidth;
    const py = run.height * metre;
    const lift = run.lift;
    if (run.shield || (run.protected && !run.flying)) {
      for (let i = 0; i < 16; i++) {
        const a = i * Math.PI / 8 + (reduced ? 0 : run.time * 2.8);
        add(props, px + 13 * Math.cos(a), py - 7 + 3 * Math.sin(a), 13 * Math.sin(a), 1.5, 1.5, 1.5, 0x48fff0, a);
      }
    }
    if (run.flying) {
      for (const ring of run.rings) {
        const z = travel - ring.at * metre;
        if (z > 40 || z < -sight * metre) continue;
        const x = ring.lane * laneWidth;
        const burst = ring.pickedAt === undefined ? 0 : (run.time - ring.pickedAt) / 0.22;
        if (burst >= 1) continue;
        const radius = 25 + 13 * burst;
        for (let i = 0; i < 16; i++) {
          const a = i * Math.PI / 8;
          const cx = x + radius * Math.cos(a);
          const cy = 60 + radius * Math.sin(a);
          add(props, cx, cy, z, 3.4 * (1 - burst), 10, 4, i % 4 ? 0xffb026 : 0xfff59b, a);
          if (!(i % 4)) add(gleams, cx, cy, z + 3, 31, 31, 1, 0xffb94a);
        }
      }
      // The glider folds from the shoulders. Each feather has a brass strut,
      // a pale leading edge and a luminous trailing tip.
      for (const side of [-1, 1]) {
        const bank = side * MathUtils.clamp(run.lane - run.x, -1, 1);
        const flap = reduced ? 0 : Math.sin(run.time * 4.8) * 0.12;
        for (let i = 0; i < 7; i++) {
          const x = px + side * (5 + (i + 0.5) * 3.7 * lift);
          const y = py + 3 + (i + 1) * (1.36 + flap - 0.93 * bank) * lift;
          const length = (16 - i * 1.55) * lift;
          add(props, x, y, 1, 4.6 * lift, 2.6, 4, 0xf8a940, side * 0.27);
          add(props, x, y - 1.7, 2 + length / 2, 3.8 * lift, 2, length, i % 2 ? 0xcdfff9 : 0x75dcf5);
          add(props, x, y - 2.3, 2 + length, 3.6 * lift, 1.5, 3, 0x29bfdc);
        }
        if (!reduced) for (let i = 0; i < 14; i++) {
          const t = ((i / 14) + run.time * 1.7) % 1;
          add(props, px + side * (27 * lift + Math.sin(i * 17) * 2), py + 9 - 12 * t, 9 + t * 48,
            lift * (1 - t), lift * (1 - t), 4, 0x9dfff9);
        }
      }
    }
    if (run.day && dailyLength - run.distance < sight) {
      const z = travel - dailyLength * metre;
      for (let i = -9; i <= 9; i++) {
        for (const j of [0, 1]) add(props, i * 6, floor + 0.3, z + 6 * j, 6, 0.25, 6, (i + j) % 2 ? 0xffffff : 0x27324c);
      }
    }
    if (!reduced) {
      for (let i = 0; i < 84; i++) {
        const z = (i * 71 + travel) % 500 - 440;
        const cy = (i * 59 - run.time * 9 % 130 + 130) % 130;
        add(props, i * 113 % 390 - 195, cy + y, z, 0.57, 0.57, 0.57, run.zone === 1 ? 0x9afffa : 0xffffff);
      }
    }
    for (const mesh of [props, gleams]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }
  return {
    draw,
    dispose() {
      scene.fog = fog;
      scene.remove(root);
      meshes.forEach(mesh => mesh.dispose());
      box.dispose();
      plane.dispose();
      solid.dispose();
      glow.map?.dispose();
      glow.dispose();
    },
  };
}
