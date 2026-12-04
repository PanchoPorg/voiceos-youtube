import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../src/controller.mjs';

const video = { videoId: 'aqz-KE-bpKQ', title: 'Video', currentTime: 30, duration: 120, ad: false };
const target = { tabId: 31, documentId: 'doc', videoId: video.videoId, generation: 'gen' };
const tab = (tabId, watch = true) => ({ tabId, watch, active: false, focused: false });

function fixture({ inventories = [[tab(31)]], expectOperation = () => {}, sponsor, notes } = {}) {
  const calls = [];
  const bridge = {
    peers: () => inventories.map((_, index) => String(index)),
    async request(peer, op, payload) {
      calls.push({ peer, op, payload });
      if (op === 'inventory') return { status: 'ok', tabs: inventories[Number(peer)] };
      if (op === 'snapshot') return { status: 'ok', target, video: { ...video } };
      return expectOperation(op, payload);
    },
  };
  return { calls, controller: createController({ bridge, sponsor, notes }) };
}

test('foreground video wins over other profiles and tabs', async () => {
  const { calls, controller } = fixture({ inventories: [[tab(11)], [{ ...tab(31), active: true, focused: true }]] });
  assert.equal((await controller.context()).video.videoId, video.videoId);
  assert.equal(calls.find(({ op }) => op === 'snapshot').peer, '1');
});

test('fallback requires exactly one YouTube tab even when the second tab is the homepage', async () => {
  const { calls, controller } = fixture({ inventories: [[tab(31), tab(32, false)]] });
  assert.equal((await controller.context()).status, 'ambiguous_target');
  assert.equal(calls.every(({ op }) => op === 'inventory'), true);
});

test('a sole background video receives commands bound to the selected document', async () => {
  const { controller } = fixture({ expectOperation(op, payload) {
    assert.equal(op, 'playback');
    assert.deepEqual(payload.target, target);
    assert.equal(payload.selection, 'background');
    assert.deepEqual(payload.command, { action: 'seekRelative', seconds: -10 });
    return { status: 'applied', beforeSeconds: 30 };
  } });
  assert.equal((await controller.playback({ action: 'rewind' })).status, 'applied');
});

test('undo uses the verified checkpoint and consumes it on success', async () => {
  const { calls, controller } = fixture({ expectOperation: () => ({ status: 'applied', beforeSeconds: 30 }) });
  await controller.playback({ action: 'forward', seconds: 20 });
  await controller.playback({ action: 'undo' });
  assert.deepEqual(calls.filter(({ op }) => op === 'playback')[1].payload.command, { action: 'seekAbsolute', seconds: 30 });
  assert.equal((await controller.playback({ action: 'undo' })).status, 'no_undo');
});

test('sponsor lookup sends the exact interval as a precondition for the seek', async () => {
  const sponsor = { async getSegments(id, category, duration) {
    assert.deepEqual([id, category, duration], [video.videoId, 'sponsor', 120]);
    return { status: 'ok', segments: [{ startSeconds: 20, endSeconds: 41 }] };
  } };
  const { controller } = fixture({ sponsor, expectOperation(op, { command }) {
    assert.equal(op, 'playback');
    assert.deepEqual(command, { action: 'seekAbsolute', seconds: 41, interval: [20, 41] });
    return { status: 'applied', beforeSeconds: 31 };
  } });
  assert.equal((await controller.playback({ action: 'skipSegment' })).status, 'applied');
});

test('missing transcript never produces a quote draft', async () => {
  const { controller } = fixture({ notes: { prepare: () => assert.fail('Unexpected write preparation') }, expectOperation: () => ({ status: 'transcript_unavailable' }) });
  assert.equal((await controller.prepareNote({ kind: 'quote' })).status, 'transcript_unavailable');
});

test('requested range anchors at initial playback snapshot even if text loads later', async () => {
  const cues = [{ startSeconds: 18, endSeconds: 22, text: 'exact' }];
  const { controller } = fixture({ notes: { prepare(data) {
    assert.deepEqual(data.range, { startSeconds: 15, endSeconds: 30 });
    assert.deepEqual(data.cues, cues);
    return { status: 'ok', draftId: 'draft' };
  } }, expectOperation(op, payload) {
    assert.equal(op, 'transcript');
    assert.deepEqual(payload.target, target);
    assert.deepEqual(payload.range, { startSeconds: 15, endSeconds: 30 });
    return { status: 'ok', cues };
  } });
  assert.equal((await controller.prepareNote({ kind: 'idea', seconds: 15 })).draftId, 'draft');
});

test('current transcript position uses actual cue ends and labels an incomplete timeline as preceding', async () => {
  const active = { startSeconds: 30, endSeconds: 32, text: 'Now' };
  const preceding = { startSeconds: 29, text: 'Earlier' };
  const { controller } = fixture({ expectOperation(op, { range }) {
    assert.equal(op, 'transcript');
    assert.ok(range.endSeconds > 30, 'A cue starting at the playhead is eligible');
    return { status: 'ok', cues: [preceding, active] };
  } });
  const current = await controller.context({ includeTranscript: true });
  assert.deepEqual(current.transcript.position, { kind: 'current', cue: active });
  const uncertain = fixture({ expectOperation: () => ({ status: 'ok', cues: [preceding] }) });
  assert.deepEqual((await uncertain.controller.context({ includeTranscript: true })).transcript.position, { kind: 'preceding', cue: preceding });
});

test('a cold MCP request waits for the Chrome host to handshake', async () => {
  let connected = false;
  const bridge = {
    peers: () => connected ? ['live'] : [],
    async waitForPeer() { connected = true; },
    async request(_, op) {
      return op === 'inventory' ? { status: 'ok', tabs: [tab(31)] } : { status: 'ok', target, video };
    },
  };
  assert.equal((await createController({ bridge }).context()).status, 'ok');
});

test('an ungranted profile does not block the confirmed foreground video in a granted profile', async () => {
  const bridge = {
    peers: () => ['other', 'front'],
    async request(peer, op) {
      if (peer === 'other') return { status: 'permission_required' };
      if (op === 'inventory') return { status: 'ok', tabs: [{ ...tab(31), active: true, focused: true }] };
      return { status: 'ok', target, video };
    },
  };
  assert.equal((await createController({ bridge }).context()).status, 'ok');
});
