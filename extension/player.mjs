const WATCH_ORIGIN = 'https://www.youtube.com';
const EPSILON = 0.02;
const MENU_NAMES = {
  quality: /^(quality|качество)$/,
  captionLanguage: /^(subtitles(?:\/cc)?|captions|субтитры)(?:\s*\(\d+\))?$/
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const status = (value) => ({ status: value });

function watchVideoId(href) {
  const url = new URL(href);
  const id = url.searchParams.get('v');
  return url.origin === WATCH_ORIGIN && url.pathname === '/watch' && /^[\w-]{11}$/.test(id ?? '') ? id : null;
}

function isVisible(element) {
  return Boolean(element && !element.hidden && element.getAttribute?.('aria-hidden') !== 'true'
    && (!element.getClientRects || element.getClientRects().length > 0));
}

function canClick(element) {
  return isVisible(element) && !element.disabled && element.getAttribute?.('aria-disabled') !== 'true';
}

function captionsButton(player) {
  return player.querySelector('.ytp-subtitles-button');
}

function captionsEnabled(player) {
  const value = captionsButton(player)?.getAttribute('aria-pressed');
  if (value === 'true' || value === 'false') return value === 'true';
  return undefined;
}

const normalize = (text) => text.normalize('NFKC').trim().toLowerCase();
const settingsMenu = (player) => player.querySelector('.ytp-settings-menu');
const menuItems = (player) => Array.from(settingsMenu(player)?.querySelectorAll('.ytp-menuitem') ?? []);
const itemLabel = (item) => (item?.querySelector('.ytp-menuitem-label')?.textContent ?? item?.textContent ?? '').trim();
const itemValue = (item) => item?.querySelector('.ytp-menuitem-content')?.textContent?.trim();
const menuCategory = (player, setting) => menuItems(player).find((item) => MENU_NAMES[setting].test(normalize(itemLabel(item))));

function qualityMatcher(value) {
  const label = normalize(String(value));
  if (label === 'auto' || label === 'авто') return (text) => /^(auto|авто)(?:\s|$|\()/.test(normalize(text));
  const resolution = /^(\d{3,4})(?:p\s*(\d{2,3})?)?$/.exec(label);
  if (resolution) {
    const [, pixels, frameRate] = resolution;
    const frames = frameRate ? `\\s*${frameRate}` : '(?:\\s*\\d{2,3})?';
    const option = new RegExp(`^${pixels}p${frames}(?:\\s+(?:hd|hdr|[248]k))*$`);
    return (text) => option.test(normalize(text));
  }
  return (text) => normalize(text) === label;
}

function languageMatcher(value, pageLocale) {
  const labels = new Set([normalize(value)]);
  if (/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(value)) {
    for (const locale of new Set([pageLocale, 'en', 'ru'].filter(Boolean))) {
      try {
        const label = new Intl.DisplayNames(locale, { type: 'language', fallback: 'none' }).of(value);
        if (label) labels.add(normalize(label));
      } catch {
        // A locale or language not recognized by Intl can still match a literal menu label.
      }
    }
  }
  return (text) => {
    const label = normalize(text);
    return labels.has(label) || labels.has(label.replace(/\s*\((?:auto-generated|создано автоматически)\)$/, ''));
  };
}

function closestSeekableTime(video, requested) {
  let nearest;
  for (let index = 0; index < video.seekable.length; index++) {
    const start = video.seekable.start(index);
    const end = video.seekable.end(index);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    const clamped = Math.min(end, Math.max(start, requested));
    if (nearest === undefined || Math.abs(clamped - requested) < Math.abs(nearest - requested)) nearest = clamped;
  }
  return nearest;
}

const sameIdentity = (before, after) => before?.tabId === after?.tabId && before?.documentId === after?.documentId
  && before?.videoId === after?.videoId;
const sameTarget = (before, after) => sameIdentity(before, after) && before?.generation === after?.generation;
const expired = (payload) => Number.isFinite(payload.expiresAt) && Date.now() >= payload.expiresAt;

async function settlePlay(promise) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise).then(() => null),
      new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), 1500); })
    ]);
  } catch (error) {
    return error?.name === 'NotAllowedError' ? 'needs_user_gesture' : 'unavailable';
  } finally {
    clearTimeout(timer);
  }
}

export function createPlayer({
  document,
  location,
  newId = () => crypto.randomUUID(),
  readTranscript = async (input) => (await import('./transcript.mjs')).readTranscript(input),
  sleep: wait = sleep
}) {
  const documentId = newId();
  let current;
  let navigating = false;
  let queue = Promise.resolve();

  const invalidate = () => { current = undefined; };
  document.addEventListener('yt-navigate-start', () => { navigating = true; invalidate(); });
  document.addEventListener('yt-navigate-finish', () => { navigating = false; invalidate(); });
  for (const event of ['emptied', 'loadstart']) {
    document.addEventListener(event, ({ target }) => {
      if (target === current?.video) invalidate();
    }, true);
  }

  function locate(tabId) {
    const videoId = watchVideoId(location.href);
    const displayedId = document.querySelector('ytd-watch-flexy[video-id]')?.getAttribute('video-id');
    if (!videoId || navigating || (displayedId && displayedId !== videoId)) {
      invalidate();
      return null;
    }
    const player = document.querySelector('#movie_player');
    const videos = player?.querySelectorAll('video');
    const video = player?.querySelector('video.html5-main-video') ?? (videos?.length === 1 ? videos[0] : null);
    if (!video?.isConnected) {
      invalidate();
      return null;
    }
    const source = video.currentSrc;
    if (current?.video !== video || current.player !== player || current.target.videoId !== videoId || current.source !== source) {
      current = { player, video, source, target: { tabId, documentId, videoId, generation: newId() } };
    }
    return current;
  }

  function isAd(player) {
    return player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
  }

  function videoView({ player, video, target }) {
    const title = document.querySelector('ytd-watch-metadata h1 yt-formatted-string, #title h1')?.textContent?.trim()
      || document.title.replace(/ - YouTube$/, '').trim();
    const captions = captionsEnabled(player);
    const quality = itemValue(menuCategory(player, 'quality'));
    const captionLanguage = itemValue(menuCategory(player, 'captionLanguage'));
    return {
      videoId: target.videoId,
      title,
      currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
      duration: Number.isFinite(video.duration) ? video.duration : null,
      paused: video.paused,
      rate: video.playbackRate,
      volume: Math.round(video.volume * 100),
      muted: video.muted,
      ad: isAd(player),
      ...(captions === undefined ? {} : { captions }),
      ...(quality ? { quality } : {}),
      ...(captionLanguage ? { captionLanguage } : {})
    };
  }

  function lostForeground(payload) {
    return payload.selection === 'foreground' && document.visibilityState === 'hidden';
  }

  function checked(payload, expected, allowMediaReload = false) {
    if (expired(payload)) return status('timeout');
    const target = locate(payload.tabId);
    if (lostForeground(payload)) return status('stale_target');
    if (!target || !sameIdentity(target.target, expected)) return status('stale_target');
    if (isAd(target.player)) return status('platform_ad');
    if (!allowMediaReload && !sameTarget(target.target, expected)) return status('stale_target');
    return target;
  }

  async function observe(payload, expected, read, allowMediaReload = false) {
    const deadline = performance.now() + 1000;
    for (let attempt = 0; attempt < 20 && performance.now() < deadline; attempt++) {
      const now = checked(payload, expected, allowMediaReload);
      if (now.status) return now;
      const observed = read(now);
      if (observed) return { now, observed };
      await wait(50);
    }
    return status('timeout');
  }

  async function confirm(payload, expected, matches, extra = {}) {
    const result = await observe(payload, expected, matches);
    if (result.status) return status('uncertain');
    return { status: 'applied', target: result.now.target, video: videoView(result.now), ...extra };
  }

  async function selectMenuSetting(payload, target, setting, value) {
    if (typeof value !== 'string' && (setting !== 'quality' || !Number.isFinite(value))) return status('unavailable');
    if (!String(value).trim() || String(value).length > 128) return status('unavailable');
    const matches = setting === 'quality' ? qualityMatcher(value) : languageMatcher(value, document.documentElement.lang);
    const { player } = target;
    const button = player.querySelector('.ytp-settings-button');
    if (!canClick(button)) return status('unavailable');
    const opened = !isVisible(settingsMenu(player));
    let selectedOption = false;
    if (opened) button.click();
    try {
      const category = await observe(payload, target.target, ({ player }) => {
        return isVisible(settingsMenu(player)) ? menuCategory(player, setting) : null;
      });
      if (category.status) return category.status === 'timeout' ? status('unavailable') : category;
      const activeCategory = checked(payload, target.target);
      if (activeCategory.status) return activeCategory;
      const item = category.observed;
      if (!canClick(item)) return status('unavailable');
      if (matches(itemValue(item) ?? '')) return status('unchanged');
      item.click();

      const options = await observe(payload, target.target, ({ player }) => {
        if (!isVisible(settingsMenu(player))) return null;
        const items = menuItems(player).filter((item) => item.getAttribute('aria-checked') !== null);
        return items.length ? items : null;
      });
      if (options.status) return options.status === 'timeout' ? status('unavailable') : options;
      const activeOptions = checked(payload, target.target);
      if (activeOptions.status) return activeOptions;
      const availableOptions = options.observed.filter((item) => canClick(item) && itemLabel(item));
      const candidates = availableOptions.filter((item) => matches(itemLabel(item)));
      const exact = candidates.find((item) => normalize(itemLabel(item)) === normalize(String(value)));
      const option = exact ?? (candidates.length === 1 ? candidates[0] : null);
      if (!option) return { status: 'unavailable', available: [...new Set(availableOptions.map(itemLabel))] };
      if (option.getAttribute('aria-checked') === 'true') return status('unchanged');
      const chosenLabel = itemLabel(option);
      selectedOption = true;
      option.click();

      const result = await observe(payload, target.target, ({ player }) => {
        const currentValue = itemValue(menuCategory(player, setting));
        if (currentValue && normalize(currentValue) === normalize(chosenLabel)) return currentValue;
        const checkedItem = menuItems(player).find((item) => item.getAttribute('aria-checked') === 'true'
          && normalize(itemLabel(item)) === normalize(chosenLabel));
        return checkedItem && itemLabel(checkedItem);
      }, true);
      if (result.status) return status('uncertain');
      return {
        status: 'applied',
        target: result.now.target,
        video: { ...videoView(result.now), [setting]: result.observed }
      };
    } finally {
      if (opened && checked(payload, target.target, selectedOption).player === player && isVisible(settingsMenu(player)) && canClick(button)) {
        button.click();
      }
    }
  }

  async function playback(payload, target) {
    const { command } = payload;
    const { video } = target;
    if (command?.action === 'play' || command?.action === 'pause') {
      const wantPaused = command.action === 'pause';
      if (video.paused === wantPaused) return status('unchanged');
      if (wantPaused) {
        video.pause();
      } else {
        const error = await settlePlay(video.play());
        if (error === 'needs_user_gesture') return status(error);
        if (error || checked(payload, target.target).status) return status('uncertain');
      }
      return confirm(payload, target.target, ({ video }) => video.paused === wantPaused);
    }

    if (command?.action !== 'seekRelative' && command?.action !== 'seekAbsolute') return status('unsupported');
    if (!Number.isFinite(command.seconds) || !Number.isFinite(video.currentTime)) return status('unavailable');
    const beforeSeconds = video.currentTime;
    if (command.interval !== undefined) {
      const interval = command.interval;
      if (!Array.isArray(interval) || interval.length !== 2 || !interval.every(Number.isFinite)
        || interval[0] < 0 || interval[0] >= interval[1]) return status('unavailable');
      if (beforeSeconds < interval[0] || beforeSeconds >= interval[1]) return status('unchanged');
    }
    const requested = command.action === 'seekRelative' ? beforeSeconds + command.seconds : command.seconds;
    if (!Number.isFinite(requested)) return status('unavailable');
    const time = closestSeekableTime(video, requested);
    if (time === undefined) return status('unavailable');
    if (Math.abs(beforeSeconds - time) < EPSILON) return status('unchanged');
    video.currentTime = time;
    return confirm(payload, target.target,
      ({ video }) => !video.seeking && Math.abs(video.currentTime - time) < 0.5,
      { beforeSeconds });
  }

  async function settings(payload, target) {
    const { setting, value } = payload.command ?? {};
    const { video, player } = target;
    switch (setting) {
      case 'rate':
        if (!Number.isFinite(value) || value < 0.25 || value > 4) return status('unavailable');
        if (Math.abs(video.playbackRate - value) < EPSILON) return status('unchanged');
        video.playbackRate = value;
        return confirm(payload, target.target, ({ video }) => Math.abs(video.playbackRate - value) < EPSILON);
      case 'volume':
        if (!Number.isFinite(value) || value < 0 || value > 100) return status('unavailable');
        if (Math.abs(video.volume * 100 - value) < EPSILON) return status('unchanged');
        video.volume = value / 100;
        return confirm(payload, target.target, ({ video }) => Math.abs(video.volume * 100 - value) < EPSILON);
      case 'muted':
        if (typeof value !== 'boolean') return status('unavailable');
        if (video.muted === value) return status('unchanged');
        video.muted = value;
        return confirm(payload, target.target, ({ video }) => video.muted === value);
      case 'captions': {
        const button = captionsButton(player);
        const currentValue = captionsEnabled(player);
        if (typeof value !== 'boolean' || currentValue === undefined || !canClick(button)) return status('unavailable');
        if (currentValue === value) return status('unchanged');
        button.click();
        return confirm(payload, target.target, ({ player }) => captionsEnabled(player) === value);
      }
      case 'captionLanguage':
      case 'quality':
        return selectMenuSetting(payload, target, setting, value);
      default:
        return status('unsupported');
    }
  }

  async function handle(op, payload) {
    if (op === 'snapshot') {
      if (expired(payload)) return status('timeout');
      const target = locate(payload.tabId);
      if (lostForeground(payload)) return status('stale_target');
      if (payload.target && !sameTarget(target?.target, payload.target)) return status('stale_target');
      if (!target) return status('unavailable');
      return { status: 'ok', target: target.target, video: videoView(target) };
    }
    const ready = checked(payload, payload.target);
    if (ready.status) return ready;
    switch (op) {
      case 'playback':
        return playback(payload, ready);
      case 'settings':
        return settings(payload, ready);
      case 'transcript': {
        const isCurrent = () => !checked(payload, ready.target).status;
        const result = await readTranscript({ document, video: ready.video, videoId: ready.target.videoId, range: payload.range, isCurrent });
        const observed = checked(payload, ready.target);
        return observed.status ? observed : result;
      }
      default:
        return status('unsupported');
    }
  }

  return {
    handle(op, payload) {
      if (op === 'snapshot') return handle(op, payload).catch(() => status('unavailable'));
      const result = queue.then(() => handle(op, payload)).catch(() => status('unavailable'));
      queue = result;
      return result;
    }
  };
}

const listenerKey = Symbol.for('voiceos.youtube.player');
if (globalThis.chrome?.runtime?.onMessage && globalThis.document && !globalThis[listenerKey]) {
  const { runtime } = chrome;
  const adapter = createPlayer({ document, location });
  globalThis[listenerKey] = true;
  runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== runtime.id || message?.channel !== 'voiceos-player') return false;
    if (message.op === 'ping') {
      reply(status('ok'));
      return false;
    }
    adapter.handle(message.op, message.payload).then(reply);
    return true;
  });
}
