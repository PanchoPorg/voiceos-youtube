import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { serveVoiceOSBootstrap } from '../scripts/bootstrap-voiceos.mjs';

test('temporary MCP registration discovers tools but cannot read or control the player', async (t) => {
  const endpoint = await serveVoiceOSBootstrap({ port: 0 });
  t.after(() => endpoint.close());
  const rpc = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params });
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  const denied = await fetch(endpoint.url, {
    method: 'POST', headers, body: JSON.stringify(rpc('tools/call', { name: 'youtube_context', arguments: {} })),
  });
  assert.equal(denied.status, 403);
  const crossOrigin = await fetch(endpoint.url, {
    method: 'POST', headers: { ...headers, Origin: 'https://other.example' }, body: JSON.stringify(rpc('tools/list', {})),
  });
  assert.equal(crossOrigin.status, 403);
  const client = new Client({ name: 'local-bootstrap-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint.url)));
  assert.ok((await client.listTools()).tools.some(tool => tool.name === 'youtube_playback'));
});
