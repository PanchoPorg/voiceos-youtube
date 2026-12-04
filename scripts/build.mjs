import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { manifestFor } from '../src/tools.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const directories = ['dist/integration', 'dist/extension', 'dist/native'];
await Promise.all(directories.map(path => mkdir(path, { recursive: true })));

const [extension, publicKey] = await Promise.all([
  readFile('extension/manifest.json', 'utf8').then(JSON.parse),
  readFile('extension/public-key.txt', 'utf8'),
]);
const nodeOptions = {
  bundle: true, platform: 'node', target: 'node22', format: 'esm',
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
};
const compileSwift = (source, output) => promisify(execFile)('/usr/bin/swiftc', ['-O', source, '-o', output]);
await Promise.all([
  build({ ...nodeOptions, entryPoints: ['src/server.mjs'], outfile: 'dist/integration/server.mjs' }),
  build({ ...nodeOptions, entryPoints: ['src/native-host.mjs'], outfile: 'dist/native/native-host.mjs' }),
  build({ entryPoints: ['extension/background.mjs'], bundle: true, target: 'chrome120', format: 'esm', outfile: 'dist/extension/background.js' }),
  build({ entryPoints: ['extension/player.mjs'], bundle: true, target: 'chrome120', format: 'iife', outfile: 'dist/extension/player.js' }),
  copyFile('src/apple-notes.js', 'dist/integration/apple-notes.js'),
  writeFile('dist/extension/manifest.json', `${JSON.stringify({ ...extension, key: publicKey.trim() }, null, 2)}\n`),
  writeFile('dist/integration/voiceos.integration.json', `${JSON.stringify(manifestFor(process.execPath), null, 2)}\n`),
  process.platform === 'darwin' && compileSwift('src/focus-observer.swift', 'dist/integration/focus-observer'),
  process.platform === 'darwin' && compileSwift('src/voiceos-hands-free.swift', 'dist/native/voiceos-hands-free'),
]);
console.log('Built VoiceOS integration, Chrome extension, and native host.');
