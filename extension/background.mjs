const VERSION = 1;
const NATIVE_HOST = 'com.voiceos.youtube_bridge';
const YOUTUBE_ORIGIN = 'https://www.youtube.com';
const YOUTUBE_PERMISSION = { origins: [`${YOUTUBE_ORIGIN}/*`] };
const RETRY_ALARM = 'voiceos-native-reconnect';
const RETRY_ATTEMPT = 'nativeRetryAttempt';
const MAX_CACHED_REPLIES = 128;
const CHANNEL = 'voiceos-player';
const COMMAND_WINDOW_MS = 4000;

const status = (value) => ({ status: value });
const isObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function youtubeUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === YOUTUBE_ORIGIN ? url : null;
  } catch {
    return null;
  }
}

function isWatchPage(url) {
  return url?.pathname === '/watch' && /^[\w-]{11}$/.test(url.searchParams.get('v') ?? '');
}

export function createBridge(chrome) {
  let port;
  let siteGranted = false;
  const { runtime } = chrome;

  async function updateBadge() {
    await Promise.all([
      chrome.action.setBadgeText({ text: !siteGranted ? 'SET' : port ? '' : 'OFF' }),
      chrome.action.setTitle({
        title: !siteGranted ? 'VoiceOS · Click to grant YouTube access'
          : port ? 'VoiceOS · YouTube access granted'
            : 'VoiceOS · Click to reconnect the native bridge'
      })
    ]);
  }

  async function refreshPermission() {
    siteGranted = await chrome.permissions.contains(YOUTUBE_PERMISSION);
    await updateBadge();
    return siteGranted;
  }

  async function inventory() {
    const [tabs, windows, lastWindow] = await Promise.all([
      chrome.tabs.query({ url: YOUTUBE_PERMISSION.origins[0] }),
      chrome.windows.getAll(),
      chrome.windows.getLastFocused().catch(() => null)
    ]);
    const focusedWindows = new Set(windows.filter((window) => window.focused).map((window) => window.id));
    return {
      status: 'ok',
      tabs: tabs.flatMap((tab) => {
        const url = youtubeUrl(tab.url);
        if (!url || !Number.isInteger(tab.id)) return [];
        return [{
          tabId: tab.id,
          active: tab.active === true,
          focused: focusedWindows.has(tab.windowId),
          lastFocused: tab.windowId === lastWindow?.id,
          watch: isWatchPage(url)
        }];
      })
    };
  }

  async function checkTab(payload) {
    if (!Number.isInteger(payload.tabId) || payload.tabId < 0) return status('unavailable');
    const tab = await chrome.tabs.get(payload.tabId).catch(() => null);
    if (!isWatchPage(youtubeUrl(tab?.url))) return status(payload.target ? 'stale_target' : 'unavailable');
    if (payload.selection === 'foreground') {
      const window = await chrome.windows.getLastFocused().catch(() => null);
      if (!tab.active || window?.id !== tab.windowId || (!window.focused && payload.allowUnfocused !== true)) {
        return status('stale_target');
      }
    } else if (payload.selection === 'background') {
      const youtubeTabs = (await chrome.tabs.query({ url: YOUTUBE_PERMISSION.origins[0] }))
        .filter((candidate) => youtubeUrl(candidate.url));
      if (youtubeTabs.length !== 1 || youtubeTabs[0].id !== tab.id) return status('stale_target');
    }
    return status('ok');
  }

  const send = (tabId, op, payload) => chrome.tabs.sendMessage(tabId, { channel: CHANNEL, op, payload }, { frameId: 0 });

  async function route(op, payload) {
    if (!['inventory', 'snapshot', 'playback', 'settings', 'transcript'].includes(op)) return status('unsupported');
    // Read the current grant again so access revocation takes effect before dispatch.
    if (!(await chrome.permissions.contains(YOUTUBE_PERMISSION))) return status('permission_required');
    if (op === 'inventory') return inventory();
    if (op !== 'snapshot' && !isObject(payload.target)) return status('stale_target');

    const before = await checkTab(payload);
    if (before.status !== 'ok') return before;
    try {
      await send(payload.tabId, 'ping');
    } catch {
      await chrome.scripting.executeScript({ target: { tabId: payload.tabId }, files: ['player.js'] });
    }
    const after = await checkTab(payload);
    if (after.status !== 'ok') return after;
    if (Date.now() >= payload.expiresAt) return status('timeout');
    try {
      const result = await send(payload.tabId, op, payload);
      return isObject(result) && typeof result.status === 'string' ? result : status('unavailable');
    } catch {
      // The receiver may have applied the command before the channel closed.
      return status(op === 'playback' || op === 'settings' ? 'uncertain' : 'unavailable');
    }
  }

  async function scheduleReconnect() {
    const saved = await chrome.storage.session.get(RETRY_ATTEMPT);
    const attempt = saved[RETRY_ATTEMPT] ?? 0;
    await chrome.storage.session.set({ [RETRY_ATTEMPT]: Math.min(attempt + 1, 3) });
    await chrome.alarms.create(RETRY_ALARM, { delayInMinutes: 2 ** attempt });
  }

  function connect() {
    if (port) return;
    let connection;
    try {
      connection = runtime.connectNative(NATIVE_HOST);
    } catch {
      void scheduleReconnect().catch(() => {});
      return;
    }
    port = connection;
    const replies = new Map();
    const inFlight = new Map();

    function disconnected() {
      if (port !== connection) return;
      port = undefined;
      void scheduleReconnect().catch(() => {});
      void updateBadge().catch(() => {});
    }

    connection.onDisconnect.addListener(() => {
      void runtime.lastError;
      disconnected();
    });
    let handshakeComplete = false;
    connection.onMessage.addListener(async (request) => {
      if (!isObject(request) || typeof request.id !== 'string' || request.id.length === 0 || request.id.length > 128) return;

      if (request.version === VERSION && !handshakeComplete) {
        handshakeComplete = true;
        void chrome.storage.session.remove(RETRY_ATTEMPT).catch(() => {});
      }
      if (!replies.has(request.id) && !inFlight.has(request.id)) {
        const requestResult = request.version === VERSION && isObject(request.payload)
          ? route(request.op, { ...request.payload, expiresAt: Date.now() + COMMAND_WINDOW_MS }).catch(() => status('unavailable'))
          : Promise.resolve(status('unsupported'));
        inFlight.set(request.id, requestResult.then((result) => {
          inFlight.delete(request.id);
          replies.set(request.id, result);
          if (replies.size > MAX_CACHED_REPLIES) replies.delete(replies.keys().next().value);
          return result;
        }));
      }
      const result = replies.get(request.id) ?? await inFlight.get(request.id);
      if (port !== connection) return;
      try {
        connection.postMessage({ version: VERSION, id: request.id, result });
      } catch {
        disconnected();
      }
    });

    try {
      connection.postMessage({ version: VERSION, type: 'hello' });
      void updateBadge().catch(() => {});
    } catch {
      disconnected();
    }
  }

  async function start() {
    const alarm = await chrome.alarms.get(RETRY_ALARM);
    if (!alarm) connect();
    await refreshPermission();
  }

  async function reconnectNow() {
    await Promise.all([chrome.alarms.clear(RETRY_ALARM), chrome.storage.session.remove(RETRY_ATTEMPT)]);
    connect();
  }

  async function onAction() {
    if (!siteGranted) {
      // Start the permission request in the click handler's user gesture.
      await chrome.permissions.request(YOUTUBE_PERMISSION);
    }
    await refreshPermission();
    await reconnectNow();
  }

  runtime.onStartup.addListener(() => reconnectNow().catch(() => {}));
  runtime.onInstalled.addListener(() => start().catch(() => {}));
  chrome.action.onClicked.addListener(() => onAction().catch(() => {}));
  chrome.permissions.onAdded?.addListener(() => refreshPermission().catch(() => {}));
  chrome.permissions.onRemoved?.addListener(() => refreshPermission().catch(() => {}));
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === RETRY_ALARM) connect();
  });

  return { start };
}

if (globalThis.chrome?.runtime?.connectNative) {
  const bridge = createBridge(chrome);
  void bridge.start().catch(() => {});
}
