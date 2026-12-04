import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { manifestFor } from '../src/tools.mjs';

test('VoiceOS manifest matches a real MCP stdio server and malformed calls are side-effect free', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'yt-mcp-'));
  const client = new Client({ name: 'voiceos-smoke', version: '1.0.0' });
  t.after(async () => { await client.close(); await rm(directory, { force: true, recursive: true }); });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['src/server.mjs'],
    env: { ...process.env, VOICEOS_YOUTUBE_SOCKET: join(directory, 'mcp.sock') },
    stderr: 'pipe',
  }));
  const { tools } = await client.listTools();
  const manifest = manifestFor(process.execPath);
  assert.deepEqual(tools.map(({ name, inputSchema }) => ({ name, inputSchema })), manifest.tools.map(({ name, inputSchema }) => ({ name, inputSchema })));
  assert.equal((await client.callTool({ name: 'youtube_playback', arguments: { action: 'seek', seconds: -10 } })).isError, true);
  assert.equal((await client.callTool({ name: 'youtube_settings', arguments: { setting: 'volume', value: 'loud' } })).isError, true);
  assert.equal((await client.callTool({ name: 'youtube_playback', arguments: { action: 'pause' } })).structuredContent.status, 'bridge_disconnected');
  assert.equal((await client.callTool({ name: 'youtube_save_note', arguments: { draftId: '44f19f14-9a9f-45bf-bc55-812d4bdf7bc5' } })).structuredContent.status, 'invalid_draft');
});

test('ending the MCP stdin releases the local bridge without sending a termination signal', async (t) => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const directory = await mkdtemp(join(tmpdir(), 'yt-mcp-'));
  const processUnderTest = spawn(process.execPath, ['src/server.mjs'], {
    env: { ...process.env, VOICEOS_YOUTUBE_SOCKET: join(directory, 'mcp.sock') },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const exited = once(processUnderTest, 'exit');
  t.after(async () => { processUnderTest.kill(); await exited; await rm(directory, { force: true, recursive: true }); });
  processUnderTest.stdin.end();
  const result = await Promise.race([exited, new Promise(resolve => {
    setTimeout(() => resolve('server was still running'), 1000).unref();
  })]);
  assert.deepEqual(result, [0, null]);
});
