import assert from 'node:assert/strict';
import test from 'node:test';

async function load(file, name) {
  let exported;
  try {
    exported = (await import(file))[name];
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || !error.message.includes(`extension/${file.split('/').pop()}`)) throw error;
  }
  assert.equal(typeof exported, 'function', `${name} must be available`);
  return exported;
}

const videoId = 'M7lc1UVf-VE';
const otherVideo = 'dQw4w9WgXcQ';
const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

function makeDocument() {
  const events = new Map();
  const selectors = new Map();
  const document = {
    title: 'A documentary - YouTube',
    visibilityState: 'visible',
    documentElement: { lang: 'en' },
    querySelector(selector) { return selectors.get(selector) ?? null; },
    addEventListener(name, listener) { events.set(name, listener); }
  };
  return { document, selectors, emit: (name, target) => events.get(name)?.({ target }) };
}

async function fixture({ readTranscript } = {}) {
  const createPlayer = await load('../extension/player.mjs', 'createPlayer');
  const { document, selectors, emit } = makeDocument();
  const location = { href: watchUrl };
  const controls = new Map();
  const video = {
    paused: true, duration: 120, currentTime: 50, currentSrc: 'blob:video',
    readyState: 4, playbackRate: 1, muted: false, volume: 0.8, isConnected: true,
    seekable: { length: 1, start: () => 0, end: () => 120 },
    async play() { this.paused = false; },
    pause() { this.paused = true; }
  };
  const classes = new Set();
  const player = {
    classList: { contains: (name) => classes.has(name) },
    querySelector(selector) { return controls.get(selector) ?? null; },
    querySelectorAll(selector) { return selector === 'video' ? [video] : []; }
  };
  selectors.set('#movie_player', player);
  controls.set('video.html5-main-video', video);
  let pageVideoId = videoId;
  selectors.set('ytd-watch-flexy[video-id]', { getAttribute: () => pageVideoId });
  let id = 0;
  const adapter = createPlayer({ document, location, newId: () => String(++id), readTranscript, sleep: async () => {} });
  const snapshot = () => adapter.handle('snapshot', { tabId: 7 });
  const changeVideo = (id) => {
    location.href = `https://www.youtube.com/watch?v=${id}`;
    pageVideoId = id;
  };
  return { snapshot, adapter, location, controls, classes, video, document, emit, changeVideo, player };
}

function event() {
  const listeners = [];
  return { addListener: (listener) => listeners.push(listener), emit: (...args) => Promise.all(listeners.map((fn) => fn(...args))) };
}

test('snapshot identifies the current document and reads actual media', async () => {
  const { snapshot } = await fixture();
  const result = await snapshot();
  assert.equal(result.status, 'ok');
  assert.equal(result.target.tabId, 7);
  assert.equal(result.target.videoId, videoId);
  assert.equal(result.video.title, 'A documentary');
  assert.equal(result.video.currentTime, 50);
  assert.equal(result.video.volume, 80);
  assert.deepEqual((await snapshot()).target, result.target);
});

test('same-document navigation rejects a command for the previous video', async () => {
  const { snapshot, adapter, changeVideo, video } = await fixture();
  const { target } = await snapshot();
  changeVideo(otherVideo);
  const result = await adapter.handle('playback', { tabId: 7, target, command: { action: 'seekRelative', seconds: 10 } });
  assert.equal(result.status, 'stale_target');
  assert.equal(video.currentTime, 50);
  const current = await snapshot();
  assert.equal(current.target.documentId, target.documentId);
  assert.notEqual(current.target.generation, target.generation);
  assert.equal(current.target.videoId, otherVideo);
});

test('a same-video media reload invalidates the previously captured target', async () => {
  const { snapshot, adapter, video, emit } = await fixture();
  const { target } = await snapshot();
  emit('emptied', video);
  assert.equal((await adapter.handle('playback', { tabId: 7, target, command: { action: 'play' } })).status, 'stale_target');
  assert.equal(video.paused, true);
});

test('live seek clamps to the seekable window and returns the previous position', async () => {
  const { snapshot, adapter, video } = await fixture();
  video.duration = Infinity;
  video.seekable = { length: 1, start: () => 25, end: () => 65 };
  const { target } = await snapshot();
  const result = await adapter.handle('playback', { tabId: 7, target, command: { action: 'seekRelative', seconds: 30 } });
  assert.equal(result.status, 'applied');
  assert.equal(result.beforeSeconds, 50);
  assert.equal(result.video.currentTime, 65);
  assert.equal(result.video.duration, null);
});

test('a sponsor seek whose interval no longer contains playback leaves media alone', async () => {
  const { snapshot, adapter, video } = await fixture();
  const { target } = await snapshot();
  const result = await adapter.handle('playback', { tabId: 7, target, command: { action: 'seekAbsolute', seconds: 40, interval: [30, 40] } });
  assert.equal(result.status, 'unchanged');
  assert.equal(video.currentTime, 50);
});

test('a platform ad blocks playhead effects after the target was captured', async () => {
  const { snapshot, adapter, classes, video } = await fixture();
  const { target } = await snapshot();
  classes.add('ad-showing');
  const result = await adapter.handle('playback', { tabId: 7, target, command: { action: 'seekAbsolute', seconds: 62 } });
  assert.equal(result.status, 'platform_ad');
  assert.equal(video.currentTime, 50);
});

test('play reports the browser gesture rejection without falsely acknowledging playback', async () => {
  const { snapshot, adapter, video } = await fixture();
  video.play = async () => { throw Object.assign(new Error('Autoplay'), { name: 'NotAllowedError' }); };
  const { target } = await snapshot();
  assert.equal((await adapter.handle('playback', { tabId: 7, target, command: { action: 'play' } })).status, 'needs_user_gesture');
  assert.equal(video.paused, true);
});

test('settings report observed playback rate, volume, and mute state', async () => {
  const { snapshot, adapter } = await fixture();
  const { target } = await snapshot();
  for (const [setting, value] of [['rate', 1.5], ['volume', 25], ['muted', true]]) {
    const result = await adapter.handle('settings', { tabId: 7, target, command: { setting, value } });
    assert.equal(result.status, 'applied');
    assert.equal(result.video[setting], value);
    assert.equal((await adapter.handle('settings', { tabId: 7, target, command: { setting, value } })).status, 'unchanged');
  }
});

test('caption toggle dispatches a visible control and confirms the requested state', async () => {
  const { snapshot, adapter, controls } = await fixture();
  let active = false;
  controls.set('.ytp-subtitles-button', {
    getAttribute: (name) => name === 'aria-pressed' ? String(active) : null,
    click() { active = !active; }
  });
  const { target } = await snapshot();
  const result = await adapter.handle('settings', { tabId: 7, target, command: { setting: 'captions', value: true } });
  assert.equal(result.status, 'applied');
  assert.equal(result.video.captions, true);
});

test('transcript completion cannot return cues from an out-of-date video', async () => {
  let fixtureState;
  const readTranscript = async ({ video, videoId, isCurrent }) => {
    assert.equal(video, fixtureState.video);
    assert.equal(videoId, 'M7lc1UVf-VE');
    assert.equal(isCurrent(), true);
    fixtureState.changeVideo(otherVideo);
    assert.equal(isCurrent(), false);
    return { status: 'ok', cues: [{ text: 'Old video text' }] };
  };
  fixtureState = await fixture({ readTranscript });
  const { snapshot, adapter } = fixtureState;
  const { target } = await snapshot();
  const result = await adapter.handle('transcript', { tabId: 7, target, range: { startSeconds: 30, endSeconds: 50 } });
  assert.deepEqual(result, { status: 'stale_target' });
});

async function bridgeFixture() {
  const createBridge = await load('../extension/background.mjs', 'createBridge');
  const port = { onMessage: event(), onDisconnect: event(), sent: [], postMessage(message) { this.sent.push(message); } };
  const clicks = event();
  let foreground = false;
  let granted = false;
  let requests = 0;
  let dispatches = 0;
  let afterPing;
  let rejectEffect = false;
  let effects = 0;
  const tabs = [
    { id: 7, url: watchUrl, active: true, windowId: 2 },
    { id: 8, url: 'https://www.youtube.com/', active: false, windowId: 2 },
    { id: 10, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', active: false, windowId: 2 },
    { id: 9, url: 'https://youtube.com/watch?v=M7lc1UVf-VE', active: true, windowId: 3 }
  ];
  const chrome = {
    runtime: { onStartup: event(), onInstalled: event(), connectNative: () => port },
    action: { onClicked: clicks, setBadgeText: async () => {}, setTitle: async () => {} },
    permissions: {
      contains: async () => granted,
      request: async () => { requests++; return (granted = true); }
    },
    alarms: { onAlarm: event(), get: async () => undefined, create: async () => {}, clear: async () => {} },
    storage: { session: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    windows: {
      getAll: async () => [{ id: 2, focused: foreground }, { id: 3, focused: false }],
      getLastFocused: async () => ({ id: 2, focused: foreground })
    },
    scripting: { executeScript: async () => [] },
    tabs: {
      query: async () => tabs,
      get: async (id) => tabs.find((tab) => tab.id === id),
      sendMessage: async (_id, { op }) => {
        dispatches++;
        if (op === 'ping') {
          afterPing?.();
        } else {
          effects++;
          if (rejectEffect) throw new Error('Browser response was lost');
        }
        return { status: 'ok' };
      }
    }
  };
  const bridge = createBridge(chrome);
  await bridge.start();
  return {
    port,
    send: async (op, payload) => {
      await port.onMessage.emit({ version: 1, id: String(port.sent.length), op, payload });
      return port.sent.at(-1).result;
    },
    grant: () => clicks.emit(),
    requests: () => requests,
    foreground: (value) => { foreground = value; },
    dispatches: () => dispatches,
    effects: () => effects,
    rejectEffect: () => { rejectEffect = true; },
    soleWatchUntilDispatch: () => {
      tabs.splice(1);
      afterPing = () => tabs.push({ id: 8, url: 'https://www.youtube.com/', active: false, windowId: 2 });
    }
  };
}

test('native bridge announces protocol and inventories approved YouTube origins', async () => {
  const bridge = await bridgeFixture();
  assert.deepEqual(bridge.port.sent, [{ version: 1, type: 'hello' }]);
  assert.deepEqual(await bridge.send('inventory', {}), { status: 'permission_required' });
  await bridge.grant();
  await bridge.grant();
  assert.equal(bridge.requests(), 1);
  assert.deepEqual(await bridge.send('inventory', {}), {
    status: 'ok',
    tabs: [
      { tabId: 7, active: true, focused: false, lastFocused: true, watch: true },
      { tabId: 8, active: false, focused: false, lastFocused: true, watch: false },
      { tabId: 10, active: false, focused: false, lastFocused: true, watch: true }
    ]
  });
});

test('foreground native operations require the approved active tab and window', async () => {
  const bridge = await bridgeFixture();
  await bridge.grant();
  assert.equal((await bridge.send('snapshot', { tabId: 7, selection: 'foreground' })).status, 'stale_target');
  assert.equal((await bridge.send('snapshot', { tabId: 10, selection: 'foreground', allowUnfocused: true })).status, 'stale_target');
  assert.equal(bridge.dispatches(), 0);
  assert.equal((await bridge.send('snapshot', { tabId: 7, selection: 'foreground', allowUnfocused: true })).status, 'ok');
  bridge.foreground(true);
  assert.equal((await bridge.send('snapshot', { tabId: 7, selection: 'foreground' })).status, 'ok');
});

test('a second YouTube tab appearing before dispatch invalidates the background selection', async () => {
  const bridge = await bridgeFixture();
  await bridge.grant();
  bridge.soleWatchUntilDispatch();
  const result = await bridge.send('snapshot', { tabId: 7, selection: 'background' });
  assert.equal(result.status, 'stale_target');
  assert.equal(bridge.effects(), 0);
});

test('a failed effect acknowledgement reports uncertainty without retrying the effect', async () => {
  const bridge = await bridgeFixture();
  await bridge.grant();
  bridge.rejectEffect();
  const target = { tabId: 7, documentId: 'document', videoId, generation: 'generation' };
  const result = await bridge.send('playback', { tabId: 7, target, command: { action: 'seekRelative', seconds: 10 } });
  assert.equal(result.status, 'uncertain');
  assert.equal(bridge.effects(), 1);
});

test('duplicate native request IDs deliver at most one relative effect', async () => {
  const bridge = await bridgeFixture();
  await bridge.grant();
  const request = {
    version: 1,
    id: 'same-request',
    op: 'playback',
    payload: {
      tabId: 7,
      target: { tabId: 7, documentId: 'document', videoId, generation: 'generation' },
      command: { action: 'seekRelative', seconds: 10 }
    }
  };
  await Promise.all([bridge.port.onMessage.emit(request), bridge.port.onMessage.emit(request)]);
  assert.equal(bridge.effects(), 1);
  assert.deepEqual(bridge.port.sent.map((reply) => reply.result?.status), [undefined, 'ok', 'ok']);
});

function makeSettingsMenu(controls, onSelected = () => {}) {
  let open = false;
  let section = 'root';
  const selection = { quality: 'Авто (1080p)', captions: 'Выкл.' };
  const labels = {
    quality: ['Авто', '1080p Premium', '1080p HD', '720p', '720p60 HD'],
    captions: ['Выкл.', 'английский (создано автоматически)', 'русский']
  };
  function item(label, selected, click, content) {
    return {
      getAttribute: (name) => name === 'aria-checked' && selected !== null ? String(selected) : null,
      querySelector: (selector) => {
        if (selector === '.ytp-menuitem-label') return { textContent: label };
        if (selector === '.ytp-menuitem-content' && content) return { textContent: content };
        return null;
      },
      click
    };
  }
  controls.set('.ytp-settings-button', { click() { open = !open; section = 'root'; } });
  controls.set('.ytp-settings-menu', {
    get hidden() { return !open; },
    querySelectorAll: () => section === 'root'
      ? [
        item('Качество', null, () => { section = 'quality'; }, selection.quality),
        item('Субтитры (2)', null, () => { section = 'captions'; }, selection.captions)
      ]
      : labels[section].map((label) => item(label, selection[section] === label, () => {
        selection[section] = label;
        section = 'root';
        onSelected();
      }))
  });
  return { isOpen: () => open, selection };
}

test('quality selects the exact non-Premium setting and reads back the localized UI', async () => {
  const { snapshot, adapter, controls, document } = await fixture();
  document.documentElement.lang = 'ru';
  const { selection, isOpen } = makeSettingsMenu(controls);
  const { target } = await snapshot();
  const result = await adapter.handle('settings', { tabId: 7, target, command: { setting: 'quality', value: '1080p' } });
  assert.equal(result.status, 'applied');
  assert.equal(result.video.quality, '1080p HD');
  assert.equal(selection.quality, '1080p HD');
  assert.equal(isOpen(), false);
});

test('quality readback tolerates the reload caused by selecting a resolution on the same watch page', async () => {
  const { snapshot, adapter, controls, video, emit } = await fixture();
  const { isOpen } = makeSettingsMenu(controls, () => { video.currentSrc = 'blob:changed'; emit('loadstart', video); });
  const { target } = await snapshot();
  const result = await adapter.handle('settings', { tabId: 7, target, command: { setting: 'quality', value: '1080p' } });
  assert.equal(result.status, 'applied');
  assert.equal(result.video.quality, '1080p HD');
  assert.notEqual(result.target.generation, target.generation);
  assert.equal(isOpen(), false);
});

test('caption language resolves a BCP 47 code using the watch-page language', async () => {
  const { snapshot, adapter, controls, document } = await fixture();
  document.documentElement.lang = 'ru';
  const { selection } = makeSettingsMenu(controls);
  const { target } = await snapshot();
  const result = await adapter.handle('settings', { tabId: 7, target, command: { setting: 'captionLanguage', value: 'en' } });
  assert.equal(result.status, 'applied');
  assert.equal(result.video.captionLanguage, 'английский (создано автоматически)');
  assert.equal(selection.captions, 'английский (создано автоматически)');
});

test('an absent resolution does not choose a different quality', async () => {
  const { snapshot, adapter, controls } = await fixture();
  const { selection, isOpen } = makeSettingsMenu(controls);
  const { target } = await snapshot();
  const result = await adapter.handle('settings', { tabId: 7, target, command: { setting: 'quality', value: 2160 } });
  assert.deepEqual(result, { status: 'unavailable', available: ['Авто', '1080p Premium', '1080p HD', '720p', '720p60 HD'] });
  assert.equal(selection.quality, 'Авто (1080p)');
  assert.equal(isOpen(), false);
});

test('an absent caption language reports the readable choices', async () => {
  const { snapshot, adapter, controls } = await fixture();
  makeSettingsMenu(controls);
  const { target } = await snapshot();
  const result = await adapter.handle('settings', { tabId: 7, target, command: { setting: 'captionLanguage', value: 'zh' } });
  assert.deepEqual(result, { status: 'unavailable', available: ['Выкл.', 'английский (создано автоматически)', 'русский'] });
});

test('quality honors an explicit frame rate for a resolution', async () => {
  const { snapshot, adapter, controls } = await fixture();
  const { selection } = makeSettingsMenu(controls);
  const { target } = await snapshot();
  const result = await adapter.handle('settings', { tabId: 7, target, command: { setting: 'quality', value: '720p 60' } });
  assert.equal(result.status, 'applied');
  assert.equal(selection.quality, '720p60 HD');
});

test('a zero-width seekable window reports unavailable for a different position', async () => {
  const { snapshot, adapter, video } = await fixture();
  video.seekable = { length: 1, start: () => 50, end: () => 50 };
  const { target } = await snapshot();
  assert.equal((await adapter.handle('playback', { tabId: 7, target, command: { action: 'seekAbsolute', seconds: 62 } })).status, 'unavailable');
  assert.equal(video.currentTime, 50);
});

test('browser toolbar keyboard focus does not block a verified visible YouTube tab', async () => {
  const { snapshot, adapter, document, video } = await fixture();
  document.hasFocus = () => false;
  const { target } = await snapshot();
  const result = await adapter.handle('playback', { tabId: 7, target, selection: 'foreground', command: { action: 'seekAbsolute', seconds: 62 } });
  assert.equal(result.status, 'applied');
  assert.equal(video.currentTime, 62);
});

test('a seek followed by player reload reports uncertain and never invites a second seek', async () => {
  const { snapshot, adapter, video, emit } = await fixture();
  let position = video.currentTime;
  Object.defineProperty(video, 'currentTime', {
    get: () => position,
    set: value => { position = value; emit('loadstart', video); },
  });
  const { target } = await snapshot();
  assert.equal((await adapter.handle('playback', { tabId: 7, target, command: { action: 'seekRelative', seconds: 10 } })).status, 'uncertain');
  assert.equal(position, 60);
});
