import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTranscript } from '../extension/transcript.mjs';

const range = { startSeconds: 30, endSeconds: 50 };
const alwaysCurrent = () => true;

function cue(startTime, endTime, text) {
  return { startTime, endTime, text };
}

function row(timestamp, text) {
  return { querySelector(selector) {
    if (selector.includes('segment-timestamp')) return { textContent: timestamp };
    if (selector.includes('segment-text')) return { textContent: text };
    return null;
  } };
}

function modernRow(timestamp, text) {
  return {
    checkVisibility: () => true,
    querySelector(selector) {
      if (selector.includes('.ytwTranscriptSegmentViewModelTimestamp')) return { textContent: timestamp };
      if (selector.includes('.ytAttributedStringHost')) return { textContent: text };
      return null;
    },
  };
}

function transcriptPage({
  open = false, onOpen, onExpand, anotherPanel = false, descriptionCollapsed = false,
  modernPanel = false, entries = [row('0:40', 'Вывод автора')],
} = {}) {
  let visible = open;
  let opened = 0;
  let closed = 0;
  let expanded = !descriptionCollapsed;
  const descriptionActions = [];
  const clicks = new Set();
  const dispatchViewerClick = (element) => {
    for (const listener of clicks) listener({ isTrusted: true, composedPath: () => [element] });
  };
  const description = { querySelector(selector) {
    if (selector === '#expand') return {
      checkVisibility: () => !expanded,
      click() {
        expanded = true;
        descriptionActions.push('expand');
        onExpand?.();
      },
    };
    if (selector === '#collapse') return {
      checkVisibility: () => expanded,
      click() { expanded = false; descriptionActions.push('collapse'); },
    };
    return null;
  } };
  const panel = {
    matches(selector) {
      return selector.includes(modernPanel ? ':has(transcript-segment-view-model)' : 'engagement-panel-searchable-transcript');
    },
    getAttribute(name) { return name === 'visibility' && !visible ? 'ENGAGEMENT_PANEL_VISIBILITY_HIDDEN' : null; },
    checkVisibility() { return visible; },
    querySelectorAll(selector) {
      return selector.includes(modernPanel ? 'transcript-segment-view-model' : 'ytd-transcript-segment-renderer')
        ? entries : [];
    },
    querySelector(selector) {
      return selector.includes('visibility-button')
        ? { click() { visible = false; closed++; } }
        : null;
    },
  };
  const document = {
    addEventListener(_type, listener) { clicks.add(listener); },
    removeEventListener(_type, listener) { clicks.delete(listener); },
    querySelectorAll(selector) {
      if (selector.includes('ENGAGEMENT_PANEL_VISIBILITY_EXPANDED')) {
        return anotherPanel ? [{ checkVisibility: () => true }] : [];
      }
      if (panel.matches(selector)) return [panel];
      if (selector.includes('#description-inline-expander')) return [description];
      if (selector.includes('ytd-video-description-transcript-section-renderer')) return [{
        checkVisibility() { return expanded; },
        click() {
          visible = true;
          opened++;
          onOpen?.({
            clickDescription: () => dispatchViewerClick(description),
            clickPanel: () => dispatchViewerClick(panel),
          });
        },
      }];
      return [];
    },
  };
  return { document, actions: () => ({ opened, closed }), descriptionActions };
}

test('reads overlapping cues from the selected legitimate caption track', async () => {
  const video = { textTracks: [
    { kind: 'metadata', mode: 'showing', cues: [cue(35, 40, 'ignored')] },
    { kind: 'subtitles', mode: 'hidden', language: 'en', cues: [cue(34, 39, 'A translation')] },
    { kind: 'captions', mode: 'showing', language: 'ru', cues: [
      cue(0, 30, 'before'), cue(28, 32, ' Начало   фразы '), cue(40, 45, 'Конец.\nВторая строка.'),
      cue(50, 60, 'after'), cue(29, null, 'invalid'),
    ] },
  ] };
  const document = { querySelectorAll: () => { throw new Error('opened a transcript despite caption cues'); } };
  assert.deepEqual(await readTranscript({ document, video, range, isCurrent: alwaysCurrent }), {
    status: 'ok', source: 'youtube_captions', language: 'ru', cues: [
      { startSeconds: 28, endSeconds: 32, text: ' Начало   фразы ' },
      { startSeconds: 40, endSeconds: 45, text: 'Конец.\nВторая строка.' },
    ],
  });
});

test('keeps a transcript panel the viewer already opened', async () => {
  const { document, actions } = transcriptPage({ open: true });
  assert.deepEqual(await readTranscript({ document, video: {}, range, isCurrent: alwaysCurrent }), {
    status: 'ok', source: 'youtube_transcript', cues: [{ startSeconds: 40, text: 'Вывод автора' }],
  });
  assert.deepEqual(actions(), { opened: 0, closed: 0 });
});

test('restores a transcript panel it opened for this video', async () => {
  const { document, actions } = transcriptPage();
  assert.equal((await readTranscript({ document, video: {}, range, isCurrent: alwaysCurrent })).status, 'ok');
  assert.deepEqual(actions(), { opened: 1, closed: 1 });
});

test('temporarily expands the collapsed watch description to reach the transcript button', async () => {
  const { document, actions, descriptionActions } = transcriptPage({ descriptionCollapsed: true });
  assert.deepEqual(await readTranscript({ document, video: {}, range, isCurrent: alwaysCurrent }), {
    status: 'ok', source: 'youtube_transcript', cues: [{ startSeconds: 40, text: 'Вывод автора' }],
  });
  assert.deepEqual(actions(), { opened: 1, closed: 1 });
  assert.deepEqual(descriptionActions, ['expand', 'collapse']);
});

test('reads plain cue text and numeric time from the modern combined panel without a target ID', async () => {
  const { document, actions, descriptionActions } = transcriptPage({
    descriptionCollapsed: true, modernPanel: true,
    entries: [modernRow('0:29', 'Не входит'), modernRow('0:34', '  Точный текст.\nВторая строка.  ')],
  });
  assert.deepEqual(await readTranscript({ document, video: {}, range, isCurrent: alwaysCurrent }), {
    status: 'ok', source: 'youtube_transcript', cues: [{ startSeconds: 34, text: '  Точный текст.\nВторая строка.  ' }],
  });
  assert.deepEqual(actions(), { opened: 1, closed: 1 });
  assert.deepEqual(descriptionActions, ['expand', 'collapse']);
});

test('preserves the description if the viewer interacts with it during the lookup', async () => {
  const { document, actions, descriptionActions } = transcriptPage({
    descriptionCollapsed: true, onOpen: ({ clickDescription }) => clickDescription(),
  });
  assert.equal((await readTranscript({ document, video: {}, range, isCurrent: alwaysCurrent })).status, 'ok');
  assert.deepEqual(actions(), { opened: 1, closed: 1 });
  assert.deepEqual(descriptionActions, ['expand']);
});

test('preserves the opened transcript panel after the viewer starts using it', async () => {
  const { document, actions } = transcriptPage({ onOpen: ({ clickPanel }) => clickPanel() });
  assert.equal((await readTranscript({ document, video: {}, range, isCurrent: alwaysCurrent })).status, 'ok');
  assert.deepEqual(actions(), { opened: 1, closed: 0 });
});

test('does not open a transcript or collapse a description after the target changes', async () => {
  let current = true;
  const { document, actions, descriptionActions } = transcriptPage({
    descriptionCollapsed: true, onExpand: () => { current = false; },
  });
  assert.deepEqual(await readTranscript({ document, video: {}, range, isCurrent: () => current }),
    { status: 'stale_target' });
  assert.deepEqual(actions(), { opened: 0, closed: 0 });
  assert.deepEqual(descriptionActions, ['expand']);
});

test('preserves an existing non-transcript panel if opening a transcript could displace it', async () => {
  const { document, actions } = transcriptPage({ anotherPanel: true });
  assert.deepEqual(await readTranscript({ document, video: {}, range, isCurrent: alwaysCurrent }),
    { status: 'transcript_unavailable' });
  assert.deepEqual(actions(), { opened: 0, closed: 0 });
});

test('drops transcript and avoids closing another target after navigation', async () => {
  let current = true;
  const { document, actions } = transcriptPage({ onOpen: () => { current = false; } });
  assert.deepEqual(await readTranscript({ document, video: {}, range, isCurrent: () => current }),
    { status: 'stale_target' });
  assert.deepEqual(actions(), { opened: 1, closed: 0 });
});

test('never substitutes an unrelated or malformed transcript line for the requested range', async () => {
  const { document, actions } = transcriptPage({
    open: true, entries: [row('0:27', 'Before'), row('0:50', 'After'), row('0:90', 'Invalid')],
  });
  assert.deepEqual(await readTranscript({ document, video: {}, range, isCurrent: alwaysCurrent }),
    { status: 'transcript_unavailable' });
  assert.deepEqual(actions(), { opened: 0, closed: 0 });
});
