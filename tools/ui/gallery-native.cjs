// Exercise the real preload, Electron image codecs and filesystem on a disposable
// profile. Intercept OS interactions so tests cannot open Finder or alter the clipboard.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-native-'));
  try {
    require('esbuild').buildSync({
      entryPoints: [path.resolve(__dirname, '../../src/main/screenshot-ipc.ts')],
      outfile: path.join(dir, 'gallery.cjs'),
      bundle: true,
      external: ['electron'],
      platform: 'node',
    });
    const result = require('node:child_process').spawnSync(require('electron'), [__filename], {
      env: { ...process.env, SRZ_GALLERY_TEST: dir },
      stdio: 'inherit',
      timeout: 60000,
    });
    process.exitCode = result.status ?? 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return;
}

const { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage } = require('electron');
const dir = process.env.SRZ_GALLERY_TEST;
assert(dir && fs.existsSync(dir));
app.setPath('userData', dir);
const { registerScreenshotHandlers } = require(path.join(dir, 'gallery.cjs'));

async function run() {
  const output = path.join(dir, 'out'),
    game = path.join(dir, 'game');
  fs.mkdirSync(output);
  fs.mkdirSync(game);
  const src = path.join(dir, 'Север @2x.png');
  const jpg = path.join(dir, 'Луг.jpg');
  const art = path.resolve(__dirname, '../../src/renderer/runner/views');
  const input = nativeImage.createFromPath(path.join(art, 'harbour.png')).resize({ width: 2560 });
  assert.equal(input.getSize().width, 2560);
  const bytes = input.toPNG();
  fs.writeFileSync(src, bytes);
  fs.copyFileSync(path.join(art, 'meadow.jpg'), jpg);
  const page = path.join(dir, 'test.html');
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><input type="file" multiple>');
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.resolve(__dirname, '../../dist/preload/index.cjs'),
    },
  });
  const wc = win.webContents;
  const js = (code) => wc.executeJavaScript(code, true);
  const calls = [];
  const chosen = [[src], [output], [output], [output], [output], []];
  const responses = [0, 1];
  dialog.showOpenDialog = async () => {
    const filePaths = chosen.shift();
    assert(filePaths);
    return { filePaths, canceled: !filePaths.length };
  };
  dialog.showMessageBox = async (_, opts) => {
    assert.equal(opts.defaultId, 0);
    assert.equal(opts.cancelId, 0);
    return { response: responses.shift() };
  };
  const intercept = (image) => calls.push(image.getSize());
  clipboard.writeImage = intercept;
  assert.equal(clipboard.writeImage, intercept);
  const drag = (evt) => calls.push(evt.files);
  wc.startDrag = drag;
  assert.equal(wc.startDrag, drag);
  registerScreenshotHandlers(
    (channel, handler) =>
      ipcMain.handle(channel, (event, ...args) => {
        assert.equal(event.sender, wc);
        return handler(...args);
      }),
    () => win,
    (id) => {
      assert.equal(id, 'demo');
      return game;
    },
    () => input.resize({ width: 32 }),
  );
  await win.loadFile(page);
  assert.equal(await js('typeof window.require'), 'undefined');
  await js('window.api=sredizemye;void 0');
  assert.equal((await js("api.transferScreenshots('import',[],'demo')")).completed, 1);
  // Select a real OS File with the same browser representation as a native drop.
  wc.debugger.attach('1.3');
  try {
    const dom = await wc.debugger.sendCommand('DOM.getDocument');
    const { nodeId } = await wc.debugger.sendCommand('DOM.querySelector', {
      nodeId: dom.root.nodeId,
      selector: 'input',
    });
    await wc.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files: [jpg] });
    const dropped = await js(
      "api.importDroppedScreenshots(Array.from(document.querySelector('input').files),'demo')",
    );
    assert.equal(dropped.completed, 1);
  } finally {
    wc.debugger.detach();
  }
  const list = await js(
    "api.listScreenshots('demo').then(items=>{window.photos=items;window.picture=items.find(p=>p.filename.endsWith('png'));return items;})",
  );
  assert.equal(list.length, 2);
  assert(list.every((p) => !('path' in p)));
  const original = await js("api.screenshotBytes(picture,'original','demo')");
  assert(Buffer.from(original).equals(bytes));
  const started = performance.now();
  const preview = await js("api.screenshotBytes(picture,'thumbnail','demo')");
  const thumb = nativeImage.createFromBuffer(Buffer.from(preview)).getSize();
  console.log(
    'Gallery preview',
    thumb,
    'source',
    input.getSize(),
    'in',
    Math.round(performance.now() - started),
    'ms',
  );
  assert(thumb.width > 100 && thumb.width <= 1280);
  assert(Math.abs(thumb.width / thumb.height - input.getSize().width / input.getSize().height) < 0.02);
  assert((await js("api.copyScreenshotToClipboard(picture,'demo')")).ok);
  assert.deepEqual(calls[0], input.getSize());
  await js("api.dragScreenshots(photos,'demo')");
  assert.deepEqual(
    calls[1],
    list.map((i) => path.join(game, 'screenshots', i.filename)),
  );
  assert.equal((await js("api.transferScreenshots('copy',photos,'demo')")).completed, 2);
  assert.equal((await js("api.transferScreenshots('move',photos,'demo')")).cancelled, true);
  assert.equal(fs.readdirSync(path.join(game, 'screenshots')).length, 2);
  assert.equal((await js("api.transferScreenshots('move',photos,'demo')")).completed, 2);
  assert.equal(fs.readdirSync(path.join(game, 'screenshots')).length, 0);
  assert.equal(fs.readdirSync(output).length, 4);
  assert(fs.readFileSync(path.join(output, 'Север @2x (1).png')).equals(bytes));
  const mixed = await js(
    "api.transferScreenshots('copy',[{...picture,filename:'нет.png'},...photos],'demo')",
  );
  assert.equal(mixed.failed, 3);
  assert.equal(mixed.completed, 0);
  assert.equal(mixed.skipped.length, 3);
  assert((await js("api.transferScreenshots('import',[],'demo')")).cancelled);
  assert.equal(chosen.length + responses.length, 0);
  console.log('Gallery native IPC passed. OS dialogs, outgoing drag and clipboard intercepted.');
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
  );
