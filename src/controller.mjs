function chooseTarget(tabs, allowUnfocused) {
  const foreground = tabs.filter(tab => tab.active && tab.focused);
  if (foreground.length > 1) return { status: 'ambiguous_target' };
  if (foreground.length === 1 && foreground[0].watch) {
    return { status: 'ok', tab: foreground[0], selection: 'foreground' };
  }
  if (allowUnfocused && !foreground.length) {
    const previousForeground = tabs.filter(tab => tab.active && tab.lastFocused);
    if (previousForeground.length === 1 && previousForeground[0].watch) {
      return { status: 'ok', tab: previousForeground[0], selection: 'foreground', allowUnfocused: true };
    }
  }
  if (tabs.length === 1 && tabs[0].watch) return { status: 'ok', tab: tabs[0], selection: 'background' };
  if (tabs.length > 1) return { status: 'ambiguous_target' };
  return { status: 'no_target' };
}

function targetKey(peer, target) {
  return JSON.stringify([peer, target.tabId, target.documentId, target.videoId, target.generation]);
}

export function createController({ bridge, sponsor, notes, isVoiceOSOverlay = () => false }) {
  const checkpoints = new Map();

  async function select() {
    let peers = bridge.peers();
    if (!peers.length && bridge.waitForPeer) {
      await bridge.waitForPeer();
      peers = bridge.peers();
    }
    if (!peers.length) return { status: 'bridge_disconnected' };
    const [inventories, overlay] = await Promise.all([
      Promise.all(peers.map(async peer => ({ peer, ...await bridge.request(peer, 'inventory', {}) }))),
      isVoiceOSOverlay(),
    ]);
    const tabs = [];
    const incomplete = inventories.find(inventory => inventory.status !== 'ok');
    for (const inventory of inventories.filter(inventory => inventory.status === 'ok')) {
      for (const tab of inventory.tabs) tabs.push({ ...tab, peer: inventory.peer });
    }
    const selected = chooseTarget(tabs, overlay);
    if (incomplete && (selected.status !== 'ok' || selected.selection !== 'foreground' || selected.allowUnfocused)) {
      return { status: incomplete.status };
    }
    return selected;
  }

  async function capture() {
    const selected = await select();
    if (selected.status !== 'ok') return selected;
    const { tab, selection, allowUnfocused } = selected;
    const payload = { tabId: tab.tabId, selection, ...(allowUnfocused && { allowUnfocused }) };
    const snapshot = await bridge.request(tab.peer, 'snapshot', payload);
    if (snapshot.status !== 'ok') return snapshot;
    return { status: 'ok', peer: tab.peer, payload: { ...payload, target: snapshot.target }, video: snapshot.video };
  }

  async function playback({ action, seconds, category = 'sponsor' }) {
    const captureResult = await capture();
    if (captureResult.status !== 'ok') return captureResult;
    const { peer, payload, video } = captureResult;
    if (video.ad) return { status: 'platform_ad' };
    const key = targetKey(peer, payload.target);
    let command = { action };
    if (action === 'rewind' || action === 'forward') {
      command = { action: 'seekRelative', seconds: (seconds ?? 10) * (action === 'rewind' ? -1 : 1) };
    }
    if (action === 'seek') command = { action: 'seekAbsolute', seconds };
    if (action === 'undo') {
      const before = checkpoints.get(key);
      if (before === undefined) return { status: 'no_undo' };
      command = { action: 'seekAbsolute', seconds: before };
    }
    if (action === 'skipSegment') {
      const found = await sponsor.getSegments(video.videoId, category, video.duration);
      if (found.status !== 'ok') return found;
      const segment = found.segments.find(({ startSeconds, endSeconds }) => startSeconds <= video.currentTime && video.currentTime < endSeconds);
      if (!segment) return { status: 'no_segment' };
      const { startSeconds, endSeconds } = segment;
      const latest = await select();
      if (latest.status !== 'ok' || latest.tab.peer !== peer || latest.tab.tabId !== payload.tabId || latest.selection !== payload.selection || latest.allowUnfocused !== payload.allowUnfocused) {
        return { status: 'stale_target' };
      }
      command = { action: 'seekAbsolute', seconds: endSeconds, interval: [startSeconds, endSeconds] };
    }
    const result = await bridge.request(peer, 'playback', { ...payload, command });
    if (action === 'undo' && ['applied', 'unchanged', 'uncertain'].includes(result.status)) checkpoints.delete(key);
    if (action !== 'undo' && result.status === 'applied' && Number.isFinite(result.beforeSeconds)) {
      checkpoints.delete(key);
      checkpoints.set(key, result.beforeSeconds);
      if (checkpoints.size > 64) checkpoints.delete(checkpoints.keys().next().value);
    }
    return result;
  }

  async function settings(command) {
    const captureResult = await capture();
    if (captureResult.status !== 'ok') return captureResult;
    if (captureResult.video.ad) return { status: 'platform_ad' };
    return bridge.request(captureResult.peer, 'settings', { ...captureResult.payload, command });
  }

  async function context({ includeTranscript = false, seconds = 15 } = {}) {
    const captureResult = await capture();
    if (captureResult.status !== 'ok') return captureResult;
    const { video, peer, payload } = captureResult;
    if (!includeTranscript || video.ad) return { status: 'ok', video };
    const range = {
      startSeconds: Math.max(0, video.currentTime - seconds),
      endSeconds: Math.min(video.duration ?? Infinity, video.currentTime + 0.001),
    };
    const transcript = await bridge.request(peer, 'transcript', { ...payload, range });
    if (transcript.status === 'ok') {
      const current = transcript.cues.find(({ startSeconds, endSeconds }) => startSeconds <= video.currentTime && endSeconds > video.currentTime);
      const preceding = transcript.cues.findLast(({ startSeconds }) => startSeconds <= video.currentTime);
      if (current) transcript.position = { kind: 'current', cue: current };
      else if (preceding) transcript.position = { kind: 'preceding', cue: preceding };
    }
    return { status: 'ok', video, range, transcript };
  }

  async function prepareNote({ kind, seconds, startSeconds, endSeconds, text }) {
    const captureResult = await capture();
    if (captureResult.status !== 'ok') return captureResult;
    const { video, peer, payload } = captureResult;
    if (video.ad) return { status: 'platform_ad' };
    const end = endSeconds ?? video.currentTime;
    const recent = seconds ?? (kind === 'quote' ? 15 : 30);
    const start = startSeconds ?? (kind === 'bookmark' || kind === 'dictation' ? end : Math.max(0, end - recent));
    if (start > end || end > video.duration || end - start > 120 || !Number.isFinite(video.duration)) {
      return { status: 'invalid_range' };
    }
    const range = { startSeconds: start, endSeconds: end };
    if (kind === 'bookmark' || kind === 'dictation') return notes.prepare({ kind, video, range, text });
    const transcript = await bridge.request(peer, 'transcript', { ...payload, range });
    if (transcript.status !== 'ok' || !transcript.cues?.length) {
      return { status: transcript.status === 'ok' ? 'transcript_unavailable' : transcript.status, video, range };
    }
    let cues = transcript.cues;
    let chosenRange = range;
    if (kind === 'quote' && seconds === undefined && startSeconds === undefined && endSeconds === undefined) {
      const last = cues.at(-1);
      cues = [last];
      chosenRange = { startSeconds: last.startSeconds, endSeconds: Math.min(last.endSeconds ?? end, video.duration) };
    }
    return notes.prepare({ kind, video, range: chosenRange, cues, language: transcript.language, source: transcript.source });
  }

  return { playback, settings, context, prepareNote, saveNote: args => notes.save(args) };
}
