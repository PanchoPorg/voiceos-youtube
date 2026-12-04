import { randomUUID } from 'node:crypto';
import { lstat, mkdir, unlink } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const NATIVE_HOST = 'com.voiceos.youtube_bridge';
export const BRIDGE_VERSION = 1;
export const MAX_FRAME_BYTES = 256 * 1024;
export const defaultSocketPath = () => join(process.platform === 'darwin' ? '/tmp' : tmpdir(), `voiceos-yt-${process.getuid()}`, 'bridge.sock');

export function encodeFrame(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  if (!body.length || body.length > MAX_FRAME_BYTES) throw new Error('Invalid frame size');
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([size, body]);
}

export async function* readFrames(input) {
  let pending = Buffer.alloc(0);
  for await (const chunk of input) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const size = pending.readUInt32LE();
      if (!size || size > MAX_FRAME_BYTES) throw new Error('Invalid frame size');
      if (pending.length < size + 4) break;
      const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(pending.subarray(4, size + 4)));
      if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('Invalid frame body');
      pending = pending.subarray(size + 4);
      yield body;
    }
  }
  if (pending.length) throw new Error('Truncated frame');
}

async function ensurePrivateDirectory(path) {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) {
    throw new Error('Bridge directory must be owned and accessible only by the current user');
  }
}

async function listen(server, path) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

async function removeStaleSocket(path) {
  const old = await lstat(path);
  if (!old.isSocket() || old.uid !== process.getuid()) throw new Error('Invalid bridge socket');
  const probe = createConnection(path);
  const state = await new Promise(resolve => {
    probe.setTimeout(500, () => { probe.destroy(); resolve('busy'); });
    probe.once('connect', () => { probe.destroy(); resolve('busy'); });
    probe.once('error', err => resolve(err.code));
  });
  if (state !== 'ECONNREFUSED') throw new Error('Bridge already in use');
  const current = await lstat(path);
  if (old.ino !== current.ino || !current.isSocket()) throw new Error('Bridge socket changed');
  await unlink(path);
}

export async function createBridge({ path = defaultSocketPath(), timeoutMs = 5000 } = {}) {
  await ensurePrivateDirectory(path);
  const connections = new Map();
  const peerWaiters = new Set();
  const sockets = new Set();
  const pending = new Map();
  const server = createServer(socket => {
    sockets.add(socket);
    const peer = randomUUID();
    const handshake = setTimeout(() => socket.destroy(), 1000);
    handshake.unref();
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      clearTimeout(handshake);
      sockets.delete(socket);
      connections.delete(peer);
      for (const [id, request] of pending) {
        if (request.peer === peer) complete(id, { status: request.acting ? 'uncertain' : 'bridge_disconnected' });
      }
    });
    void (async () => {
      try {
        for await (const message of readFrames(socket)) {
          if (message.version !== BRIDGE_VERSION) break;
          if (!connections.has(peer)) {
            if (message.type !== 'hello') break;
            clearTimeout(handshake);
            connections.set(peer, socket);
            for (const ready of peerWaiters) ready();
            continue;
          }
          if (pending.get(message.id)?.peer === peer && typeof message.result?.status === 'string') {
            complete(message.id, message.result);
          }
        }
      } catch {
        // A broken peer is isolated from other browser profiles.
      } finally {
        socket.destroy();
      }
    })();
  });

  function complete(id, result) {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    clearTimeout(request.timer);
    request.resolve(result);
  }

  await listen(server, path).catch(async error => {
    if (error.code !== 'EADDRINUSE') throw error;
    await removeStaleSocket(path);
    await listen(server, path);
  });

  return {
    peers: () => [...connections.keys()],
    waitForPeer() {
      if (connections.size) return Promise.resolve();
      return new Promise(resolve => {
        const ready = () => {
          clearTimeout(timer);
          peerWaiters.delete(ready);
          resolve();
        };
        const timer = setTimeout(ready, 2300);
        peerWaiters.add(ready);
      });
    },
    request(peer, op, payload) {
      const socket = connections.get(peer);
      if (!socket || socket.destroyed) return Promise.resolve({ status: 'bridge_disconnected' });
      const id = randomUUID();
      const frame = encodeFrame({ version: BRIDGE_VERSION, id, op, payload });
      const acting = op === 'playback' || op === 'settings';
      return new Promise(resolve => {
        const timer = setTimeout(() => complete(id, { status: acting ? 'uncertain' : 'timeout' }), timeoutMs);
        pending.set(id, { peer, acting, resolve, timer });
        socket.write(frame, error => {
          if (error) complete(id, { status: acting ? 'uncertain' : 'bridge_disconnected' });
        });
      });
    },
    async close() {
      for (const ready of peerWaiters) ready();
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
