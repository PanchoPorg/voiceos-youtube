function uniqueNamed(items, exactName) {
  let match;
  for (const item of items) {
    if (item.name() !== exactName) continue;
    if (match) return null;
    match = item;
  }
  return match;
}

function readbackMatches(note, marker, expected) {
  const text = note.plaintext().replace(/\r\n?/g, '\n');
  const markerIndex = text.indexOf(marker);
  if (markerIndex < 0) return 'absent';
  const end = markerIndex + marker.length;
  return text.slice(0, end).endsWith(expected) ? 'already_saved' : 'uncertain';
}

function run(argv) {
  const [operation, accountName, folderName, noteTitle, marker, html, expected] = argv;
  if (argv.length !== 7 || !['read', 'append'].includes(operation)
    || !/^VoiceOS capture [a-f0-9-]{36}$/.test(marker)
    || !expected.endsWith(marker) || (operation === 'append' && !html.includes(marker))) {
    return 'notes_unavailable';
  }

  let writeAttempted = false;
  try {
    const notes = Application('com.apple.Notes');
    const account = uniqueNamed(notes.accounts(), accountName);
    if (!account) return 'notes_unavailable';
    const folder = uniqueNamed(account.folders(), folderName);
    if (!folder) return 'notes_unavailable';
    const note = uniqueNamed(folder.notes(), noteTitle);
    if (!note || note.passwordProtected()) return 'notes_unavailable';

    const existing = readbackMatches(note, marker, expected);
    if (operation === 'read' || existing !== 'absent') return existing;

    // Notes exposes body assignment, so only append to a dedicated note without attachments.
    if (note.shared() || note.attachments().length !== 0) return 'notes_unavailable';
    const revision = note.modificationDate().getTime();
    const body = note.body();
    if (body.includes(marker)) return 'uncertain';
    const closingBody = /<\/body\s*>/i.exec(body);
    const appendAt = closingBody ? closingBody.index : body.length;
    if (note.modificationDate().getTime() !== revision) return 'notes_unavailable';
    writeAttempted = true;
    note.body = body.slice(0, appendAt) + html + body.slice(appendAt);
    return readbackMatches(note, marker, expected) === 'already_saved' ? 'saved' : 'uncertain';
  } catch {
    return writeAttempted ? 'uncertain' : 'notes_unavailable';
  }
}
