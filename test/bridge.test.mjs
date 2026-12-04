import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { createBridge, encodeFrame, readFrames } from '../src/bridge.mjs';

test('framing handles coalesced and split UTF-8 frames with explicit byte lengths', async () => {
  const frame = Buffer.concat([encodeFrame({ x: 'Привет' }), encodeFrame({ x: '2' })]);
  const input = [frame.subarray(0, 3), frame.subarray(3, 11), frame.subarray(11)];
  const received = [];
  for await (const body of readFrames(input)) received.push(body);
  assert.deepEqual(received, [{ x: 'Привет' }, { x: '2' }]);
});

test('rejects hostile frame size before attempting to decode a body', async () => {
  const input = Buffer.alloc(4);
  input.writeUInt32LE(10_000_000);
  await assert.rejects(async () => { for await (const _ of readFrames([input])) { } }, /frame/i);
});

test('local bridge correlates requests and treats an interrupted action as unconfirmed', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'yt-bridge-'));
  const path = join(dir, 'bridge.sock');
  const bridge = await createBridge({ path, timeoutMs: 200 });
  t.after(async () => { await bridge.close(); await rm(dir, { recursive: true, force: true }); });
  const peer = createConnection(path);
  await once(peer, 'connect');
  peer.write(encodeFrame({ version: 1, type: 'hello' }));
  let received;
  const loop = (async () => {
    for await (const request of readFrames(peer)) {
      received = request;
      if (request.op === 'playback') { peer.end(); return; }
      peer.write(encodeFrame({ version: 1, id: request.id, result: { status: 'ok', tabs: [] } }));
    }
  })();
  for (let i = 0; i < 10 && !bridge.peers().length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  const [id] = bridge.peers();
  assert.ok(id);
  assert.deepEqual(await bridge.request(id, 'inventory', {}), { status: 'ok', tabs: [] });
  assert.deepEqual(received.payload, {});
  assert.equal((await bridge.request(id, 'playback', { tabId: 1 })).status, 'uncertain');
  await loop;
});

test('Chrome-launched host connects before MCP and reconnects after MCP restarts', { timeout: 5000 }, async (t) => {
  const { spawn } = await import('node:child_process');
  const directory = await mkdtemp(join(tmpdir(), 'yt-host-'));
  const path = join(directory, 'bridge.sock');
  const host = spawn(process.execPath, ['src/native-host.mjs'], {
    env: { ...process.env, VOICEOS_YOUTUBE_SOCKET: path },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  host.stdin.on('error', () => {});
  const exited = once(host, 'exit');
  t.after(async () => { host.kill(); await exited; await rm(directory, { recursive: true, force: true }); });
  host.stdin.write(encodeFrame({ version: 1, type: 'hello' }));
  const commands = (async () => {
    for await (const command of readFrames(host.stdout)) {
      host.stdin.write(encodeFrame({ version: 1, id: command.id, result: { status: 'ok', tabs: [] } }));
    }
  })();
  const before = await createBridge({ path });
  try {
    const peer = await waitForPeer(before);
    assert.deepEqual(await before.request(peer, 'inventory', {}), { status: 'ok', tabs: [] });
  } finally { await before.close(); }
  const after = await createBridge({ path });
  try {
    const peer = await waitForPeer(after);
    assert.deepEqual(await after.request(peer, 'inventory', {}), { status: 'ok', tabs: [] });
  } finally { await after.close(); }
  host.stdin.end();
  await commands;
  assert.equal((await exited)[0], 0);
});

async function waitForPeer(bridge) {
  for (let i = 0; i < 80; i++) {
    const [peer] = bridge.peers();
    if (peer) return peer;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail('Browser host never connected');
}
