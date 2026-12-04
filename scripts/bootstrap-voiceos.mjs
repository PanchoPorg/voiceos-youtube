import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpServer } from '../src/mcp-server.mjs';

const loopback = '127.0.0.1';
const discovery = new Set(['initialize', 'notifications/initialized', 'tools/list', 'ping']);
const maxBytes = 16 * 1024;

async function jsonBody(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) throw new RangeError('Request too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function serveVoiceOSBootstrap({ port = 49191 } = {}) {
  const listener = createServer({ requestTimeout: 5000 }, async (request, response) => {
    const host = `${loopback}:${listener.address().port}`;
    const origin = request.headers.origin;
    if (request.headers.host !== host || (origin && origin !== `http://${host}`)) {
      response.writeHead(403).end();
      return;
    }
    if (request.url !== '/mcp') {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    let body;
    try {
      body = await jsonBody(request);
    } catch (error) {
      response.writeHead(error instanceof RangeError ? 413 : 400).end();
      return;
    }
    const calls = Array.isArray(body) ? body : [body];
    if (!calls.length || calls.some(call => !discovery.has(call?.method))) {
      response.writeHead(403).end();
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = createMcpServer({});
    try {
      await server.connect(transport);
      await transport.handleRequest(request, response, body);
    } catch {
      if (!response.headersSent) response.writeHead(500).end();
      else response.end();
    } finally {
      await server.close();
    }
  });
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(port, loopback, () => { listener.off('error', reject); resolve(); });
  });
  return {
    url: `http://${loopback}:${listener.address().port}/mcp`,
    close: () => new Promise(resolve => listener.close(resolve)),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const endpoint = await serveVoiceOSBootstrap();
  const server = fileURLToPath(new URL('../dist/integration/server.mjs', import.meta.url));
  const launch = [process.execPath, server].map(value => `"${value.replaceAll('"', '\\"')}"`).join(' ');
  console.log(`Paste into VoiceOS Apps → Custom → Create: ${endpoint.url}`);
  console.log(`Edit the created app, switch to Command, then use: ${launch}`);
  console.log('After saving the Command, stop this registration server with Ctrl+C.');
}
