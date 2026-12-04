import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NATIVE_HOST } from '../src/bridge.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;

export function extensionId(key) {
  const alphabet = 'abcdefghijklmnop';
  return createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)
    .replace(/[0-9a-f]/g, digit => alphabet[Number.parseInt(digit, 16)]);
}

export async function registerNativeHost({
  chromeDataDir = join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome'),
  extensionDir = join(project, 'dist', 'extension'),
  launchDir = join(project, 'dist', 'native'),
  hostScript = join(project, 'dist', 'native', 'native-host.mjs'),
  socketPath,
} = {}) {
  const { key } = JSON.parse(await readFile(join(extensionDir, 'manifest.json'), 'utf8'));
  if (typeof key !== 'string' || Buffer.from(key, 'base64').length < 100) throw new Error('The Chrome extension has no build key');
  const id = extensionId(key);
  const directory = join(chromeDataDir, 'NativeMessagingHosts');
  const manifestPath = join(directory, `${NATIVE_HOST}.json`);
  const launcher = resolve(launchDir, 'launch.sh');
  const origin = `chrome-extension://${id}/`;
  await mkdir(directory, { recursive: true });
  await mkdir(launchDir, { recursive: true });
  const existing = await readFile(manifestPath, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing && (existing.path !== launcher || existing.allowed_origins?.[0] !== origin)) {
    throw new Error(`An unrelated native host is already registered at ${manifestPath}`);
  }
  await atomicWrite(launcher, `#!/bin/sh\n${socketPath ? `export VOICEOS_YOUTUBE_SOCKET=${quote(socketPath)}\n` : ''}exec ${quote(process.execPath)} ${quote(resolve(hostScript))}\n`, 0o700);
  await atomicWrite(manifestPath, `${JSON.stringify({
    name: NATIVE_HOST,
    description: 'Local bridge between VoiceOS and the YouTube extension',
    path: launcher,
    type: 'stdio',
    allowed_origins: [origin],
  }, null, 2)}\n`, 0o600);
  return { manifestPath, extensionId: id };
}

async function atomicWrite(path, body, mode) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, body, { mode, flag: 'wx' });
  await chmod(temporary, mode);
  await rename(temporary, path);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'darwin') throw new Error('The local setup targets Chrome on macOS');
  const registration = await registerNativeHost();
  console.log(`Registered native messaging host: ${registration.manifestPath}`);
  console.log(`Chrome → Load unpacked: ${join(project, 'dist', 'extension')} (${registration.extensionId})`);
  console.log(`VoiceOS → Install from folder: ${join(project, 'dist', 'integration')}`);
}
