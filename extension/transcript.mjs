const PANEL_SELECTOR = [
  'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-searchable-transcript"]',
  'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-transcript"]',
  'ytd-engagement-panel-section-list-renderer:has(transcript-segment-view-model)',
].join(', ');
const ROW_SELECTOR = 'ytd-transcript-segment-renderer, transcript-segment-view-model';
const TIMESTAMP_SELECTOR = '.segment-timestamp, .ytwTranscriptSegmentViewModelTimestamp';
const TEXT_SELECTOR = '.segment-text, span.ytAttributedStringHost[role="text"]';
const EXPANDED_PANEL_SELECTOR = 'ytd-engagement-panel-section-list-renderer[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"]';
const DESCRIPTION_SELECTOR = 'ytd-watch-metadata #description-inline-expander';
const OPEN_SELECTOR = 'ytd-watch-metadata ytd-video-description-transcript-section-renderer button';
const CLOSE_SELECTOR = 'ytd-engagement-panel-title-header-renderer #visibility-button button';
const PANEL_WAIT_MS = 1750;
const PANEL_POLL_MS = 50;

function hasText(text) {
  return typeof text === 'string' && text.trim().length > 0;
}

function captionCues(video, range) {
  const tracks = Array.from(video?.textTracks ?? []).filter((track) =>
    (track.kind === 'captions' || track.kind === 'subtitles') && track.mode !== 'disabled');
  tracks.sort((left, right) => Number(right.mode === 'showing') - Number(left.mode === 'showing'));

  for (const track of tracks) {
    const cues = [];
    for (const cue of Array.from(track.cues ?? [])) {
      const { startTime, endTime } = cue;
      if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || startTime < 0 ||
          endTime <= startTime || startTime >= range.endSeconds || endTime <= range.startSeconds) continue;

      const text = cue.getCueAsHTML?.().textContent ?? cue.text;
      if (hasText(text)) cues.push({ startSeconds: startTime, endSeconds: endTime, text });
    }
    if (cues.length) {
      const result = { status: 'ok', source: 'youtube_captions', cues };
      if (track.language) result.language = track.language;
      return result;
    }
  }
  return null;
}

function isVisible(element) {
  if (element.getAttribute?.('visibility') === 'ENGAGEMENT_PANEL_VISIBILITY_HIDDEN' ||
      element.closest?.('[hidden], [aria-hidden="true"]')) return false;
  return element.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) ?? true;
}

function playbackSeconds(label) {
  const match = /^(?:(\d+):)?(\d{1,2}):([0-5]\d)$/u.exec(label?.trim() ?? '');
  if (!match || Number(match[2]) > 59) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function panelCues(rows, range) {
  const cues = [];
  for (const row of rows) {
    const startSeconds = playbackSeconds(row.querySelector(TIMESTAMP_SELECTOR)?.textContent);
    if (!Number.isFinite(startSeconds) || startSeconds < range.startSeconds || startSeconds >= range.endSeconds) continue;

    // The panel gives cue start times. Without an end time, a preceding row may be unrelated.
    const text = row.querySelector(TEXT_SELECTOR)?.textContent;
    if (hasText(text)) cues.push({ startSeconds, text });
  }
  return cues.length
    ? { status: 'ok', source: 'youtube_transcript', cues }
    : { status: 'transcript_unavailable' };
}

function belongsToVideo(panel, videoId) {
  const watch = panel.closest?.('ytd-watch-flexy[video-id]');
  return !videoId || !watch || watch.getAttribute('video-id') === videoId;
}

function visibleElement(document, selector, videoId) {
  return Array.from(document.querySelectorAll(selector)).find((element) =>
    isVisible(element) && belongsToVideo(element, videoId));
}

async function waitFor(read, isCurrent, deadline) {
  while (isCurrent()) {
    const result = read();
    if (result || performance.now() >= deadline) return result;
    await new Promise((resolve) => setTimeout(resolve, PANEL_POLL_MS));
  }
  return undefined;
}

export async function readTranscript({ document, video, videoId, range, isCurrent }) {
  if (!isCurrent()) return { status: 'stale_target' };
  if (!Number.isFinite(range?.startSeconds) || !Number.isFinite(range?.endSeconds) ||
      range.startSeconds < 0 || range.endSeconds <= range.startSeconds) return { status: 'transcript_unavailable' };

  const captions = captionCues(video, range);
  if (captions) return isCurrent() ? captions : { status: 'stale_target' };

  const unavailable = () => ({ status: isCurrent() ? 'transcript_unavailable' : 'stale_target' });
  const currentElement = (selector) => visibleElement(document, selector, videoId);
  const existingPanel = currentElement(PANEL_SELECTOR);
  const deadline = performance.now() + PANEL_WAIT_MS;
  let openedDescription;
  let openedPanel;
  let viewerTouchedDescription = false;
  let viewerTouchedPanel = false;

  function recordViewerClick(event) {
    if (!event.isTrusted) return;
    const path = event.composedPath();
    if (openedDescription && path.includes(openedDescription)) viewerTouchedDescription = true;
    if (path.some((element) => element.matches?.(`${PANEL_SELECTOR}, ${OPEN_SELECTOR}`))) viewerTouchedPanel = true;
  }

  document.addEventListener('click', recordViewerClick, true);
  try {
    if (!existingPanel) {
      if (currentElement(EXPANDED_PANEL_SELECTOR)) return unavailable();
      let button = currentElement(OPEN_SELECTOR);
      if (!button) {
        const description = currentElement(DESCRIPTION_SELECTOR);
        const expand = description?.querySelector('#expand');
        if (!expand || !isVisible(expand)) return unavailable();

        openedDescription = description;
        expand.click();
        button = await waitFor(() => currentElement(OPEN_SELECTOR),
          () => isCurrent() && !viewerTouchedDescription && !viewerTouchedPanel, deadline);
      }
      if (!isCurrent() || !button || viewerTouchedDescription || viewerTouchedPanel ||
          currentElement(EXPANDED_PANEL_SELECTOR)) return unavailable();
      button.click();
    }

    const rows = await waitFor(() => {
      const panel = currentElement(PANEL_SELECTOR);
      if (!existingPanel) openedPanel ??= panel;
      if (panel && panel === (existingPanel ?? openedPanel)) {
        const rows = Array.from(panel.querySelectorAll(ROW_SELECTOR)).filter(isVisible);
        if (rows.length) return rows;
      }
      return undefined;
    }, isCurrent, deadline);
    return rows && isCurrent() ? panelCues(rows, range) : unavailable();
  } finally {
    document.removeEventListener('click', recordViewerClick, true);
    if (openedPanel && isCurrent() && !viewerTouchedPanel && currentElement(PANEL_SELECTOR) === openedPanel) {
      openedPanel.querySelector(CLOSE_SELECTOR)?.click();
    }
    if (openedDescription && isCurrent() && !viewerTouchedDescription &&
        currentElement(DESCRIPTION_SELECTOR) === openedDescription) {
      const collapse = openedDescription.querySelector('#collapse');
      if (collapse && isVisible(collapse)) collapse.click();
    }
  }
}
