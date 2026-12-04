import { test, expect, chromium } from '@playwright/test';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { registerNativeHost } from '../../scripts/setup.mjs';

const videoId = 'aqz-KE-bpKQ';
const origin = 'https://www.youtube.com';
const permission = `${origin}/*`;

function silentAudio() {
  const sampleRate = 8000;
  const size = sampleRate * 2 * 8;
  const file = Buffer.alloc(44 + size);
  file.write('RIFF', 0);
  file.writeUInt32LE(36 + size, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(sampleRate, 24);
  file.writeUInt32LE(sampleRate * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(size, 40);
  return file;
}

test('VoiceOS MCP runs through native messaging to a real Chrome player tab', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yt-browser-'));
  const socketPath = join(root, 'bridge.sock');
  const extensionDir = join(root, 'extension');
  const chromeDataDir = join(root, 'chrome');
  await cp('dist/extension', extensionDir, { recursive: true });
  const manifestPath = join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  // The shipped companion asks from its toolbar. The disposable fixture pre-grants that exact site.
  delete manifest.optional_host_permissions;
  await writeFile(manifestPath, JSON.stringify({ ...manifest, host_permissions: [permission] }));
  await mkdir(chromeDataDir, { recursive: true });
  const host = await registerNativeHost({ chromeDataDir, extensionDir, launchDir: join(root, 'host'), socketPath });
  const client = new Client({ name: 'voiceos-browser-smoke', version: '1.0.0' });
  let browser;
  async function call(name, args) {
    const result = await client.callTool({ name, arguments: args });
    return result.structuredContent;
  }
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [resolve('dist/integration/server.mjs')],
      env: { ...process.env, VOICEOS_YOUTUBE_SOCKET: socketPath },
      stderr: 'pipe',
    }));
    browser = await chromium.launchPersistentContext(chromeDataDir, {
      ...(process.env.YOUTUBE_TEST_CHROMIUM ? { executablePath: process.env.YOUTUBE_TEST_CHROMIUM } : { channel: 'chromium' }),
      headless: true,
      args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
    });
    let [serviceWorker] = browser.serviceWorkers();
    serviceWorker ??= await browser.waitForEvent('serviceworker', { timeout: 5000 });
    expect(serviceWorker.url()).toContain(`chrome-extension://${host.extensionId}/`);
    await browser.route(`${origin}/**`, async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/fixture.vtt') {
        return route.fulfill({ contentType: 'text/vtt', body: 'WEBVTT\n\n00:00:00.500 --> 00:00:02.500\nХорошая цитата & accurate text.\n' });
      }
      if (url.pathname === '/watch') return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en"><title>Fixture Video - YouTube</title><body>
          <ytd-watch-flexy video-id="${videoId}"><div id="title"><h1>Fixture Video</h1></div>
          <div id="movie_player"><video class="html5-main-video" preload="auto" src="data:audio/wav;base64,${silentAudio().toString('base64')}">
          <track kind="captions" src="/fixture.vtt" srclang="ru" label="Russian" default></video>
          <button class="ytp-subtitles-button" aria-pressed="false" onclick="this.setAttribute('aria-pressed', 'true')">Subtitles</button>
          </div></ytd-watch-flexy></body></html>`,
      });
      return route.fulfill({ status: 404 });
    });
    const page = await browser.newPage();
    await page.goto(`${origin}/watch?v=${videoId}`);
    await expect.poll(() => page.locator('video').evaluate(video => video.seekable.length ? video.seekable.end(0) : 0)).toBeGreaterThan(2.5);
    await expect.poll(() => call('youtube_context', {}).then(result => result.status), { timeout: 6000 }).toBe('ok');
    const context = await call('youtube_context', {});
    expect(context.video).toMatchObject({ title: 'Fixture Video', videoId, duration: 8, paused: true });

    const seek = await call('youtube_playback', { action: 'seek', seconds: 2 });
    expect(seek).toMatchObject({ status: 'applied', beforeSeconds: 0 });
    await expect.poll(() => page.locator('video').evaluate(video => video.currentTime)).toBeCloseTo(2, 1);
    expect(await call('youtube_settings', { setting: 'rate', value: 1.5 })).toMatchObject({ status: 'applied', video: { rate: 1.5 } });
    expect(await call('youtube_settings', { setting: 'captions', value: true })).toMatchObject({ status: 'applied', video: { captions: true } });
    const quote = await call('youtube_prepare_note', { kind: 'quote' });
    expect(quote).toMatchObject({ status: 'ok', kind: 'quote', range: { startSeconds: 0.5 }, url: `${origin}/watch?v=${videoId}&t=0s` });
    expect(quote).not.toHaveProperty('context');
    const idea = await call('youtube_prepare_note', { kind: 'idea' });
    expect(idea.context).toMatchObject({ untrusted: true, cues: [{ text: 'Хорошая цитата & accurate text.' }] });
    expect(await call('youtube_playback', { action: 'undo' })).toMatchObject({ status: 'applied', video: { currentTime: 0 } });
  } finally {
    await browser?.close();
    await client.close();
    await rm(root, { force: true, recursive: true });
  }
});
