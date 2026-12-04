import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import {makeNotes} from '../src/notes.mjs';

const video = {
  videoId: 'dQw4w9WgXcQ',
  title: 'Русский 🎬 <title>',
  currentTime: 83.539,
  duration: 200,
};

const quote = {
  kind: 'quote',
  video,
  range: {startSeconds: 65.125, endSeconds: 83.539},
  source: 'youtube_transcript',
  language: 'ru',
  cues: [
    {startSeconds: 64, text: 'outside previous row'},
    {startSeconds: 65.5, text: '«Музыка»  & <script>\nБуква ё 🎼'},
    {startSeconds: 83.539, text: 'exclusive end'},
  ],
};

test('a quote hides exact text in prepare and saves frozen, literal text to the configured Notes target', async () => {
  let write;
  const notes = makeNotes({
    destination: {account: 'On My Mac', folder: 'Clips', title: 'Цитаты'},
    run: async (args) => {
      write = args;
      return 'saved';
    },
  });
  const input = structuredClone(quote);
  const draft = notes.prepare(input);
  assert.equal(draft.status, 'ok');
  assert.equal(draft.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=65s');
  assert.deepEqual(draft.range, {startSeconds: 65.125, endSeconds: 83.539});
  assert.equal(JSON.stringify(draft).includes('Музыка'), false);
  input.cues[1].text = 'changed after capture';
  input.range.startSeconds = 1;
  const result = await notes.save({draftId: draft.draftId, idea: 'not the quote'});
  assert.deepEqual(result, {status: 'saved', url: draft.url});
  const [operation, account, folder, title, marker, html, readback] = write;
  assert.deepEqual([operation, account, folder, title], ['append', 'On My Mac', 'Clips', 'Цитаты']);
  assert.match(marker, /^VoiceOS capture [a-f0-9-]{36}$/u);
  assert.match(html, /Русский 🎬 &lt;title&gt;/u);
  assert.match(html, /«Музыка»  &amp; &lt;script&gt;/u);
  assert.match(html, /Буква ё 🎼/u);
  assert.match(html, /1:05\.125–1:23\.539/u);
  assert.match(html, /href="https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ&amp;t=65s"/u);
  assert.match(readback, /«Музыка»  & <script>\nБуква ё 🎼/u);
  assert.doesNotMatch(html, /changed after capture|outside previous row|exclusive end|not the quote|<script>/u);
});

test('an idea exposes bounded, labelled context and saves the supplied idea', async () => {
  let html;
  const notes = makeNotes({run: async (args) => {
    html = args[5];
    return 'saved';
  }});
  const draft = notes.prepare({
    ...quote,
    kind: 'idea',
    cues: [{startSeconds: 66, text: 'а'.repeat(8000)}],
  });
  assert.equal(draft.status, 'ok');
  assert.equal(draft.context.language, 'ru');
  assert.equal(draft.context.source, 'youtube_transcript');
  assert.equal(draft.context.untrusted, true);
  assert.ok(draft.context.cues[0].text.length > 0 && draft.context.cues[0].text.length <= 4000);
  assert.deepEqual(await notes.save({draftId: draft.draftId, idea: '  '}), {status: 'invalid_idea'});
  assert.equal(html, undefined);
  assert.equal((await notes.save({draftId: draft.draftId, idea: '<вывод> & детали'})).status, 'saved');
  assert.match(html, /&lt;вывод&gt; &amp; детали/u);
  assert.doesNotMatch(html, /а{10}/u);
});

test('a bookmark captures a point and a dictation preserves the supplied literal text', async () => {
  const writes = [];
  const notes = makeNotes({run: async (args) => {
    writes.push(args);
    return 'saved';
  }});
  const bookmark = notes.prepare({kind: 'bookmark', video});
  const dictation = notes.prepare({kind: 'dictation', video, text: '  слово\nс пробелами  '});
  for (const draft of [bookmark, dictation]) {
    assert.equal(draft.status, 'ok');
    assert.equal(draft.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=83s');
    assert.equal((await notes.save({draftId: draft.draftId})).status, 'saved');
  }
  assert.doesNotMatch(JSON.stringify(dictation), /слово/u);
  assert.match(writes[1][6], /  слово\nс пробелами  /u);
});

test('a caption with a confirmed end can overlap the range without changing the saved bounds', async () => {
  let write;
  const notes = makeNotes({run: async (args) => {
    write = args;
    return 'saved';
  }});
  const draft = notes.prepare({
    ...quote,
    source: 'youtube_captions',
    cues: [
      {startSeconds: 64, endSeconds: 65.125, text: 'Ends at the beginning'},
      {startSeconds: 65, endSeconds: 65.750, text: 'Still speaking'},
      {startSeconds: 83.539, endSeconds: 84, text: 'Starts at the end'},
    ],
  });
  assert.equal(draft.status, 'ok');
  assert.deepEqual(draft.range, quote.range);
  assert.equal((await notes.save({draftId: draft.draftId})).status, 'saved');
  assert.match(write[6], /Still speaking/u);
  assert.doesNotMatch(write[6], /Ends at the beginning|Starts at the end/u);
});

test('invalid input or no eligible captions never reaches Notes', async () => {
  const notes = makeNotes({run: async () => assert.fail('unexpected call to Notes')});
  assert.deepEqual(notes.prepare({...quote, video: {...video, videoId: 'https://evil.example'}}), {status: 'invalid_capture'});
  assert.deepEqual(notes.prepare({...quote, range: {startSeconds: 9, endSeconds: 8}}), {status: 'invalid_capture'});
  assert.deepEqual(notes.prepare({...quote, cues: [{startSeconds: 5, text: 'wrong range'}]}), {status: 'no_transcript'});
  assert.deepEqual(notes.prepare({kind: 'dictation', video, text: 'v\0alue'}), {status: 'invalid_capture'});
  assert.deepEqual(await notes.save({draftId: 'unknown'}), {status: 'invalid_draft'});
});

test('parallel drafts serialize appending and repeat saves do not append again', async () => {
  let writes = 0;
  let inFlight = 0;
  const notes = makeNotes({run: async () => {
    writes++;
    inFlight++;
    assert.equal(inFlight, 1);
    await new Promise((resolve) => setImmediate(resolve));
    inFlight--;
    return 'saved';
  }});
  const first = notes.prepare({kind: 'bookmark', video}).draftId;
  const second = notes.prepare({kind: 'bookmark', video}).draftId;
  const results = await Promise.all([notes.save({draftId: first}), notes.save({draftId: second}), notes.save({draftId: first})]);
  assert.deepEqual(results.map(({status}) => status), ['saved', 'saved', 'already_saved']);
  assert.equal(writes, 2);
});

test('a failed write is read back and an unverified write is never replayed', async () => {
  const operations = [];
  const notes = makeNotes({run: async (args) => {
    operations.push(args[0]);
    if (args[0] === 'append') throw new Error('timeout after sending the Apple event');
    return 'absent';
  }});
  const {draftId} = notes.prepare({kind: 'bookmark', video});
  assert.equal((await notes.save({draftId})).status, 'uncertain');
  assert.equal((await notes.save({draftId})).status, 'uncertain');
  assert.deepEqual(operations, ['append', 'read', 'read']);
});

test('a late successful write is recognized by readback without issuing a second write', async () => {
  const operations = [];
  const notes = makeNotes({run: async (args) => {
    operations.push(args[0]);
    if (args[0] === 'append') throw new Error('timeout after sending the Apple event');
    return 'already_saved';
  }});
  const {draftId} = notes.prepare({kind: 'bookmark', video});
  assert.equal((await notes.save({draftId})).status, 'saved');
  assert.equal((await notes.save({draftId})).status, 'already_saved');
  assert.deepEqual(operations, ['append', 'read']);
});

test('an absent or ambiguous destination does not cause a direct write elsewhere', async () => {
  const notes = makeNotes({run: async () => 'notes_unavailable'});
  const {draftId} = notes.prepare({kind: 'bookmark', video});
  assert.deepEqual(await notes.save({draftId}), {status: 'notes_unavailable'});
});

test('a confirmed no-write allows the idea to be revised before retrying', async () => {
  const entries = [];
  const notes = makeNotes({run: async (args) => {
    entries.push(args[6]);
    return entries.length === 1 ? 'notes_unavailable' : 'saved';
  }});
  const {draftId} = notes.prepare({...quote, kind: 'idea'});
  assert.equal((await notes.save({draftId, idea: 'First idea'})).status, 'notes_unavailable');
  assert.equal((await notes.save({draftId, idea: 'Revised idea'})).status, 'saved');
  assert.match(entries[1], /Revised idea/u);
  assert.doesNotMatch(entries[1], /First idea/u);
});

const jxaSource = readFileSync(new URL('../src/apple-notes.js', import.meta.url), 'utf8');

function notesFixture({duplicate = false, changeDuringRead = false, normalize = false} = {}) {
  const htmlBefore = '<html><body><div>Existing note</div></body></html>';
  const marker = 'VoiceOS capture 6510af9a-b5ea-4bc2-911a-49e1ca66a2bb';
  const literal = '«слово»  & детали';
  const expected = `${literal}\n${marker}`;
  const entryHtml = `<div>«слово»  &amp; детали</div><div>${marker}</div>`;
  let written = '';
  let revision = 0;
  const note = {
    name: () => 'YouTube',
    plaintext: () => {
      if (!written) return 'Existing note';
      return normalize ? `Existing note\n${expected.replace('  ', ' ')}` : `Existing note\n${expected}`;
    },
    passwordProtected: () => false,
    shared: () => false,
    attachments: () => [],
    modificationDate: () => new Date(revision),
  };
  Object.defineProperty(note, 'body', {
    get: () => () => {
      if (changeDuringRead) revision++;
      return written || htmlBefore;
    },
    set: (newBody) => {
      written = newBody;
      revision++;
    },
  });
  const folder = {name: () => 'Notes', notes: () => [note, duplicate ? note : {...note, name: () => 'youtube'}]};
  const account = {name: () => 'iCloud', folders: () => [folder]};
  const run = runInNewContext(`${jxaSource}\nrun;`, {
    Application: (id) => {
      assert.equal(id, 'com.apple.Notes');
      return {accounts: () => [account]};
    },
  });
  return {
    append: () => run(['append', 'iCloud', 'Notes', 'YouTube', marker, entryHtml, expected]),
    read: () => run(['read', 'iCloud', 'Notes', 'YouTube', marker, '', expected]),
    written: () => written,
    htmlBefore,
    entryHtml,
  };
}

test('the Notes script appends inside the note body and confirms repeats from literal readback', () => {
  const fixture = notesFixture();
  assert.equal(fixture.append(), 'saved');
  assert.equal(fixture.written(), fixture.htmlBefore.replace('</body>', `${fixture.entryHtml}</body>`));
  assert.equal(fixture.read(), 'already_saved');
  assert.equal(fixture.append(), 'already_saved');
});

test('the Notes script refuses duplicate titles before changing the note', () => {
  const fixture = notesFixture({duplicate: true});
  assert.equal(fixture.append(), 'notes_unavailable');
  assert.equal(fixture.written(), '');
});

test('the Notes script refuses to overwrite an edit observed while preparing an append', () => {
  const fixture = notesFixture({changeDuringRead: true});
  assert.equal(fixture.append(), 'notes_unavailable');
  assert.equal(fixture.written(), '');
});

test('the Notes script marks altered cue text as an uncertain append', () => {
  const fixture = notesFixture({normalize: true});
  assert.equal(fixture.append(), 'uncertain');
  assert.equal(fixture.read(), 'uncertain');
});

test('the Notes script loads and rejects an invalid command without opening Notes', {skip: process.platform !== 'darwin'}, () => {
  const script = fileURLToPath(new URL('../src/apple-notes.js', import.meta.url));
  assert.equal(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', script, 'invalid']).toString().trim(), 'notes_unavailable');
});
