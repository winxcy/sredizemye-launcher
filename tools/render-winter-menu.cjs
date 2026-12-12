// Regenerate the pack textures with node_modules/.bin/electron tools/render-winter-menu.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
require('tsx/cjs');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { WinterWordmark } = require('../src/renderer/components/WinterWordmark.tsx');

app.dock?.hide();
app
  .whenReady()
  .then(async () => {
    const svg = renderToStaticMarkup(React.createElement(WinterWordmark, { label: 'Средиземье' })).replace(
      '<svg ',
      '<svg xmlns="http://www.w3.org/2000/svg" width="1266" height="306" ',
    );
    const win = new BrowserWindow({ show: false });
    await win.loadURL('data:text/html,<meta charset=utf-8>');
    const textures = await win.webContents.executeJavaScript(
      '(' + paint.toString() + ')(' + JSON.stringify(svg) + ')',
    );
    for (const [name, data] of Object.entries(textures)) {
      fs.writeFileSync(
        path.join(__dirname, '../pack/managed/config/fancymenu/assets', name + '.png'),
        Buffer.from(data, 'base64'),
      );
    }
    app.quit();
  })
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });

async function paint(svg) {
  const output = {};
  const canvas = document.createElement('canvas');
  const c = canvas.getContext('2d');
  let seed = 1247;
  const rand = (n) => {
    seed = (seed * 16807) % 2147483647;
    return Math.floor((seed * n) / 2147483647);
  };
  function start(w, h, scale = 1) {
    canvas.width = w * scale;
    canvas.height = h * scale;
    c.scale(scale, scale);
  }
  function save(name) {
    output[name] = canvas.toDataURL().split(',')[1];
  }
  function rect(x, y, w, h, col) {
    c.fillStyle = col;
    c.fillRect(Math.round(x), Math.round(y), w, h);
  }
  function gradient(x, y, w, h, stops, horizontal = false) {
    const g = c.createLinearGradient(x, y, horizontal ? x + w : x, horizontal ? y : y + h);
    for (const [at, col] of stops) g.addColorStop(at, col);
    rect(x, y, w, h, g);
  }
  function glow(x, y, r, color) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, 'transparent');
    rect(x - r, y - r, r * 2, r * 2, g);
  }
  function star(x, y, col, s = 2) {
    rect(x - s + 1, y, 2 * s - 1, 1, col);
    rect(x, y - s, 1, 2 * s + 1, col);
    rect(x, y, 1, 1, '#fff8cb');
  }
  function pine(x, y, h, col, snow) {
    rect(x - 1, y - h, 2, h, col);
    for (let i = 0; i < h * 0.86; i++) {
      const layer = i / (h * 0.22);
      const w = Math.floor(1 + (0.45 + (layer % 1)) * i * 0.175);
      const row = y - h + i;
      rect(x - w, row, w * 2 + 1, 1, col);
      if (snow && (i % 3 === 0 || i === 1)) {
        const n = Math.ceil(w * 0.52);
        rect(x - w, row, n, 1, snow);
        rect(x + w - n + 1, row, n, 1, snow);
      }
    }
  }

  const logo = new Image();
  logo.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await logo.decode();
  start(1266, 306);
  c.drawImage(logo, 0, 0);
  save('sredizemye_logo');

  // Moonlit valley. Keep the central sky behind the wordmark quiet.
  start(480, 270, 4);
  gradient(0, 0, 480, 270, [
    [0, '#080f23'],
    [0.35, '#1a3557'],
    [0.57, '#4c6991'],
    [0.72, '#d49182'],
    [1, '#142038'],
  ]);
  for (let x = 0; x < 480; x++) {
    const y = 27 + 13 * Math.sin(x / 43) + 8 * Math.cos(x / 31) + rand(3);
    c.globalAlpha = 0.25 + 0.15 * Math.cos(x / 30) + rand(8) / 100;
    gradient(x, 0, 1, y + 48, [
      [0, '#4be7c400'],
      [0.55, '#66efcf75'],
      [0.72, '#78f9cdce'],
      [1, '#6ca4ee00'],
    ]);
  }
  c.globalAlpha = 1;
  for (let i = 0; i < 280; i++) {
    const x = rand(480),
      y = rand(145);
    if (i % 26 === 0) star(x, y, '#ffefc5');
    else rect(x, y, 1, 1, ['#c2eaf844', '#cfe6ff99', '#f7fcffd9'][rand(3)]);
  }
  glow(375, 46, 58, '#87deffa8');
  glow(375, 46, 25, '#fff7ca8c');
  for (let y = -13; y <= 13; y++) {
    const r = Math.round(Math.sqrt(177 - y * y));
    rect(375 - r, 46 + y, 1 + 2 * r, 1, y > 6 ? '#e2f5ff' : '#fff9db');
  }
  for (let i = 0; i < 19; i++) rect(366 + rand(14), 42 + rand(12), 1 + rand(4), 1 + rand(2), '#c9dce54a');
  for (let i = 0; i < 50; i++) rect(rand(480), 45 + rand(90), rand(43) + 3, rand(3) + 1, '#b9e0ff12');
  // A small mail dirigible above the watch tower.
  const hull = '#111e33';
  rect(59, 44, 4, 14, hull);
  rect(63, 47, 5, 8, hull);
  for (let i = -18; i <= 18; i++) {
    const half = Math.round(7 * Math.sqrt(1 - (i * i) / 340));
    rect(84 + i, 51 - half, 1, half * 2, hull);
    if (i % 7 !== 0) rect(84 + i, 51 - half, 1, Math.floor(half * 0.62), '#36536c');
  }
  rect(76, 56, 1, 5, hull);
  rect(93, 56, 1, 5, hull);
  rect(74, 60, 21, 3, hull);
  rect(77, 63, 15, 2, hull);
  for (let i = 78; i <= 90; i += 4) rect(i, 61, 2, 1, '#ffda95');
  glow(91, 61, 6, '#ffab4f9f');
  for (let k = 0; k < 3; k++) {
    let drift = 0;
    for (let x = 0; x < 480; x++) {
      drift = drift * 0.93 + rand(5) - 2;
      const peak =
        115 +
        k * 25 +
        Math.min(x, 480 - x) * 0.23 +
        Math.sin(x * 0.042 + k) * 13 +
        Math.cos(x * 0.09 + k) * 7 +
        drift;
      rect(x, peak, 1, 130, ['#385476', '#283f60', '#1a304d'][k]);
      if (k < 2)
        rect(
          x,
          peak,
          1,
          Math.max(1, Math.floor(8 + 5 * Math.cos(x * 0.19) + rand(4) - k * 5)),
          k ? '#435f7e' : '#7692ae',
        );
    }
  }
  for (let k = 0; k < 3; k++)
    for (let x = 0; x < 480; x += 2 + rand(4)) {
      pine(
        x,
        183 + k * 11 + 17 * Math.sin(x / 86 - 1.25),
        13 + rand(18),
        ['#293f5d', '#1a304a', '#122239'][k],
      );
    }
  // Snow banks, an inlet and broken reflections.
  rect(0, 201, 480, 69, '#7292b4');
  gradient(0, 205, 480, 65, [
    [0, '#365373'],
    [0.48, '#1f374e'],
    [1, '#09182c'],
  ]);
  for (let i = 0; i < 720; i++) {
    const y = 205 + rand(65);
    rect(rand(480), y, rand(14) + 1, 1, rand(2) ? '#9cdcff1a' : '#0717293d');
    if (i % 6 === 0) rect(372 + rand(36) - 18, y, rand(13) + 2, 1, '#cdefff46');
  }
  function house(x, y, w, h, tower = false) {
    const top = y - h,
      eave = top - 1;
    rect(x, top, w, h, '#281f2a');
    rect(x, top, Math.floor(w * 0.4), h, '#54363a');
    rect(x + w - 6, top - 10, 3, 10, '#191a2c');
    for (let i = 0; i < 7; i++) rect(x + w - 6 + i + rand(2), top - 11 - i * 2, 3 + rand(4), 2, '#cce6ff28');
    const half = Math.floor(w / 2);
    for (let i = -3; i < w + 3; i++) {
      const ridge = Math.round((half - Math.abs(half - i)) * (tower ? 2 : 0.65));
      rect(x + i, eave - ridge, 1, ridge + 8, '#182032');
      rect(x + i, eave - ridge - 1, 1, 3, i < half ? '#bfd6ed' : '#6c88ac');
    }
    if (tower) {
      rect(x + half, eave - w - 11, 1, 10, '#101629');
      rect(x + half + 1, eave - w - 10, 8, 4, '#b84444');
      rect(x + half + 9, eave - w - 9, 4, 4, '#8d303e');
    }
    for (let i = 3; i <= w - 4; i += 6) {
      glow(x + i, top + 10, 12, '#ff8623a6');
      rect(x + i, top + 8, 3, 5, '#ffab44');
      rect(x + i, top + 8, 2, 3, '#ffef9e');
      for (let j = 0; j < 9; j++) rect(x + i + rand(8) - 5, 206 + rand(27), rand(5) + 1, 1, '#ffb85f45');
    }
    rect(x - 2, y - 2, w + 4, 3, '#8da8c8');
  }
  house(69, 201, 15, 36, true);
  house(86, 201, 25, 18);
  house(114, 201, 17, 16);
  house(332, 201, 19, 17);
  house(359, 201, 29, 21);
  house(393, 201, 18, 16);
  for (let i = 0; i < 480; i++) {
    const edge = Math.min(i, 480 - i);
    const y = 200 + Math.floor(edge * 0.31 + Math.sin(i / 17) * 4 + rand(2));
    rect(i, y, 1, 80, '#34506f');
    rect(i, y, 1, 6, '#799cbe');
    rect(i, y + 6 + rand(5), 1, rand(5), '#587799');
  }
  for (const side of [0, 1])
    for (let i = 0; i < 12; i++) {
      const x = rand(70);
      pine(side ? 480 - x : x, 215 + rand(17), 55 + rand(48) - Math.floor(x * 0.45), '#0e2137', '#496080');
    }
  for (const side of [0, 1])
    for (let i = 0; i < 7; i++) {
      const x = rand(50);
      pine(side ? 480 - x : x, 252 + rand(21), 84 + rand(84), '#061424', '#243f58');
    }
  for (let x = 0; x < 480; x++) {
    const edge = Math.min(x, 480 - x);
    if (edge < 94) {
      const y = 241 + Math.floor(edge * 0.34 + Math.sin(x / 16) * 3);
      rect(x, y, 1, 32, '#203858');
      rect(x, y, 1, 2 + rand(3), '#506e93');
    }
  }
  // Small lantern on the near shore.
  rect(95, 194, 4, 43, '#192032');
  rect(78, 194, 21, 3, '#192032');
  rect(77, 192, 23, 2, '#b6cfea');
  rect(81, 197, 1, 7, '#111b2c');
  rect(77, 202, 9, 12, '#18172a');
  glow(81, 208, 27, '#ff9a36bd');
  rect(79, 204, 5, 8, '#ffb23d');
  rect(80, 205, 3, 5, '#fff9ba');
  glow(84, 234, 20, '#ffc5758f');
  const fox = [
    '        R  R',
    '        RROR',
    '        OOOO',
    '   OOOOOODODW',
    'W OROOOOOWWW',
    'WWRROOORW',
    ' OOOOOORW',
    '  RRDDDD',
  ];
  fox.forEach((line, y) =>
    [...line].forEach((a, x) => {
      if (a !== ' ')
        rect(108 + x * 2, 228 + y * 2, 2, 2, { O: '#eb8334', R: '#993f24', W: '#ffe7b7', D: '#281f32' }[a]);
    }),
  );
  glow(240, 141, 137, '#081324bd');
  for (let i = 0; i < 230; i++) rect(rand(480), rand(270), 1, 1, '#d8edff6b');
  save('sredizemye_loading_bg');

  start(480, 270, 3);
  gradient(
    0,
    0,
    480,
    270,
    [
      [0, '#04132ae0'],
      [0.29, '#06172db7'],
      [0.65, '#091b3420'],
      [1, '#091b3400'],
    ],
    true,
  );
  gradient(0, 0, 480, 270, [
    [0, '#0e192c00'],
    [0.8, '#0e192c00'],
    [1, '#040b19bb'],
  ]);
  save('sredizemye_shade');

  for (const hover of [false, true]) {
    const state = hover ? 'hover' : 'normal';
    start(100, 20);
    rect(0, 1, 100, 18, hover ? '#eacc8e' : '#66839a');
    rect(1, 0, 98, 20, hover ? '#ffe2a6' : '#6e8ba1');
    gradient(1, 1, 98, 18, [
      [0, hover ? '#364e66' : '#1b3146'],
      [1, hover ? '#1a314a' : '#0c1b2b'],
    ]);
    rect(1, 1, 98, 1, '#ffffff14');
    rect(1, 18, 98, 1, '#07132088');
    save('btn_dark_' + state);
    start(204, 26, 3);
    rect(0, 2, 204, 22, hover ? '#ffdf92' : '#86e8d7');
    rect(1, 1, 202, 24, hover ? '#ffe5a2' : '#74d6c6');
    gradient(1, 2, 202, 22, [
      [0, hover ? '#23a880' : '#158261'],
      [1, hover ? '#0b795e' : '#075244'],
    ]);
    rect(1, 23, 202, 1, '#07382c');
    for (const side of [0, 1]) {
      for (const [x, h] of [
        [6, 17],
        [13, 12],
        [21, 8],
        [26, 6],
      ])
        pine(side ? 203 - x : x, 23, h, '#063b35', '#329778');
      for (let i = 0; i < 28; i++) rect(side ? 202 - i : i + 1, 1, 1, 1 + rand(i < 13 ? 3 : 2), '#d8f6ff');
      star(side ? 173 : 30, 10, hover ? '#ffe697' : '#a5e9d9');
    }
    save('btn_play_' + state);
  }
  start(212, 8, 3);
  rect(0, 0, 212, 8, '#93bace');
  rect(1, 1, 210, 6, '#0b1c32');
  save('loading_bar_bg');
  start(212, 8, 3);
  gradient(0, 1, 212, 6, [
    [0, '#b7ffe6'],
    [0.24, '#61e2bc'],
    [1, '#149779'],
  ]);
  for (let i = 0; i < 212; i += 12) rect(i, 1, 1, 6, '#134e483a');
  save('loading_bar_fill');
  return output;
}
