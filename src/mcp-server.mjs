import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { callTool, tools } from './tools.mjs';

export function createMcpServer(controller) {
  const server = new Server({ name: 'YouTube Voice Control', version: '0.1.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: tools.map(({ confirmation, ...tool }) => tool) }));
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => callTool(controller, params.name, params.arguments));
  return server;
}
