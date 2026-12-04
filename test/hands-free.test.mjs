import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);

test('the macOS hands-free helper rejects ambiguous invocations before posting keys', {
  skip: process.platform !== 'darwin',
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'voiceos-hands-free-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const helper = join(directory, 'voiceos-hands-free');
  const source = fileURLToPath(new URL('../src/voiceos-hands-free.swift', import.meta.url));
  await exec('/usr/bin/swiftc', [source, '-o', helper]);

  const { stdout } = await exec(helper, ['--help']);
  assert.match(stdout, /start|send|--check/);

  for (const args of [[], ['pause'], ['start', 'send'], ['send', '--check']]) {
    await assert.rejects(exec(helper, args), { code: 2, stderr: /^Usage:/ });
  }
});
