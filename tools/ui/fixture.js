// Isolated renderer fixture. The production build does not import or package this file.
(() => {
  const handlers = new Map();
  const account = {
    type: 'ely',
    username: 'Player',
    uuid: '11111111-1234-4321-8123-111111111111',
    skinModel: 'classic',
  };
  const sample = ['Nord', 'Vesta', 'Kira', 'Alex'].map((name, i) => ({
    name,
    id: account.uuid.slice(0, -1) + i,
  }));
  const server = {
    host: 'play.example.org',
    port: 25565,
    name: 'Средиземье',
    bluemapUrl: 'https://example.org',
  };
  const settings = {
    ramMb: 6144,
    mirrorMode: 'auto',
    selectedProfileId: 'demo',
    closeOnLaunch: false,
    customJvmArgs: '',
    feedBaseUrls: ['https://example.org'],
    verifyBeforeLaunch: true,
    graphicsPreset: 'balanced',
    graphicsAuto: true,
    quickPlayOnLaunch: false,
    timeOfDayBackground: false,
    fixedBackground: 'night',
  };
  const idle = { stage: 'idle', percent: 0, message: 'Готов к запуску' };
  const state = {
    appVersion: '1.8.2',
    totalRamMb: 16384,
    platform: 'darwin',
    arch: 'arm64',
    account,
    settings,
    activeManifest: {
      profileId: 'demo',
      instanceId: 'example',
      subtitle: 'Дирижабли, заводы Create, 3D-карта и голосовой чат',
      authMode: 'ely-online',
      version: '1.0.31',
      minecraft: '1.21.1',
      javaMajor: 21,
      loader: { type: 'neoforge', version: '21.1.268' },
      server,
      files: [{ path: 'mods/example.jar', size: 210000000 }],
      changelog: ['Настольные игры в Средиземье'],
    },
    installedVersion: '1.0.31',
    installedSequence: 200,
    progress: idle,
    isGameRunning: false,
    isGameWindowReady: false,
    serverPing: null,
    displacedMods: [],
  };
  const emit = (patch) => {
    Object.assign(state, patch);
    handlers.get('onStateChanged')?.(structuredClone(state));
  };
  const online = () => ({
    online: true,
    playersOnline: 8,
    playersMax: 25,
    friendsOnline: state.account ? sample.slice(0, 2).map(({ name }) => ({ name, badge: '' })) : [],
    friendStatus: 'partial',
    latencyMs: 52,
    checkedAt: new Date().toISOString(),
  });
  const activity = {
    startedAt: Date.now() - 17000,
    stage: 'syncing-pack',
    message: 'Загрузка файлов сборки (24/58)',
    percent: 53,
    bytesDownloaded: 111149056,
    bytesTotal: 209715200,
    speedBps: 6291456,
    source: 'Modrinth',
    detail: 'create-aeronautics-1.3.3.jar · Modrinth',
    cancellable: true,
  };
  const rows = ['Проверка сессии Ely.by', 'Minecraft 1.21.1', 'NeoForge 21.1.268', 'Сервер не ответил'].map(
    (text, i) => ({
      text,
      source: i ? 'minecraft' : 'auth',
      level: i === 3 ? 'warn' : 'info',
      ts: new Date().toISOString(),
    }),
  );
  const test = (window.demo = {
    externalLinks: [],
    state,
    emit,
    account,
    idle,
    activity,
    launches: [],
    photoOps: [],
    photos: [],
    gallery: Array.from({ length: 68 }, (_, i) => ({
      filename:
        i === 64
          ? 'Закат.png'
          : '2026-12-18_12.' +
            String(59 - (i % 60)).padStart(2, '0') +
            '.' +
            String(59 - (i % 45)).padStart(2, '0') +
            '.jpg',
      sizeBytes: 2750230 - i * 17753,
      mtimeMs: Date.UTC(2026, 11, 18, 12, 59 - i, 59 - (i % 45)),
    })),
    logReads: 0,
    pings: 0,
    online,
    nextPing: online,
    expired: false,
    diff: {
      available: true,
      currentVersion: '1.0.30',
      latestVersion: '1.0.31',
      addedMods: ['tour.jar'],
      updatedMods: ['sredizemye-tab.jar', 'sredizemye-window.jar'],
      removedMods: ['old.jar'],
      changes: [
        { kind: 'added', path: 'mods/tour.jar', size: 1024000 },
        { kind: 'updated', path: 'mods/sredizemye-tab.jar', size: 136500 },
        { kind: 'updated', path: 'mods/sredizemye-window.jar', size: 10240 },
        { kind: 'removed', path: 'mods/old.jar' },
        ...['video', 'sound', 'server', 'lang', 'menu'].map((name) => ({
          kind: 'updated',
          path: 'config/' + name + '.toml',
          size: 2080,
        })),
      ],
    },
    summary: {
      avgFps: 86.2,
      minutes: [81, 78, 81, 86, 99, 103, 93, 64, 74, 91, 86, 43, 35, 46, 75, 87, 89, 99, 110, 91].map(
        (fps, i) => ({
          at: Date.UTC(2026, 11, 18, 13, 20 + i),
          fps,
          low: Math.round(0.55 * fps),
          ping: i === 1 ? 318 : 52 + i,
          mspt: i === 12 ? 67.8 : 24,
          tps: i === 12 ? 15 : 20,
          partial: i === 19,
        }),
      ),
    },
    async refresh() {
      window.dispatchEvent(new Event('online'));
    },
  });
  const staff = {
    players: [
      'Nord',
      'Vesta',
      'Frost',
      'Rowan',
      'Eira',
      'Quill',
      'Rook',
      'Juniper',
      'Ember',
      'Pine',
      'Snowfall',
      'Birch',
    ].map((name, i) => ({
      name,
      uuid: '00000000-0000-4000-a000-0000000000' + String(i).padStart(2, '0'),
      online: i < 7,
      banned: i === 8,
      whitelisted: i % 2 === 0,
      op: i === 1,
      banReason: i === 8 ? 'Спам' : null,
      firstSeenMs: Date.UTC(2026, 10, 17 - i),
      lastSeenMs: Date.UTC(2026, 11, 18 - i, 13, 25 - i),
      totalPlaySeconds: 7356 + i * 912,
      joinCount: 340 - i,
      pingMs: i < 7 ? 29 + i * 17 : null,
    })),
    metrics: {
      onlineCount: 7,
      maxPlayers: 25,
      tps: 19.98,
      mspt: 25.4,
      ramUsedMb: 5360,
      ramMaxMb: 12288,
      uptimeSeconds: 65169,
      whitelistEnabled: true,
      mcVersion: '1.21.1',
    },
    recentLogs: [
      '[12:04:10] [Server thread/INFO] Saving players',
      '[12:04:12] [Server thread/INFO] Saved the game',
      '[12:04:15] [Server thread/WARN] Delayed tick, running 118 ms behind',
      '[12:04:17] [Server thread/INFO] Preparing spawn area',
      '[12:05:05] [Worker/ERROR] Could not read texture atlas',
      '[12:05:16] [Server thread/WARN] Missing optional data pack',
      '[12:05:22] [Server thread/INFO] Registry sync complete',
    ],
  };
  staff.onlinePlayers = staff.players
    .filter((p) => p.online)
    .map((p) => ({
      ...p,
      dimension: 'minecraft:overworld',
      x: 127,
      y: 68,
      z: -264,
      health: 20,
      gameMode: 'survival',
    }));
  test.clientMods = ['create.jar', 'tab.jar', 'frost.jar', 'sodium.jar', 'shader-utils.jar', 'map.jar'].map(
    (name, i) => ({
      path: 'mods/' + name,
      policy: 'managed',
      size: 7500000 - i * 414002,
      sha1: String(i).repeat(40),
      sha256: String(i).repeat(64),
      urls: ['https://example.org/mods/' + name],
    }),
  );
  test.staff = staff;
  test.adminOps = [];
  test.bridge = (status = 'connected', targetProfileId = 'demo') => {
    const snapshot = status === 'connected' ? { ...staff, capturedAt: new Date().toISOString() } : null;
    handlers.get('onAdminState')?.(
      structuredClone({
        targetProfileId,
        status,
        snapshot,
        error: status === 'error' ? 'Сервер не ответил' : null,
      }),
    );
  };
  window.sredizemye = {
    openExternal: async (url) => { test.externalLinks.push(url); },
    runnerBoard: async () => ({
      day: new Date().toISOString().slice(0, 10),
      hasFriends: true,
      entries: ['Nord', 'Игрок', 'Vesta', 'Player', 'Игрок'].map((name, i) => ({
        name,
        self: i === 3,
        friend: i === 0 || i === 2,
        score: 5400 - i * 725,
        metres: 1085 - i * 132,
        stars: 0,
        daily: false,
      })),
    }),
    adminGetSecretsStatus: async () => ({
      githubRepo: 'example/demo',
      hasGithubToken: true,
      hasPterodactylKey: false,
      pterodactylServerId: 'demo',
      pterodactylUrl: 'https://example.org',
    }),
    adminConnectBridge: async (id) => {
      test.adminOps.push(['connect', id]);
      test.bridge('connected', id);
      return { ok: true };
    },
    adminRefreshSnapshot: async (id) => {
      test.adminOps.push(['refresh', id]);
      test.bridge('connected', id);
      return { ok: true };
    },
    adminDisconnectBridge: async () => {
      test.adminOps.push(['disconnect']);
      test.bridge('disconnected');
    },
    adminRunCommand: async (cmd, id) => {
      test.adminOps.push(['command', cmd, id]);
      return { ok: true, output: ['День 345'] };
    },
    adminLogsTail: async () => ({ ok: true, lines: staff.recentLogs }),
    adminListDiagReports: async () => ({ ok: true, reports: [], totalCount: 0 }),
    adminListServerMods: async () => ({
      ok: true,
      mods: [
        ...test.clientMods
          .slice(0, 4)
          .map((m, i) => ({
            filename: i === 1 ? 'tab-2.jar' : m.path.slice(5),
            size: m.size,
            sha256: i === 2 ? 'c'.repeat(64) : m.sha256,
          })),
        { filename: 'server-tools.jar', size: 69434, sha256: 'b'.repeat(64) },
      ],
    }),
    adminPlanModSync: async () => ({
      ok: true,
      plan: {
        resultingFiles: test.clientMods,
        unchangedCount: 2,
        toAdd: [],
        toRemove: [],
        serverOnlySkipped: [],
        clientOnlyKept: [],
        nonModrinthCustom: [],
      },
    }),
    adminLoadRemotePack: async (profileId) => {
      test.adminOps.push(['pack', profileId]);
      return {
        ok: true,
        baseRevisionSha: '1000000000000000000000000000000000000000',
        currentMods: test.clientMods,
        workflows: [],
        config: {
          profileId,
          version: '1.0.31',
          minLauncher: '1.8.0',
          displayName: 'Средиземье',
          subtitle: 'Зимний сезон',
          announcement: '',
          changelog: ['Новый сезон'],
          backgroundUrl: '',
          backgroundVideoUrl: '',
          wordmarkUrl: '',
          serverName: server.name,
          serverHost: server.host,
          serverPort: server.port,
          bluemapUrl: server.bluemapUrl,
          recommendedRamMb: 6144,
          minecraft: '1.21.1',
          loaderType: 'neoforge',
          loaderVersion: '21.1.268',
          modsCount: 0,
        },
      };
    },
    ...Object.fromEntries(
      [
        'adminPublishChanges',
        'adminDeleteServerMod',
        'adminKickPlayer',
        'adminSetWhitelist',
        'adminBanPlayer',
        'adminStopServer',
        'adminSetOp',
        'adminBroadcast',
      ].map((name) => [
        name,
        async () => {
          test.adminOps.push(['mutate', name]);
          return { ok: true };
        },
      ]),
    ),
    ...Object.fromEntries(
      [
        'onProgress',
        'onStateChanged',
        'onMapState',
        'onAdminState',
        'onVoiceState',
        'onWindowStateChanged',
      ].map((name) => [
        name,
        (cb) => {
          handlers.set(name, cb);
          return () => handlers.delete(name);
        },
      ]),
    ),
    getBootstrapState: async () => structuredClone(state),
    closeMapView: async () => {},
    setMapViewVisible: async () => {},
    setMapViewBounds: async () => {},
    openMapView: async () => ({ ok: false, error: 'Нет связи с картой' }),
    getGraphicsStatus: async () => ({
      differences: [],
      cpuThreads: 10,
      displayHz: 120,
      decision: { reason: 'Подходит для этого компьютера' },
      shaders: [],
    }),
    listScreenshots: async () => structuredClone(test.gallery),
    screenshotBytes: async (item, kind) => {
      test.photoOps.push([kind, item.filename]);
      const i = test.gallery.findIndex((p) => p.filename === item.filename);
      return Uint8Array.from(atob(test.photos[i % test.photos.length]), (c) => c.charCodeAt(0));
    },
    copyScreenshotToClipboard: async (p) => {
      test.photoOps.push(['clipboard', p.filename]);
      return { ok: true };
    },
    transferScreenshots: async (mode, items) => {
      test.photoOps.push([mode, items.length]);
      if (mode === 'move')
        test.gallery = test.gallery.filter((p) => !items.some((f) => f.filename === p.filename));
      return { completed: items.length, failed: 0 };
    },
    pingServer: async () => {
      test.pings++;
      return test.nextPing();
    },
    getRecentLogs: async (after) => {
      test.logReads++;
      return { cursor: rows.length, entries: rows.slice(after || 0) };
    },
    updateSettings: async (patch) => {
      Object.assign(settings, patch);
      emit({ settings });
      return settings;
    },
    loginEly: async ({ totpToken: code }) => {
      if (test.twoFactor && code !== '123456') return { ok: false, requires2FA: true };
      emit({ account });
      return { ok: true, account };
    },
    play: async (destination) => {
      test.launches.push(destination);
      if (test.expired) {
        test.expired = false;
        return { ok: false, sessionExpired: true };
      }
      emit({ progress: { ...activity, destination } });
      return { ok: true };
    },
    cancelLaunch: async () => emit({ progress: idle }),
    killGame: async () => emit({ progress: idle, isGameRunning: false, isGameWindowReady: false }),
  };
  state.serverPing = online();
  const mode = location.search.slice(1);
  if (mode === 'load') state.progress = activity;
  if (mode === 'guest') {
    state.account = null;
    state.installedVersion = null;
    state.settings.fixedBackground = 'day';
  }
  if (mode === 'quiet') settings.reduceEffects = true;
  if (mode === 'offline') {
    settings.quickPlayOnLaunch = true;
    state.serverPing = { ...online(), online: false, error: 'Сервер не ответил' };
    test.nextPing = () => ({ ...state.serverPing, checkedAt: new Date().toISOString() });
  }
})();
