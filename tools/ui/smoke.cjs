// Run with Node after npm run build. Never load the production preload,
// launcher profile or remote assets. All sign-in, process and network events are fixtures.
const { app, BrowserWindow, session } = require('electron');
const { strict: assert } = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sredizemye-renderer-'));
  try {
    const result = require('node:child_process').spawnSync(require('electron'), [__filename], {
      env: { ...process.env, SRZ_UI_TEMP: dir },
      stdio: 'inherit',
      timeout: 120_000,
    });
    process.exitCode = result.status ?? 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return;
}
const dir = process.env.SRZ_UI_TEMP;
assert(dir, 'Run with node tools/ui/smoke.cjs');
app.setPath('userData', dir);
if (process.env.SRZ_UI_SCALE === '1') app.commandLine.appendSwitch('force-device-scale-factor', '1');
if (process.env.SRZ_UI_FALLBACK === '1') {
  app.commandLine.appendSwitch('force-prefers-reduced-motion');
}
const output = process.env.SRZ_SCREENSHOTS;
if (output) fs.mkdirSync(output, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function run() {
  const root = process.env.SRZ_RENDERER_ROOT || path.resolve(__dirname, '../../dist/renderer');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const fixture = fs.readFileSync(path.join(__dirname, 'fixture.js'), 'utf8');
  const file = path.join(dir, 'test.html');
  fs.writeFileSync(
    file,
    html.replace(
      '<head>',
      () => `<head><base href="${pathToFileURL(root).href}/"><script>${fixture}</script>`,
    ),
  );
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (_, cb) =>
    cb({ cancel: true }),
  );
  const win = new BrowserWindow({
    width: 1120,
    height: 700,
    show: false,
    frame: false,
    webPreferences: {
      backgroundThrottling: false,
      sandbox: true,
      webgl: process.env.SRZ_UI_FALLBACK !== '1',
    },
  });
  const wc = win.webContents;
  const js = (code) => wc.executeJavaScript(code, true);
  const until = async (predicate, label = predicate) => {
    for (let i = 0; i < 120; i++) {
      if (await js(predicate)) return;
      await sleep(50);
    }
    throw Error(label + '\n' + (await js('document.body.innerText.slice(0,1000)')));
  };
  const q = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const click = async (selector) => {
    await until('!!' + q(selector) + ' && !' + q(selector) + '.disabled');
    await js(q(selector) + '.click()');
    await sleep(60);
  };
  const key = async (key) => {
    await js(
      `document.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`,
    );
    await sleep(65);
  };
  const shot = async (name, delay = 350) => {
    await sleep(delay);
    const layout = await js(
      `[...document.querySelectorAll('.hero-content,.launch-progress,.launch-steps,.topbar,.server-line,.world-bar,.shot-tools,.shot-under,.shot-footer,.shot-strip,.shot-grid,.shot-info,.admin-panel [role=tablist],.ad-controls,.ad-players,.ad-metrics,.ad-overview,.ad-terminal form,.ad-console')].filter(el=>el.scrollWidth>el.clientWidth+1||(!el.matches('.topbar')&&el.scrollHeight>el.clientHeight+1)).map(el=>el.className)`,
    );
    if (output)
      fs.writeFileSync(
        path.join(output, name + '.png'),
        (await wc.capturePage()).resize({ width: win.getContentSize()[0] }).toPNG(),
      );
    assert.deepEqual(layout, [], name + ' overflow: ' + layout);
    assert(
      await js(`[...document.querySelectorAll('.launch-label')].every(label => {
      const r=label.getBoundingClientRect(), button=label.parentElement.getBoundingClientRect();
      return r.height <= parseFloat(getComputedStyle(label).lineHeight)+1 && r.right < button.right && r.left > button.left;
    })`),
      name + ' launch label does not fit',
    );
    assert(
      await js(
        "[...document.querySelectorAll('.topbar button,.hero-copy button')].every(b=>b.getBoundingClientRect().right<=innerWidth+1 && b.getBoundingClientRect().bottom<=innerHeight+1)",
      ),
      name + ' clipped button',
    );
  };
  // A decoded blob can still leave a blank thumbnail after the viewer closes.
  // Inspect the central band of the actual composited tiles, including row 3.
  const renderedTiles = async () => {
    await until(
      "[...document.querySelectorAll('.shot-tile img')].filter(i=>i.complete && i.naturalWidth>0).length>=12",
    );
    await sleep(300);
    const rects = await js(`[...document.querySelectorAll('.shot-tile img')].slice(0,12).map(el=>{
      const r=el.getBoundingClientRect();
      return [r.left+15,r.top+5,r.right-15,Math.min(r.bottom-5, r.top+22)];
    })`);
    const shot = (await wc.capturePage()).resize({ width: 1120 });
    const bitmap = shot.toBitmap();
    assert.equal(bitmap.length, 1120 * 700 * 4);
    for (const [i, [left, top, right, bottom]] of rects.entries()) {
      const colors = new Set();
      for (let y = Math.round(top); y < bottom; y += 3) {
        for (let x = Math.round(left); x < right; x += 3) colors.add(bitmap.readUInt32LE((y * 1120 + x) * 4));
      }
      assert(colors.size > 60, 'Blank rendered thumbnail ' + (i + 1) + ' · ' + colors.size + ' colors');
    }
  };
  const input = (selector, text) =>
    js(`(()=>{
    const el=${q(selector)};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(text)});
    el.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  const emitted = (code) => js('demo.emit(' + code + ')');
  const load = async (mode) => {
    await win.loadFile(file, { search: mode });
    await until("!!document.querySelector('.home-avatar')");
    await sleep(650);
  };
  const login = async () => {
    await until("!!document.querySelector('#login-ely-pass')");
    await input('#login-ely-user', 'Player');
    await input('#login-ely-pass', 'mock');
    await click('form button[type=submit]');
  };
  const checkGallery = async () => {
    win.setSize(1120, 700);
    await load('load');
    await js("window.dispatchEvent(new Event('focus'))");
    await emitted('{progress:demo.idle}');
    await shot('night');
    const photos = [
      'meadow',
      'fort',
      'sunset',
      'fair',
      'marble',
      'throne',
      'court',
      'sloop',
      'pass',
      'gables',
      'festival',
      'lodge',
    ].map((name) =>
      fs
        .readFileSync(path.resolve(__dirname, '../../src/renderer/runner/views', name + '.jpg'))
        .toString('base64'),
    );
    await js('demo.photos=' + JSON.stringify(photos) + ';void 0');
    await click('[title="Галерея скриншотов"]');
    await until("[...document.querySelectorAll('.shot-tile img')].filter(i=>i.naturalWidth>0).length>=12");
    assert.equal(await js("!!document.querySelector('[role=dialog]')"), false);
    assert.equal(await js("demo.photoOps.some(([op])=>op==='original')"), false);
    await shot('gallery');
    await renderedTiles();
    await click('.shot-open');
    await until("document.querySelector('.shot-original')?.naturalWidth>0");
    await until("[...document.querySelectorAll('.shot-strip img')].filter(i=>i.naturalWidth>0).length===9");
    assert(
      await js(
        "[...document.querySelectorAll('.shot-strip img')].every(el=>el.clientWidth>=el.closest('button').clientWidth-1)",
      ),
    );
    await shot('original');
    await click('[aria-label="Масштаб 100%"]');
    await until(
      "document.querySelector('.shot-original').width===document.querySelector('.shot-original').naturalWidth",
    );
    const wheel = await js(`(() => {
      const el=document.querySelector('.shot-viewport');
      const r=el.getBoundingClientRect();
      return el.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:r.x+r.width/2,clientY:r.y+r.height/2,deltaY:-100}));
    })()`);
    assert.equal(wheel, false);
    await until(
      "document.querySelector('.shot-original').width>document.querySelector('.shot-original').naturalWidth",
    );
    await click('[aria-label="Вписать в окно"]');
    await until("document.querySelector('.shot-viewport').dataset.pan==='false'");
    await click('.shot-primary');
    await until("demo.photoOps.some(([op,name])=>op==='clipboard' && name===demo.gallery[0].filename)");
    await key('ArrowLeft');
    await until("document.querySelector('.shot-count')?.innerText==='68 / 68'");
    await key('ArrowRight');
    await key('Escape');
    await until("!!document.querySelector('.shot-grid')");
    await renderedTiles();
    await js("document.querySelector('.shot-open').focus()");
    await js(
      "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}))",
    );
    await until(
      "document.activeElement.dataset.id===document.querySelector('.shot-tile:last-child .shot-open')?.dataset.id && document.querySelectorAll('.shot-tile').length===8",
    );
    await js(
      "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}))",
    );
    await until(
      "document.activeElement===document.querySelector('.shot-open') && document.querySelectorAll('.shot-tile').length===60",
    );
    await click('.shot-mark');
    await js(
      "document.querySelector('.shot-tile:nth-child(3) .shot-mark').dispatchEvent(new MouseEvent('click',{shiftKey:true,bubbles:true}))",
    );
    await until("document.querySelectorAll('[data-checked=true]').length===3");
    await click('.shot-footer .shot-actions button');
    await until("demo.photoOps.some(([op,num])=>op==='copy' && num===3)");
    await input('.shot-filter input', 'закат');
    await until("document.querySelectorAll('.shot-tile').length===1");
    await input('.shot-filter input', '');
    await click('[aria-label="Следующая страница"]');
    await until("document.querySelectorAll('.shot-tile').length===8");
    win.setSize(960, 620);
    await emitted("{platform:'win32'}");
    await click('.shot-mark');
    await until("!document.querySelector('.launcher-toast')");
    await shot('selected');
    await click('.shot-footer .shot-actions button:last-child');
    await until("document.querySelectorAll('.shot-tile').length===7");
    await click('.shot-open');
    await until("document.querySelector('.shot-original')?.naturalWidth>0");
    await until("[...document.querySelectorAll('.shot-strip img')].filter(i=>i.naturalWidth>0).length===9");
    await shot('viewer-compact');
    await key('Escape');
    await key('Escape');
    await until("!!document.querySelector('.home-avatar')");
    win.setSize(1120, 700);
    await emitted("{platform:'darwin'}");
    console.log('Gallery and painted thumbnail checks passed');
  };
  const checkAvatar = async () => {
    win.setSize(1120, 700);
    await load('load');
    await emitted('{progress:demo.idle}');
    await js("window.dispatchEvent(new Event('focus'))");
    await until("document.querySelector('.home-avatar')?.getAttribute('aria-disabled')!=='true'");
    await sleep(500);
    const tap = async () => {
      const point = await js(
        "(()=>{const r=document.querySelector('.home-avatar').getBoundingClientRect();return {x:Math.round(r.x+r.width*.49),y:Math.round(r.y+r.height*.26)}})()",
      );
      wc.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 });
    };
    await tap();
    await shot('avatar-impact', 55);
    await shot('avatar-angry', 285);
    await sleep(820);
    await tap();
    await sleep(90);
    await tap();
    await until("!!document.querySelector('.run-hud')");
    await shot('enter-run', 145);
    assert.equal(await js("getComputedStyle(document.querySelector('.hero-copy')).opacity"), '0');
    await js(
      "document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',code:'ArrowLeft',bubbles:true,cancelable:true}))",
    );
    await until("document.querySelector('.run-hud')?.dataset.lane==='-1'");
    await shot('run', 175);
    await click('.run-actions [aria-label="Пауза"]');
    await until("document.querySelector('.run-hud')?.dataset.status==='paused'");
    await shot('pause');
    assert(await js("!!document.querySelector('.run-instructions') && !document.querySelector('.run-find')"));
    await click('.run-instructions button');
    await until("!!document.querySelector('.run-find')");
    await shot('ranking');
    await click('.run-buttons .mc-btn-play');
    await until("document.querySelector('.run-hud')?.dataset.status==='running'");
    await click('.run-keys [aria-label=Вправо]');
    await until("document.querySelector('.run-hud')?.dataset.lane==='0'");
    await key('Escape');
    await until(
      "!document.querySelector('.run-hud') && !!document.querySelector('.home-avatar:not(.in-run)')",
    );
    await shot('run-back');
    console.log('Avatar input and game transition passed');
  };
  const checkAdmin = async () => {
    win.setSize(1120, 700);
    await load('quiet');
    assert.equal(await js("!!document.querySelector('[aria-label=Админ-панель]')"), false);
    const id = fs
      .readFileSync(path.resolve(__dirname, '../../src/shared/constants.ts'), 'utf8')
      .match(/VOICE_BRIDGE_ALLOWED_UUIDS:[^=]*=\s*\[\s*'([a-f0-9-]+)'/)[1];
    await emitted('{account:{...demo.account,uuid:' + JSON.stringify(id) + '}}');
    await js("window.dispatchEvent(new Event('focus'))");
    await click('[aria-label=Админ-панель]');
    await until("document.querySelector('.ad-lead')?.innerText.includes('в норме')");
    for (let i = 0; i < 15; i++) {
      await js(
        'demo.staff.metrics.mspt=' +
          (i === 14 ? 25.4 : Math.round(30 + 8 * Math.sin(i) + (i % 3) * 4)) +
          ';demo.bridge()',
      );
      await sleep(22);
    }
    await until("document.querySelectorAll('.ad-bars button').length>10");
    assert.equal(await js("document.body.innerText.includes('Nord')"), false);
    await shot('admin');
    await click('.ad-metrics button:nth-child(2)');
    await until("document.querySelector('.ad-reading')?.innerText.includes('TPS')");
    await click('.ad-metrics button:nth-child(3)');
    await click('[aria-label="Обновить данные сервера"]');
    await until("demo.adminOps.some(([op,id])=>op==='refresh' && id==='demo')");
    await click('.ad-summaries section:first-child button');
    await until("document.querySelector('.ad-terminal pre')?.innerText.includes('texture')");
    assert.equal(await js("document.querySelector('.ad-terminal pre').innerText.includes('WARN')"), false);
    await click('.ad-console [data-filter=all]');
    await input('.ad-console input[type=search]', 'Server thread');
    await until("document.querySelectorAll('.ad-terminal pre span').length===6");
    await input('.ad-console input[type=search]', '');
    await shot('console');
    await click('.ad-tail button');
    await js("demo.staff.recentLogs.push('[12:06:00] More lines');demo.bridge()");
    await until("document.querySelector('.ad-tail')?.innerText.includes('Есть новые строки')");
    assert.equal(
      await js("document.querySelector('.ad-terminal pre').innerText.includes('More lines')"),
      false,
    );
    await click('.ad-tail button');
    await until("document.querySelector('.ad-terminal pre')?.innerText.includes('More lines')");
    await click('[aria-label="Сохранить и остановить сервер"]');
    await until("document.querySelector('.ad-confirm')?.innerText.includes('Сейчас в сети 7')");
    assert.equal(await js('document.activeElement.innerText'), 'Отмена');
    await key('Escape');
    await until("!document.querySelector('.ad-confirm')");
    await input('.ad-terminal form input', 'time query day');
    await click('.ad-terminal form button');
    await until("document.querySelector('.ad-terminal pre')?.innerText.includes('День 345')");
    await js(
      "document.querySelector('.ad-terminal form input').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}))",
    );
    await until("document.querySelector('.ad-terminal form input').value==='time query day'");
    await input('.ad-terminal form input', 'stop');
    await click('.ad-terminal form button');
    await until("!!document.querySelector('.ad-confirm')");
    await key('Escape');
    await until("!document.querySelector('.ad-confirm')");
    assert.deepEqual(await js("demo.adminOps.filter(([op])=>op==='command')"), [
      ['command', 'time query day', 'demo'],
    ]);
    await click('#ad-tab-overview');
    await click('.ad-summaries section:last-child button');
    await until("document.activeElement?.getAttribute('aria-label')==='Объявление в игровой чат'");
    win.setSize(960, 620);
    await emitted("{platform:'win32'}");
    await click('.ad-row[aria-expanded]');
    await shot('admin-players');
    await click('.ad-player-detail .ad-red');
    await until("document.querySelector('.ad-confirm')?.innerText.includes('Nord')");
    await key('Escape');
    await until("!document.querySelector('.ad-confirm')");
    await click('[data-filter=banned]');
    await until("document.querySelectorAll('.ad-roster article').length===1");
    await input('.ad-search input', 'ember');
    await until("document.querySelector('.ad-row strong')?.innerText==='Ember'");
    await click('#ad-tab-overview');
    await shot('admin-compact');
    await js('demo.staff.metrics.mspt=64;demo.bridge()');
    await until("document.querySelector('.ad-lead')?.innerText.includes('не успевает')");
    await js("demo.bridge('error')");
    await until("document.querySelector('.ad-lead')?.innerText.includes('Нет соединения')");
    assert.equal(await js("document.querySelector('.ad-metrics').innerText.includes('64,0')"), false);
    await shot('admin-offline');
    await click('.workspace-toolbar .ad-button');
    await until("document.querySelector('.ad-link-state')?.dataset.connected==='true'");
    await click('#ad-tab-diagnostics');
    await shot('admin-diagnostics');
    assert.equal(await js("demo.adminOps.some(([op])=>op==='pack')"), false);
    await click('#ad-tab-mods');
    await until("demo.adminOps.some(([op])=>op==='pack')");
    await until("document.querySelectorAll('.ad-inventory-list>div').length===6");
    await shot('admin-mods');
    await click('#ad-content .mc-btn-play');
    await until("!!document.querySelector('.ad-inventory-list [data-kind=renamed]')");
    await click('.ad-inventory [data-filter=different]');
    await until("document.querySelectorAll('.ad-inventory-list>div').length===5");
    await input('.ad-inventory input', 'tab-2');
    await until("document.querySelectorAll('.ad-inventory-list>div').length===1");
    await click('.ad-inventory-list button');
    await until("document.querySelector('.ad-confirm code')?.innerText==='tab-2.jar'");
    await key('Escape');
    await until("!document.querySelector('.ad-confirm')");
    await click('#ad-tab-branding');
    await shot('admin-branding');
    await js(
      "[...document.querySelectorAll('#ad-content button')].find(el=>el.innerText.includes('Опубликовать оформление')).click()",
    );
    await until("!!document.querySelector('.ad-confirm')");
    await key('Escape');
    await until("!document.querySelector('.ad-confirm')");
    await click('#ad-tab-setup');
    await shot('admin-setup');
    assert.equal(await js("demo.adminOps.filter(([op])=>op==='pack').length"), 1);
    assert.equal(await js("demo.adminOps.some(([op])=>op==='mutate')"), false);
    await emitted('{account:null}');
    await until("!!document.querySelector('.home-avatar') && !document.querySelector('.admin-panel')");
    console.log('Admin fixture passed');
  };
  try {
    if (process.env.SRZ_UI_PART === 'avatar') return await checkAvatar();
    if (process.env.SRZ_UI_PART === 'admin') return await checkAdmin();
    if (process.env.SRZ_UI_PART === 'gallery') return await checkGallery();
    await load('quiet');
    if (process.env.SRZ_UI_FALLBACK === '1') {
      assert(await js("matchMedia('(prefers-reduced-motion: reduce)').matches"));
      await until("document.querySelector('.home-avatar')?.getAttribute('aria-label').includes('2D')");
      assert(await js("!!document.querySelector('.home-avatar').getContext('2d')"));
    }
    assert.equal(await js("document.querySelectorAll('video,.snowfall').length"), 0);
    assert.equal(await js('demo.logReads'), 0);
    await shot('quiet');
    assert.equal(
      await js("performance.getEntriesByType('resource').some(r=>r.name.includes('/Runner-'))"),
      false,
    );
    await click('.destinations button:last-child');
    await until('demo.state.settings.quickPlayOnLaunch');
    await click('.destinations button:first-child');
    await until('!demo.state.settings.quickPlayOnLaunch');
    await js("window.dispatchEvent(new Event('focus'))");
    await shot('home');
    assert.equal(await js("document.querySelector('.hero-heading').innerText.includes('Дирижабли')"), false);
    const telegram = ['https://t.me/winxcy', 'https://t.me/t0nuki', 'https://t.me/belopoli'];
    assert.deepEqual(await js("[...document.querySelectorAll('.telegram-links a')].map(a => a.href)"), telegram);
    for (const url of telegram) await click('.telegram-links a[href="' + url + '"]');
    assert.deepEqual(await js('demo.externalLinks'), telegram);
    const mapButton = '.main-links button:nth-child(2)';
    await click(mapButton);
    await until("!!document.querySelector('[data-page=map]')");
    await emitted("{progress:{...demo.activity,stage:'launching'}}");
    await until("!!document.querySelector('[data-page=home]') && " + q(mapButton) + '.disabled');
    await emitted('{progress:demo.idle}');
    await until('!' + q(mapButton) + '.disabled');
    await click('.server-status');
    assert.equal(
      await js("!!document.querySelector('.play-options,.server-status .heads,.people-panel li')"),
      false,
    );
    assert.equal(await js("document.body.innerText.includes('Nord')"), false);
    await shot('players');
    await click('.people-footer button');
    await until("demo.launches[0] === 'server'");
    assert.equal(await js('demo.state.settings.quickPlayOnLaunch'), false);
    await click('.launch-stats button');
    await shot('transfer');
    await emitted('{progress:{...demo.activity,transferAt:Date.now()-4800}}');
    await until("document.querySelector('.launch-stats')?.innerText.includes('Ждём данные')");
    assert.equal(await js("document.querySelector('.launch-progress').innerText.includes('≈')"), false);
    await shot('waiting');
    await emitted('{progress:{...demo.activity,transferAt:Date.now(),bytesDownloaded:112197632}}');
    await until("document.querySelector('.launch-progress')?.innerText.includes('≈')");
    await click('.activity-run');
    await until("!!document.querySelector('.run-hud')");
    await key('Escape');
    await until("!document.querySelector('.run-hud')");
    await until("!!document.querySelector('.activity-logs')");
    await click('.activity-logs');
    await until("demo.logReads>0 && document.body.innerText.includes('NeoForge')");
    await input('input[type=search]', 'neoforge');
    await until("document.body.innerText.includes('1 из 4')");
    await click('.log-search button');
    const reads = await js('demo.logReads');
    await shot('logs');
    assert.equal(await js('demo.logReads'), reads);
    await key('Escape');
    await until("!document.querySelector('[role=dialog]')");
    await click('.activity-actions .mc-btn-matte');
    await until("!!document.querySelector('.launch-button')");
    await js('demo.expired=true');
    await click('.server-status');
    await click('.people-footer button');
    await login();
    await until('demo.launches.length===3');
    assert.deepEqual(await js('demo.launches'), ['server', 'server', 'server']);
    await click('.activity-run');
    await until("!!document.querySelector('.run-hud')");
    await emitted(
      "{isGameRunning:true,progress:{...demo.activity,stage:'running',detail:'Загружаются моды',percent:-1}}",
    );
    await until("!!document.querySelector('.launch-progress')");
    assert.equal(
      await js("document.querySelector('[role=progressbar]').hasAttribute('aria-valuenow')"),
      false,
    );
    await until("!!document.querySelector('.run-hud')");
    await key('Escape');
    await until("!document.querySelector('.run-hud')");
    await shot('opening');
    await emitted("{isGameWindowReady:true,progress:{...demo.activity,stage:'running',percent:100}}");
    await until(q(mapButton) + '.disabled');
    await js(q(mapButton) + '.click()');
    assert(await js("!!document.querySelector('[data-page=home]')"));
    await click('.activity-actions .mc-btn-matte');
    await shot('confirm');
    await key('Escape');
    await until("!document.querySelector('.activity-actions [role=alert]')");
    await click('.activity-actions .mc-btn-matte');
    await click('.activity-actions .mc-btn-danger');
    await until("!!document.querySelector('.launch-button')");
    await click(mapButton);
    await until("!!document.querySelector('[data-page=map]')");
    win.setSize(960, 620);
    await load('guest');
    await shot('guest');
    assert.equal(await js("document.querySelectorAll('.telegram-links a').length"), 3);
    await click('.server-status');
    await click('.people-footer button');
    await js('demo.twoFactor=true');
    await login();
    await until("document.activeElement?.id==='login-ely-totp'");
    await input('#login-ely-totp', '000 000');
    await click('form button[type=submit]');
    await until("!!document.querySelector('form [role=alert]') && document.activeElement.selectionEnd===6");
    await shot('two-factor');
    await input('#login-ely-totp', '123 456');
    assert.equal(await js("document.querySelector('#login-ely-totp').value"), '123456');
    await click('form button[type=submit]');
    await until("demo.launches[0]==='server'");
    win.setSize(1120, 700);
    await click('.activity-run');
    await until("!!document.querySelector('.run-hud')");
    await emitted(
      "{isGameRunning:true,isGameWindowReady:true,progress:{stage:'running',percent:100,message:'Игра запущена'}}",
    );
    await until("!document.querySelector('.run-hud') && !!document.querySelector('.running')");
    await load('offline');
    await shot('offline');
    await click('.menu-once');
    await until("demo.launches[0]==='menu'");
    assert.equal(await js('demo.state.settings.quickPlayOnLaunch'), true);
    await click('.activity-actions .mc-btn-matte');
    // When the server is full, surface a one-time route to the menu. While
    // refreshing, combine repeated "online" events and discard stale responses.
    win.setSize(960, 620);
    await js("window.dispatchEvent(new Event('focus'))");
    await js('demo.nextPing=()=>({...demo.online(),playersOnline:25,latencyMs:321});void 0');
    await click('.retry-link');
    await until("document.body.innerText.includes('Сервер заполнен')");
    await shot('full');
    await click('.server-status');
    assert.equal(await js("!!document.querySelector('.people-footer .mc-btn-play')"), false);
    await key('Escape');
    const previousPings = await js('demo.pings');
    await js('demo.nextPing=()=>new Promise(resolve=>demo.release=resolve);demo.refresh();demo.refresh()');
    await until('!!demo.release');
    assert.equal(await js('demo.pings'), previousPings + 1);
    await emitted(
      "{activeManifest:{...demo.state.activeManifest,profileId:'other'},serverPing:demo.online()}",
    );
    await js('demo.release({...demo.online(),playersOnline:23})');
    await until("document.querySelector('.server-line').innerText.includes('8 / 25')");
    await checkGallery();
    if (process.env.SRZ_UI_FALLBACK === '1') {
      assert.equal(await js("document.querySelectorAll('video').length"), 0);
    }
    await emitted('{progress:demo.activity}');
    win.setSize(960, 620);
    await emitted("{platform:'win32'}");
    await click('.launch-stats button');
    await shot('windows-compact');
    await click('.activity-actions .mc-btn-matte');
    await click('[aria-label="Настройки"]');
    await click('.settings-nav button:nth-of-type(3)');
    await click('.settings-body [role=switch]');
    await shot('settings');
    await click('.settings-footer .mc-btn-play');
    await until("demo.state.settings.reduceEffects && !document.querySelector('video')");
    await emitted('{lastSession:demo.summary}');
    await until("!document.querySelector('.launcher-toast')");
    await shot('home-session');
    await click('.last-session');
    await click('.review-bars button:nth-child(13)');
    await until("document.body.innerText.includes('Сервер не успевал')");
    await shot('session');
    await js(
      "document.querySelector('.review-bars button[aria-pressed=true]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))",
    );
    await until(
      "document.querySelector('.review-bars button:nth-child(14)').getAttribute('aria-pressed')==='true' && document.activeElement===document.querySelector('.review-bars button:nth-child(14)')",
    );
    await click('.session-review .quick-action');
    await until("!!document.querySelector('.settings-panel')");
    await key('Escape');
    await click('.friends-link');
    await until("document.body.innerText.includes('В сети')");
    assert.equal(await js("document.querySelectorAll('.people-panel li').length"), 2);
    assert.equal(await js("document.body.innerText.includes('Kira')"), false);
    await shot('friends');
    await key('Escape');
    await emitted("{installedVersion:'1.0.30',updateDiff:demo.diff,progress:demo.idle}");
    await shot('pack-update');
    await click('.show-changes');
    await shot('pack-changes');
    await input('.pack-preview input', 'WINDOW');
    await until("document.querySelectorAll('.pack-files li').length===1");
    assert.equal(
      await js("document.querySelector('.pack-files .select-text').innerText"),
      'mods/sredizemye-window.jar',
    );
    await click('.pack-preview-actions .mc-btn-play');
    await until("!!document.querySelector('.launch-progress') && !document.querySelector('.pack-preview')");
    await emitted("{progress:{...demo.idle,message:'Загрузка отменена'},updateDiff:null}");
    await until(
      "!!document.querySelector('.destinations') && document.body.innerText.includes('Загрузка отменена')",
    );
    await emitted(
      "{progress:demo.idle,packProblem:'launcher-required',offlineModeBanner:'Для этой сборки требуется новая версия лаунчера.',launcherUpdate:{available:true,latestVersion:'1.8.1'}}",
    );
    await until("document.querySelector('.launch-label')?.innerText==='К обновлению'");
    await click('.launch-button');
    await until(
      "!!document.querySelector('.panel-notices') && document.body.innerText.includes('Установить')",
    );
    await key('Escape');
    await emitted(
      "{packProblem:'verification',launcherUpdate:null,offlineModeBanner:'Не удалось подтвердить подпись сборки.'}",
    );
    await until("document.body.innerText.includes('Сборка не прошла проверку')");
    await shot('verification');
    await emitted(
      "{packProblem:undefined,offlineModeBanner:null,progress:{...demo.idle,stage:'error',message:'Не удалось запустить игру',detail:'Не удалось проверить файл Minecraft.'}}",
    );
    await shot('launch-error');
    await click('.launch-summary button');
    await until("!!document.querySelector('.log-search')");
    await checkAvatar();
    await checkAdmin();
    console.log('Renderer smoke passed');
  } finally {
    await wc.loadURL('about:blank');
  }
}
app
  .whenReady()
  .then(run)
  .then(
    () => setImmediate(() => app.quit()),
    (err) => {
      console.error(err);
      setImmediate(() => app.exit(1));
    },
  );
