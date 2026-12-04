import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createBridge } from './bridge.mjs';
import { createController } from './controller.mjs';
import { makeNotes } from './notes.mjs';
import { makeSponsorBlock } from './sponsorblock.mjs';
import { startFocusObserver } from './focus-observer.mjs';
import { createMcpServer } from './mcp-server.mjs';

const bridge = await createBridge({ path: process.env.VOICEOS_YOUTUBE_SOCKET || undefined });
const focus = startFocusObserver();
const controller = createController({
  bridge,
  isVoiceOSOverlay: focus.isVoiceOSOverlay,
  sponsor: makeSponsorBlock({ enabled: /^(true|1)$/i.test(process.env.YOUTUBE_SPONSORBLOCK ?? '') }),
  notes: makeNotes({ destination: {
    account: process.env.YOUTUBE_NOTES_ACCOUNT?.trim() || 'iCloud',
    folder: process.env.YOUTUBE_NOTES_FOLDER?.trim() || 'Notes',
    title: process.env.YOUTUBE_NOTES_TITLE?.trim() || 'YouTube',
  } }),
});
const server = createMcpServer(controller);
const transport = new StdioServerTransport();
let closing;
const close = () => {
  if (!closing) {
    focus.close();
    closing = bridge.close();
  }
  return closing;
};
transport.onclose = () => { void close(); };
process.stdin.once('end', () => { void server.close(); });
process.once('SIGINT', () => { void close().finally(() => process.exit()); });
process.once('SIGTERM', () => { void close().finally(() => process.exit()); });
await server.connect(transport);
