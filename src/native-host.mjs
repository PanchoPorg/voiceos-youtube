import { createConnection } from 'node:net';
import { BRIDGE_VERSION, defaultSocketPath, encodeFrame, readFrames } from './bridge.mjs';

const path = process.env.VOICEOS_YOUTUBE_SOCKET || defaultSocketPath();
let socket;
let connected = false;
let ready = false;
let stopping = false;
let retry;
let delay = 100;

function stop() {
  stopping = true;
  clearTimeout(retry);
  socket?.destroy();
  process.stdin.destroy();
}

function connect() {
  if (stopping || socket || !ready) return;
  const connection = createConnection(path);
  socket = connection;
  connection.on('error', () => connection.destroy());
  connection.once('connect', () => {
    delay = 100;
    connected = true;
    connection.write(encodeFrame({ version: BRIDGE_VERSION, type: 'hello' }));
  });
  connection.once('close', () => {
    socket = undefined;
    connected = false;
    if (!stopping) {
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 2000);
    }
  });
  void (async () => {
    try {
      for await (const request of readFrames(connection)) {
        if (request.version !== BRIDGE_VERSION || typeof request.id !== 'string') break;
        process.stdout.write(encodeFrame(request));
      }
    } catch {
      // The next connection has a fresh request scope.
    } finally {
      connection.destroy();
    }
  })();
}

process.stdout.on('error', stop);
try {
  for await (const message of readFrames(process.stdin)) {
    if (message.version !== BRIDGE_VERSION) break;
    if (!ready) {
      if (message.type !== 'hello') break;
      ready = true;
      connect();
      continue;
    }
    if (connected && typeof message.id === 'string') socket.write(encodeFrame(message));
  }
} catch {
  // Native Messaging owns stdout; malformed input closes the port.
} finally {
  stop();
}
