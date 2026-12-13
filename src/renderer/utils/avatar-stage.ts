import type { SkinViewer } from 'skinview3d';
import {
  BoxGeometry, CanvasTexture, Color, DirectionalLight, Group, InstancedMesh, Matrix4,
  Mesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry, Vector3,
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
  column(0, 0, -16.15, 14, 1);
  column(-11, -1, -17.55, 8, 3);
  column(11, -3, -16.8, 8, 5);
  column(-10, 5, -19.2, 6, 6);
  column(10, 4, -18.15, 6, 2);
  return parts;
}

function contactShadow() {
  const source = document.createElement('canvas');
  source.width = source.height = 64;
  const ctx = source.getContext('2d')!;
  const fade = ctx.createRadialGradient(32, 32, 3, 32, 32, 32);
  fade.addColorStop(0, '#051631');
  fade.addColorStop(0.55, '#132c50b5');
  fade.addColorStop(1, '#15254400');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, 64, 64);
  const shadow = new Mesh(new PlaneGeometry(15, 10), new MeshBasicMaterial({
    map: new CanvasTexture(source), transparent: true, depthWrite: false,
  }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, -16.07, 0);
  return shadow;
}

export function createAvatarStage(viewer: SkinViewer) {
  const { scene, playerObject: player } = viewer;
  const stage = new Group();
  const box = new BoxGeometry();
  const stone = new MeshLambertMaterial({ color: 0xc0cbe1 });
  const pixel = new MeshBasicMaterial({ depthTest: false, depthWrite: false, transparent: true });
  const ledge = blocks(box, stone, snowbank());
  ledge.rotation.y = 0.23;
  const shadow = contactShadow();
  const key = new DirectionalLight(0xffecd1, 2.05);
  key.position.set(-8, 11, 10);
  const rim = new DirectionalLight(0xa4d6ff, 3.1);
  rim.position.set(6, 4, -7);
  viewer.globalLight.intensity = 1.62;
  viewer.globalLight.color.set(0xdbe7ff);

  // Four red pixel corners rise at the temple. Masks and custom faces keep
  // their original artwork and still have a readable reaction.
  const corners: Block[] = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) {
    for (const [u, v] of [[0.58, 0.58], [1.12, 0.58], [1.66, 0.58], [0.58, 1.12], [0.58, 1.66]]) {
      corners.push([x * u, y * v - 0.22, 0, 0.65, 0.65, 0.1, 0x6d1728]);
      corners.push([x * u, y * v, 0.1, 0.57, 0.57, 0.1, 0xff5848]);
    }
  }
  const mark = blocks(box, pixel, corners);
  mark.rotation.z = -0.21;
  const sparks = Array.from({ length: 5 }, () => new Mesh(box, pixel));
  const point = new Vector3();
  stage.add(ledge, shadow, key, rim, mark, ...sparks);
  scene.add(stage);

  function update(motion: AvatarReaction, anger: number, reduced: boolean) {
    ledge.visible = true;
    ledge.position.y = 0;
    shadow.position.z = 0;
    shadow.scale.setScalar(1);
    const hit = motion.contact;
    shadow.position.x = Math.max(-4, Math.min(4, player.position.x * 0.65));
    shadow.material.opacity = 0.83 / (1 + Math.max(0, player.position.y) * 0.24);
    mark.visible = !!hit && anger > 0.01;
    const t = motion.impactAge / 0.34;
    const flash = !!hit && t < 1 && !reduced;
    for (const spark of sparks) spark.visible = flash;
    if (!hit) return;
    if (mark.visible) {
      player.skin.head.localToWorld(mark.position.set(0, 4, 0));
      mark.position.x += 5.5;
      mark.position.y += 4.6 + (reduced ? 0 : Math.sin(8 * motion.impactAge) * 0.27);
      mark.scale.setScalar(anger * 0.87);
    }
    if (flash) {
      player.skin[hit.joint].localToWorld(point.copy(hit.local));
      sparks.forEach((spark, i) => {
        const a = i * 2 * Math.PI / sparks.length + 0.22;
        const distance = 0.45 + 3.6 * (1 - (1 - t) ** 2);
        spark.position.copy(point);
        spark.position.x += Math.cos(a) * distance;
        spark.position.y += Math.sin(a) * distance - 1.75 * t * t;
        spark.scale.setScalar((1 - t) * 0.62);
      });
    }
  }

  return {
    update,
    run(progress: number, height: number) {
      mark.visible = false;
      for (const spark of sparks) spark.visible = false;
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
      mark.dispose();
      box.dispose();
      pixel.dispose();
      stone.dispose();
      shadow.material.map?.dispose();
      shadow.material.dispose();
      shadow.geometry.dispose();
    },
  };
}
