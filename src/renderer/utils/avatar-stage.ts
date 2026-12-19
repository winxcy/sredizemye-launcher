import type { SkinViewer } from 'skinview3d';
import {
  BoxGeometry, CanvasTexture, Color, DirectionalLight, Group, InstancedMesh, Matrix4,
  Mesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry, Vector3, type PerspectiveCamera,
  NearestFilter, Sprite, SpriteMaterial, SRGBColorSpace,
} from 'three';
import type { AvatarReaction } from './avatar-reaction';

type Block = [x: number, y: number, z: number, w: number, h: number, d: number, color: number];

// One draw call for the whole ledge, including its stepped snow and stone facets.
function blocks(box: BoxGeometry, material: MeshBasicMaterial | MeshLambertMaterial, parts: Block[]) {
  const mesh = new InstancedMesh(box, material, parts.length);
  const matrix = new Matrix4();
  parts.forEach(([x, y, z, w, h, d, color], i) => {
    mesh.setMatrixAt(i, matrix.makeScale(w, h, d).setPosition(x, y, z));
    mesh.setColorAt(i, new Color(color));
  });
  return mesh;
}

function snowbank() {
  const parts: Block[] = [];
  const stone = [0x283b53, 0x334b67, 0x405979, 0x24344c, 0x536887];
  const snow = [0xc1d6e7, 0xe5f3ff, 0xd3e8fa, 0xacc9e6];
  function column(x: number, z: number, top: number, size: number, seed: number) {
    parts.push([x, top - 6, z, size, 10, size, stone[seed % 3]]);
    parts.push([x, top - 0.55, z, size + 0.05, 1.1, size + 0.05, snow[seed % 3]]);
    const unit = size / 8;
    for (let i = 0; i < 8; i++) {
      const sx = x + unit * (i - 3.5);
      const j = (i * 3 + seed) % 5;
      if (j < 3) parts.push([sx, top - 1.12, z + size / 2, unit, j ? 0.42 : 1.14, 0.09, 0x88abcf]);
      parts.push([sx, top - 2.5 - j * 0.48, z + size / 2, unit, unit, 0.06, stone[(i + seed) % 5]]);
      parts.push([sx, top + 0.01, z + (j - 2) * unit, unit, 0.04, unit, snow[(i + seed) % 4]]);
    }
  }
  // Back to front so the 2D renderer can draw the same blocks without a depth buffer.
  column(11, -3, -16.8, 8, 5);
  column(-11, -1, -17.55, 8, 3);
  column(0, 0, -16.15, 14, 1);
  column(10, 4, -18.15, 6, 2);
  column(-10, 5, -19.2, 6, 6);
  return parts;
}

function shadowSprite() {
  const source = document.createElement('canvas');
  source.width = source.height = 64;
  const ctx = source.getContext('2d')!;
  const fade = ctx.createRadialGradient(32, 32, 3, 32, 32, 32);
  fade.addColorStop(0, '#051631');
  fade.addColorStop(0.55, '#132c50b5');
  fade.addColorStop(1, '#15254400');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, 64, 64);
  return source;
}

const ledgeAngle = 0.23;

// Bake only the bottom strip once. A fallback frame costs two blits, with
// the same camera, ledge and contact shadow as the WebGL scene.
export function createCanvasLedge(camera: PerspectiveCamera, width: number) {
  const strip = document.createElement('canvas');
  strip.width = width;
  strip.height = Math.ceil(width * 0.28);
  const ctx = strip.getContext('2d')!;
  ctx.translate(0, strip.height - width);
  ctx.lineWidth = 0.6;
  const point = new Vector3();
  const cos = Math.cos(ledgeAngle), sin = Math.sin(ledgeAngle);
  const project = (x: number, y: number, z: number) => {
    point.set(x * cos + z * sin, y, z * cos - x * sin).project(camera);
    return [(1 + point.x) * width / 2, (1 - point.y) * width / 2];
  };
  const face = (color: number, light: number, ...points: number[][]) => {
    ctx.fillStyle = ctx.strokeStyle = new Color(color).multiplyScalar(light).getStyle();
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  };
  for (const [x, y, z, w, h, d, color] of snowbank()) {
    const left = x - w / 2, right = x + w / 2;
    const top = y + h / 2, bottom = y - h / 2;
    const far = z - d / 2, near = z + d / 2;
    const a = project(left, top, far), b = project(right, top, far);
    const c = project(right, top, near), e = project(left, top, near);
    const f = project(left, bottom, near);
    face(color, 0.48, a, e, f, project(left, bottom, far));
    face(color, 0.77, e, c, project(right, bottom, near), f);
    face(color, 1, a, b, c, e);
  }
  const shadow = shadowSprite();
  return (target: CanvasRenderingContext2D, position: Vector3) => {
    target.drawImage(strip, 0, width - strip.height);
    const offset = Math.max(-4, Math.min(4, position.x * 0.65));
    target.globalAlpha = 0.8 / (1 + Math.max(0, position.y) * 0.24);
    target.drawImage(shadow, width * (0.35 + offset / 48), width * 0.81, width * 0.3, width * 0.064);
    target.globalAlpha = 1;
  };
}

function contactShadow() {
  const shadow = new Mesh(new PlaneGeometry(15, 10), new MeshBasicMaterial({
    map: new CanvasTexture(shadowSprite()), transparent: true, depthWrite: false,
  }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, -16.07, 0);
  return shadow;
}

// A single flat, camera-facing layer avoids the overlapping transparent cubes
// that used to flicker above the head. The Canvas renderer shares the same art.
export function frostyBreath() {
  const source = document.createElement('canvas');
  source.width = source.height = 16;
  const ctx = source.getContext('2d')!;
  ctx.fillStyle = '#aacce7';
  for (const [x, y, w, h] of [[1,5,13,4],[3,3,9,8],[6,1,5,10],[6,11,4,2],[7,14,2,2]]) {
    ctx.fillRect(x,y,w,h);
  }
  ctx.fillStyle = '#f6fcff';
  for (const [x, y, w, h] of [[2,5,11,3],[4,3,7,6],[6,1,5,7],[6,9,4,1],[7,11,2,1]]) {
    ctx.fillRect(x,y,w,h);
  }
  return source;
}

export function puffAt(age: number) {
  const t = Math.min(1, Math.max(0, (age - 0.16) / 0.62));
  return { side: 5 + t * 2.8, rise: 2.2 + 3.8 * t, size: 1.65 + t * 1.85,
    alpha: Math.max(0, Math.min(1, t * 6, (1 - t) * 2.6)) };
}

export function createAvatarStage(viewer: SkinViewer) {
  const { scene, playerObject: player } = viewer;
  const stage = new Group();
  const box = new BoxGeometry();
  const stone = new MeshLambertMaterial({ color: 0xc0cbe1 });
  const ledge = blocks(box, stone, snowbank());
  ledge.rotation.y = ledgeAngle;
  const shadow = contactShadow();
  const key = new DirectionalLight(0xffecd1, 2.05);
  key.position.set(-8, 11, 10);
  const rim = new DirectionalLight(0xa4d6ff, 3.1);
  rim.position.set(6, 4, -7);
  viewer.globalLight.intensity = 1.62;
  viewer.globalLight.color.set(0xdbe7ff);

  const cloud = new CanvasTexture(frostyBreath());
  cloud.colorSpace = SRGBColorSpace;
  cloud.magFilter = cloud.minFilter = NearestFilter;
  cloud.generateMipmaps = false;
  const vapor = new SpriteMaterial({ map: cloud, transparent: true, depthWrite: false });
  const puffs = [new Sprite(vapor), new Sprite(vapor)];
  const point = new Vector3();
  stage.add(ledge, shadow, key, rim, ...puffs);
  scene.add(stage);

  function update(motion: AvatarReaction, anger: number, reduced: boolean) {
    ledge.visible = true;
    ledge.position.y = 0;
    shadow.position.z = 0;
    shadow.scale.setScalar(1);
    const hit = motion.contact;
    shadow.position.x = Math.max(-4, Math.min(4, player.position.x * 0.65));
    shadow.material.opacity = 0.83 / (1 + Math.max(0, player.position.y) * 0.24);
    vapor.visible = Boolean(hit && !reduced && anger > 0 && motion.impactAge > 0.16 && motion.impactAge < 0.78);
    if (!vapor.visible) return;
    const puff = puffAt(motion.impactAge);
    vapor.opacity = puff.alpha;
    player.skin.head.localToWorld(point.set(0, 4, 0));
    puffs.forEach((sprite, i) => {
      sprite.position.set(point.x + (i ? 1 : -1) * puff.side, point.y + puff.rise, point.z);
      sprite.scale.setScalar(puff.size);
    });
  }

  return {
    update,
    run(progress: number, height: number) {
      vapor.visible = false;
      ledge.visible = progress < 0.96;
      ledge.position.y = -Math.max(0, progress - 0.7) * 18;
      shadow.position.x = player.position.x;
      shadow.position.z = player.position.z;
      shadow.material.opacity = 0.76 / (1 + height);
      shadow.scale.setScalar(1 + height * 0.25);
    },
    dispose() {
      scene.remove(stage);
      ledge.dispose();
      cloud.dispose();
      box.dispose();
      vapor.dispose();
      stone.dispose();
      shadow.material.map?.dispose();
      shadow.material.dispose();
      shadow.geometry.dispose();
    },
  };
}
