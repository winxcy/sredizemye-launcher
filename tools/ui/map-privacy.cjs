// Verify Electron's actual URL matching, including the BlueMap cache key, on
// loopback. If the server checkout is present, exercise the real BlueMap client.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srz-map-check-'));
  try {
    require('esbuild').buildSync({
      entryPoints: [path.resolve(__dirname, '../../src/main/map-privacy.ts')],
      outfile: path.join(dir, 'privacy.cjs'),
      bundle: true,
      platform: 'node',
      external: ['electron'],
    });
    const { status } = require('node:child_process').spawnSync(require('electron'), [__filename], {
      env: { ...process.env, SRZ_MAP_CHECK: dir },
      stdio: 'inherit',
      timeout: 45000,
    });
    process.exitCode = status ?? 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return;
}
const { app, BrowserWindow, session } = require('electron');
const dir = process.env.SRZ_MAP_CHECK;
assert(dir && fs.existsSync(dir));
app.setPath('userData', dir);
const { restrictMapPlayers } = require(path.join(dir, 'privacy.cjs'));
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const requests = [];
let tiles = 0;
const mapRoot = path.resolve(__dirname, '../../../server/bluemap/web');
const withMap = fs.existsSync(path.join(mapRoot, 'index.html'));
const contentTypes = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
const service = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const file = url.pathname.slice(1);
  requests.push(file);
  if (file === 'test') {
    response.end('<!doctype html>');
    return;
  }
  if (/players\.json|playerheads/.test(file)) {
    response.end('{"players":[{"name":"Other"}]}');
    return;
  }
  if (file.endsWith('live/markers.json')) {
    response.end('{}');
    return;
  }
  if (
    !withMap ||
    !/^(?:index\.html|settings\.json|(?:lang|assets|maps)\/[\w./-]+)$/.test(file) ||
    file.includes('..')
  ) {
    response.writeHead(404).end();
    return;
  }
  let location = path.join(mapRoot, file);
  if (!fs.existsSync(location) && fs.existsSync(location + '.gz')) {
    response.setHeader('Content-Encoding', 'gzip');
    location += '.gz';
  }
  if (
    !fs.statSync(location, { throwIfNoEntry: false })?.isFile() ||
    !fs.realpathSync(location).startsWith(fs.realpathSync(mapRoot) + path.sep)
  ) {
    response.writeHead(404).end();
    return;
  }
  if (file.includes('/tiles/')) tiles++;
  response.setHeader('Content-Type', contentTypes[path.extname(file)] ?? 'application/octet-stream');
  fs.createReadStream(location).pipe(response);
});
async function run() {
  await new Promise((resolve, reject) => service.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + service.address().port;
  const partition = session.fromPartition('map-test');
  restrictMapPlayers(partition);
  let blocked = 0;
  partition.webRequest.onErrorOccurred((req) => {
    if (req.url.includes('live/players.json')) blocked++;
  });
  const win = new BrowserWindow({
    width: 960,
    height: 620,
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      session: partition,
      backgroundThrottling: false,
    },
  });
  const js = (code) => win.webContents.executeJavaScript(code, true);
  await win.loadURL(origin + '/test');
  const check = (pathname) => js('fetch(' + JSON.stringify(pathname) + ').then(r=>r.ok,()=>false)');
  assert.equal(await check('/maps/world/live/players.json?78935'), false);
  assert.equal(await check('/world_the_end/assets/playerheads/other.png'), false);
  assert.equal(await check('/maps/world/live/markers.json?1234'), true);
  assert(!requests.some((url) => /playerheads|players\.json/.test(url)));
  assert(blocked > 0);
  if (withMap) {
    requests.length = 0;
    blocked = 0;
    await win.loadURL(origin + '/index.html');
    for (let i = 0; i < 100 && !(blocked && tiles); i++) await delay(100);
    assert(blocked > 0, 'BlueMap did not request its live player layer');
    assert(tiles > 0, 'BlueMap did not load any terrain');
    assert(requests.some((url) => url.endsWith('/live/markers.json')));
    assert(!requests.some((url) => /playerheads|players\.json/.test(url)));
    assert(await js("!!document.querySelector('#map-container canvas')"));
    if (process.env.SRZ_SCREENSHOTS) {
      await delay(1000);
      fs.mkdirSync(process.env.SRZ_SCREENSHOTS, { recursive: true });
      fs.writeFileSync(
        path.join(process.env.SRZ_SCREENSHOTS, 'map.png'),
        (await win.webContents.capturePage()).toPNG(),
      );
    }
  }
  console.log('Map privacy passed.', { withMap, tiles, blocked });
  win.destroy();
}
app
  .whenReady()
  .then(run)
  .then(
    () => app.quit(),
    (err) => {
      console.error(err);
      app.exit(1);
    },
  )
  .finally(() => service.close());
