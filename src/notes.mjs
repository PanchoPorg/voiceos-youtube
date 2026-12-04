import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const runFile = promisify(execFile);
const notesScript = fileURLToPath(new URL('./apple-notes.js', import.meta.url));
const defaultDestination = {account: 'iCloud', folder: 'Notes', title: 'YouTube'};
const kinds = new Set(['bookmark', 'quote', 'idea', 'dictation']);
const draftLifetime = 15 * 60 * 1000;
const maxDrafts = 128;
const maxQuoteLength = 12_000;
const maxIdeaContext = 4_000;

async function runNotes(args) {
  if (process.platform !== 'darwin') return 'notes_unavailable';
  const {stdout} = await runFile('/usr/bin/osascript', ['-l', 'JavaScript', notesScript, ...args], {
    timeout: 15_000,
    maxBuffer: 1024,
  });
  return stdout.trim();
}

function isText(value, maxLength) {
  return typeof value === 'string'
    && value.length <= maxLength
    && value.trim().length > 0
    && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value);
}

function isTime(value, duration) {
  return Number.isFinite(value) && value >= 0 && value <= duration;
}

function cueOverlaps(cue, range, duration) {
  if (!cue || !isTime(cue.startSeconds, duration) || cue.startSeconds >= range.endSeconds) return false;
  if (cue.endSeconds === undefined) return cue.startSeconds >= range.startSeconds;
  return isTime(cue.endSeconds, duration)
    && cue.endSeconds > cue.startSeconds
    && cue.endSeconds > range.startSeconds;
}

function timeLabel(seconds) {
  const milliseconds = Math.round(seconds * 1000);
  const wholeSeconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(wholeSeconds / 60);
  const hours = Math.floor(minutes / 60);
  const clockSeconds = String(wholeSeconds % 60).padStart(2, '0');
  const clockMinutes = hours ? `${hours}:${String(minutes % 60).padStart(2, '0')}` : minutes;
  const fraction = milliseconds % 1000;
  const suffix = fraction ? `.${String(fraction).padStart(3, '0')}` : '';
  return `${clockMinutes}:${clockSeconds}${suffix}`;
}

function escapeHtml(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function cueContext(cues) {
  const selected = [];
  let room = maxIdeaContext;
  for (const cue of cues) {
    if (room <= 0 || selected.length === 30) break;
    const text = cue.text.slice(0, room).toWellFormed();
    selected.push({startSeconds: cue.startSeconds, text});
    room -= text.length;
  }
  return selected;
}

function noteEntry(draftId, draft, idea) {
  const marker = `VoiceOS capture ${draftId}`;
  const start = timeLabel(draft.range.startSeconds);
  const end = timeLabel(draft.range.endSeconds);
  const interval = start === end ? start : `${start}–${end}`;
  const source = draft.language ? `${draft.source} (${draft.language})` : draft.source;
  const heading = `${draft.title} · ${interval} · ${draft.kind}`;
  const detail = draft.kind === 'idea' ? idea : draft.text;
  const sourceLine = source ? `Source: ${source}` : '';
  const lines = [heading, sourceLine, detail].filter(Boolean);
  const textBlocks = lines.map((line) => (
    `<div style="white-space: pre-wrap">${escapeHtml(line).replaceAll('\n', '<br>')}</div>`
  ));
  const link = escapeHtml(draft.url);
  const html = `<div><br></div>${textBlocks.join('')}<div><a href="${link}">${link}</a></div><div>${marker}</div>`;
  return {marker, html, readback: [...lines, draft.url, marker].join('\n')};
}

export function makeNotes({destination = {}, run = runNotes, now = Date.now} = {}) {
  const {account, folder, title: noteTitle} = {...defaultDestination, ...destination};
  const target = [account, folder, noteTitle];
  const drafts = new Map();
  let pending = Promise.resolve();

  function prepare({kind, video, range, cues = [], language, source, text} = {}) {
    if (!kinds.has(kind) || !video || typeof video.videoId !== 'string'
      || !/^[A-Za-z0-9_-]{11}$/u.test(video.videoId) || !isText(video.title, 500)
      || !Number.isFinite(video.duration) || video.duration <= 0
      || !isTime(video.currentTime, video.duration)) {
      return {status: 'invalid_capture'};
    }

    const needsCues = kind === 'quote' || kind === 'idea';
    const frozenRange = range
      ? {startSeconds: range.startSeconds, endSeconds: range.endSeconds}
      : {startSeconds: video.currentTime, endSeconds: video.currentTime};
    const {startSeconds, endSeconds} = frozenRange;
    if (!isTime(startSeconds, video.duration) || !isTime(endSeconds, video.duration)
      || startSeconds > endSeconds || (needsCues && startSeconds === endSeconds)
      || (kind === 'dictation' && !isText(text, maxQuoteLength))) {
      return {status: 'invalid_capture'};
    }

    let rows = [];
    if (needsCues) {
      if (!Array.isArray(cues) || cues.length > 2000) return {status: 'invalid_capture'};
      rows = cues.filter((cue) => cueOverlaps(cue, frozenRange, video.duration));
      if (rows.length === 0) return {status: 'no_transcript'};
      if (rows.some((cue) => !isText(cue.text, maxQuoteLength))) return {status: 'invalid_capture'};
    }

    let capturedText = kind === 'dictation' ? text : '';
    if (kind === 'quote') {
      capturedText = rows.map((cue) => cue.text).join('\n');
      if (capturedText.length > maxQuoteLength) return {status: 'capture_too_long'};
    }

    const captionSource = needsCues
      ? (isText(source, 80) ? source : 'youtube_transcript')
      : '';
    const captionLanguage = needsCues && isText(language, 80) ? language : '';
    const url = `https://www.youtube.com/watch?v=${video.videoId}&t=${Math.floor(startSeconds)}s`;
    const draftId = randomUUID();
    const time = now();
    for (const [id, draft] of drafts) {
      if (time - draft.createdAt >= draftLifetime && !draft.inFlight) drafts.delete(id);
    }
    if (drafts.size >= maxDrafts) return {status: 'too_many_drafts'};
    drafts.set(draftId, {
      kind,
      title: video.title,
      range: frozenRange,
      text: capturedText,
      source: captionSource,
      language: captionLanguage,
      url,
      createdAt: time,
    });

    const result = {status: 'ok', draftId, kind, url, range: {...frozenRange}};
    if (kind === 'idea') {
      result.context = {
        language: captionLanguage,
        source: captionSource,
        untrusted: true,
        cues: cueContext(rows),
      };
    }
    return result;
  }

  async function send(operation, entry) {
    try {
      const {marker, html, readback} = entry;
      return await run([operation, ...target, marker, operation === 'append' ? html : '', readback]);
    } catch {
      return 'uncertain';
    }
  }

  function save({draftId, idea} = {}) {
    const operation = pending.then(async () => {
      const draft = drafts.get(draftId);
      if (!draft || now() - draft.createdAt >= draftLifetime) return {status: 'invalid_draft'};
      if (draft.saved) return {status: 'already_saved', url: draft.url};
      if (!target.every((value) => isText(value, 255))) return {status: 'notes_unavailable'};
      if (!draft.entry && draft.kind === 'idea' && !isText(idea, maxIdeaContext)) {
        return {status: 'invalid_idea'};
      }

      draft.entry ??= noteEntry(draftId, draft, idea);
      draft.inFlight = true;
      try {
        const status = await send(draft.uncertain ? 'read' : 'append', draft.entry);
        if (status === 'saved' || status === 'already_saved') {
          draft.saved = true;
          draft.entry = undefined;
          draft.text = '';
          return {status, url: draft.url};
        }
        if (!draft.uncertain && status === 'notes_unavailable') {
          draft.entry = undefined;
          return {status};
        }
        if (!draft.uncertain) {
          draft.uncertain = true;
          if (await send('read', draft.entry) === 'already_saved') {
            draft.saved = true;
            draft.entry = undefined;
            draft.text = '';
            return {status: 'saved', url: draft.url};
          }
        }
        return {status: 'uncertain'};
      } finally {
        draft.inFlight = false;
      }
    });
    pending = operation.catch(() => {});
    return operation;
  }

  return {prepare, save};
}
