import {
  AdditiveBlending, BoxGeometry, CanvasTexture, Color, Float32BufferAttribute, Fog,
  DataTexture, Group, InstancedMesh, MathUtils, Matrix4, Mesh, MeshBasicMaterial,
  NearestFilter, PlaneGeometry, SRGBColorSpace, TextureLoader, type Scene,
} from 'three';
import { floor, laneWidth, metre } from './pose';
import { dailyLength, sight, type Obstacle, type Run } from './run';
import { bridgeSpan, maxBlocks, maxLights, span, type Block } from './scenery';
import { sectionLength } from './route';
import { paintings } from './landscapes';

const snow = 0xe5f7ff;
const slate = 0x253652;

// Subtle pixel flecks break up the large flat faces. This texture is shared
// by every piece of scenery and never applied to gems or warning signs.
function grain() {
  const data = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < data.length; i += 4) {
    const n = (i * 73 + (i >> 4) * 17 + (i >> 7) * 41) % 113;
    const value = n < 32 ? 206 + n : 252;
    data.set([value, value, value, 255], i);
  }
  const texture = new DataTexture(data, 16, 16);
  texture.magFilter = texture.minFilter = NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

export function obstacle(kind: Obstacle): Block[] {
  const out: Block[] = [];
  if (kind === 'crate') {
    out.push([0, 17, 0, 29, 34, 19, 0x90452c], [0, 35, 0, 31, 3, 22, snow]);
    for (const side of [-1, 1]) {
      out.push([side * 13, 17, 0, 4, 34, 20, 0x472e34], [0, 17 + side * 14, 0, 30, 4, 21, 0xbd7841],
        [side * 5, 17, 9.7, 1.2, 26, 0.6, 0x653523],
        [0, 17, 11, 4, 31, 1, 0xffbd65, side * 0.76]);
      for (const y of [3, 31]) out.push([side * 12, y, 11, 2.4, 2.4, 1, slate]);
    }
    out.push([0, 17, 12, 4, 4, 1, 0xffe6ad, Math.PI / 4]);
  } else {
    const high = kind === 'arch';
    const y = high ? 24 : 8;
    const top = high ? 30 : 13;
    const color = high ? 0x0577ad : 0xd53142;
    for (const side of [-1, 1]) {
      out.push([side * 14, top / 2, 0, 3.6, top, 5, slate],
        [side * 14, top, 0, 4.4, 2, 5.5, snow]);
    }
    out.push([0, y, 0, 32, 10, 5, slate], [0, y, 0, 32.1, 8, 5.2, color]);
    // Front faces go last so the same chevrons are visible on Canvas2D.
    for (const side of [-1, 1]) {
      out.push([side * 12.8, y, 3, 2.6, 7, 0.8, high ? 0x81ffff : 0xffd582]);
      for (const offset of [-5, 5]) {
        out.push([offset + side * 1.7, y, 3, 2.3, 6.1, 0.9, 0xffffff, (high ? -1 : 1) * side * 0.79]);
      }
    }
  }
  return out;
}

export const gem: Block[] = [
  [0, 0, 0, 7.4, 7.4, 2, 0xb86216, Math.PI / 4],
  [0, 0, 0.8, 6.1, 6.1, 2, 0xffb622, Math.PI / 4],
  [0, 0.45, 1.5, 3.8, 3.8, 1.4, 0xffee72, Math.PI / 4],
  [-1.2, 1.6, 2.25, 1.7, 1.7, 0.6, 0xffffdf, Math.PI / 4],
];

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
  const scenery = new MeshBasicMaterial({ vertexColors: true, map: grain() });
  const gallery = new Map<number, Mesh<PlaneGeometry, MeshBasicMaterial>>();
  const loader = new TextureLoader();
  function painting(index: number, side: number) {
    let panel = gallery.get(index);
    if (!panel) {
      const texture = loader.load(paintings[index]);
      texture.colorSpace = SRGBColorSpace;
      panel = new Mesh(plane, new MeshBasicMaterial({ map: texture }));
      panel.rotation.y = -side * Math.PI / 2;
      panel.scale.set(100, 56.25, 1);
      gallery.set(index, panel);
      root.add(panel);
    }
    return panel;
  }
  const glow = new MeshBasicMaterial({
    transparent: true, opacity: 0.72, depthWrite: false, map: halo(), blending: AdditiveBlending, fog: false,
  });
  const matrix = new Matrix4();
  const color = new Color();
  const meshes: InstancedMesh[] = [];
  function batch(capacity: number, material = solid, geometry: BoxGeometry | PlaneGeometry = box) {
    const mesh = new InstancedMesh(geometry, material, capacity);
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
  function fade(material: MeshBasicMaterial, opacity: number) {
    if (material.transparent !== (opacity < 1)) {
      material.transparent = opacity < 1;
      material.needsUpdate = true;
    }
    material.opacity = opacity;
  }
  // One span behind the camera, the current one and four toward the horizon.
  const spans = Array.from({ length: 6 }, () => ({
    stones: batch(maxBlocks, scenery.clone()), lamps: batch(maxLights, glow.clone(), plane), section: NaN,
    gallery: null as number | null, daily: false,
  }));
  const shapes = { fence: obstacle('fence'), arch: obstacle('arch'), crate: obstacle('crate') };
  const props = batch(768);
  const gleams = batch(96, glow, plane);
  props.frustumCulled = gleams.frustumCulled = false;
  const fog = scene.fog;
  const haze = new Fog(0xd6cbd1, 230, sight * metre * 1.28);
  scene.fog = haze;
  scene.add(root);

  function draw(run: Run, intro: number) {
    const reveal = MathUtils.smoothstep(intro, 0.2, 0.94);
    const travel = run.distance * metre;
    const y = floor - 46 * (1 - reveal);
    root.visible = intro > 0.18;
    const { place, next, mix } = run.location;
    haze.color.setHex(place.fog).lerp(color.setHex(next.fog), mix);
    const first = Math.floor(run.distance / sectionLength) - 1;
    gallery.forEach(panel => { panel.visible = false; });
    for (let index = first; index < first + spans.length; index++) {
      const part = spans[(index + spans.length) % spans.length];
      const { stones, lamps } = part;
      const z = travel - (index + 0.5) * span;
      if (index !== part.section || part.daily !== !!run.day) {
        part.section = index;
        part.daily = !!run.day;
        const section = bridgeSpan(index, part.daily);
        part.gallery = section.gallery;
        upload(stones, section.blocks);
        upload(lamps, section.lights);
      }
      // Fade out distant geometry against the actual skyline. The glow uses
      // additive blending, so it needs to disappear sooner than the buildings.
      lamps.material.opacity = 0.6 * (1 - MathUtils.smoothstep(-z, span, span * 2.7));
      fade(stones.material, 1 - MathUtils.smoothstep(-z, span * 3, span * 4.5));
      stones.visible = stones.material.opacity > 0;
      lamps.visible = lamps.material.opacity > 0;
      const height = y - Math.max(0, -z * 0.3) * (1 - reveal);
      stones.position.set(0, height, z);
      lamps.position.copy(stones.position);
      if (part.gallery !== null) {
        for (const side of [-1, 1]) {
          const panel = painting(part.gallery * 2 + Number(side > 0), side);
          panel.position.set(side * 107, height + 68, z + 10);
          panel.visible = stones.visible;
          fade(panel.material, stones.material.opacity);
        }
      }
    }
    props.count = gleams.count = 0;
    props.visible = gleams.visible = reveal > 0.8;
    for (const item of run.items) {
      const z = travel - item.at * metre;
      if (z > 64 || z < -sight * metre + 12) continue;
      const x = item.lane * laneWidth;
      if (item.kind !== 'gem') {
        if (item.resolved && !run.flying) continue;
        const drop = MathUtils.smoothstep(z, 1, 48) * 40;
        const crate = item.kind === 'crate';
        const edge = crate ? 0xffb443 : item.kind === 'arch' ? 0x37cdff : 0xff384d;
        add(props, x, y + 0.27 - drop, z, 33, 0.18, crate ? 23 : 8, 0x42415a);
        if (z > -280 && z <= 0 && !run.flying) {
          for (const side of [-1, 1]) {
            for (let j = 0; j < 3; j++) {
              const az = z + (crate ? 14 : 7) + j * 8;
              add(props, x + side * 14, y + 0.33, az, 3.4, 0.26, 5.5, slate);
              add(props, x + side * 14, y + 0.49, az, 2.5, 0.16, 4.4, edge);
            }
          }
        }
        for (const [dx, dy, dz, w, h, d, tint, roll] of shapes[item.kind]) {
          add(props, x + dx, y + dy - drop, z + dz, w, h, d, tint, roll);
        }
      } else if (item.pickedAt !== undefined) {
        const age = (run.time - item.pickedAt) / 0.31;
        if (age >= 1 || reduced) continue;
        for (let i = 0; i < 7; i++) {
          const a = i * 2.4;
          const r = 2 * (1 - age);
          const height = (item.height ?? 0.75) * metre;
          add(props, x + Math.cos(a) * age * 18, y + height + age * (12 + 12 * Math.sin(a)), z + 6,
            r, r, r, i % 2 ? 0xffce53 : 0xfff8ae, a + age * 2);
        }
      } else {
        if (run.flying) continue;
        const cy = y + (item.height ?? 0.75) * metre + (reduced ? 0 : Math.sin(run.time * 4 + item.at) * 0.77);
        for (const [dx, dy, dz, w, h, d, tint, roll] of gem) add(props, x + dx, cy + dy, z + dz, w, h, d, tint, roll);
        if (z > -500) add(gleams, x, cy, z + 2.5, 17, 17, 1, 0xffb526);
      }
    }
    const px = run.x * laneWidth;
    const py = run.height * metre;
    const lift = run.lift;
    if (!reduced && !run.flying && run.height < 0.1 && run.distance > 0) {
      // Small fragments thrown back from the boots when braking or running.
      const sliding = run.crouch > 0.15;
      const tint = sliding ? 0xffcb76 : place.trim;
      for (let i = 0; i < (sliding ? 14 : 6); i++) {
        const t = (run.distance * 0.47 + i * 0.317) % 1;
        const side = i % 2 ? 1 : -1;
        const r = (sliding ? 1.7 : 1.1) * (1 - t);
        add(props, px + side * (3 + t * (3 + i % 5)), y + 0.6 + t * (1 - t) * (sliding ? 17 : 9),
          5 + t * 29, r, r, r * (sliding ? 4 : 1), tint, i + t * 2);
      }
    }
    const rescue = (run.time - run.savedAt) / 0.48;
    if (!reduced && rescue < 1) {
      for (let i = 0; i < 24; i++) {
        const a = i * Math.PI / 12;
        const radius = 12 + rescue * 26;
        const size = (1 - rescue) * 3;
        add(props, px + Math.cos(a) * radius, py + 12 + Math.sin(a) * radius,
          8 + 18 * rescue, size, size, 2, i % 2 ? 0x54ffe3 : 0xffffff, a + rescue);
      }
    }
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
        const taken = ring.pickedAt !== undefined;
        if (taken && reduced) continue;
        const burst = ring.pickedAt === undefined ? 0 : (run.time - ring.pickedAt) / 0.22;
        if (burst >= 1) continue;
        const radius = 25 + 13 * burst;
        for (let i = 0; i < 16; i++) {
          const a = i * Math.PI / 8;
          const cx = x + radius * Math.cos(a);
          const cy = 60 + radius * Math.sin(a);
          if (!taken) add(props, cx, cy, z - 1, 4.6, 10.8, 3, 0x9e4d1e, a);
          add(props, cx, cy, z, 3.4 * (1 - burst), 10, 4, taken ? 0x65ffe5 : i % 4 ? 0xffb026 : 0xfff59b, a);
          if (!(i % 4)) add(gleams, cx, cy, z + 3, 25, 25, 1, taken ? 0x41ffea : 0xffb94a);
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
      for (const side of [-1, 1]) {
        const x = side * 70;
        add(props, x, floor + 30, z, 3, 68, 3, slate);
        add(props, x, floor + 65, z, 5, 5, 5, 0xffcc60);
        add(props, x + side * 13, floor + 53, z, 25, 16, 2, 0xb51c31);
        add(props, x + side * 13, floor + 53, z + 1, 8, 8, 1, 0xffdc72, Math.PI / 4);
      }
      for (let i = -9; i <= 9; i++) {
        for (const j of [0, 1]) add(props, i * 6, floor + 0.3, z + 6 * j, 6, 0.25, 6, (i + j) % 2 ? 0xffffff : 0x27324c);
      }
    }
    if (!reduced && (place.id === 'pass' || place.id === 'watch')) {
      for (let i = 0; i < 84; i++) {
        const z = (i * 71 + travel) % 500 - 440;
        const cy = (i * 59 - run.time * 9 % 130 + 130) % 130;
        add(props, i * 113 % 390 - 195, cy + y, z, 0.57, 0.57, 0.57, 0xffffff);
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
      for (const { stones, lamps } of spans) {
        stones.material.dispose();
        lamps.material.dispose();
      }
      box.dispose();
      plane.dispose();
      solid.dispose();
      scenery.map?.dispose();
      scenery.dispose();
      gallery.forEach(panel => {
        panel.material.map?.dispose();
        panel.material.dispose();
      });
      gallery.clear();
      glow.map?.dispose();
      glow.dispose();
    },
  };
}
