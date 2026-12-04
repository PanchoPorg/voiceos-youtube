import { createHash } from 'node:crypto';

const CATEGORIES = new Set(['sponsor', 'intro', 'outro', 'selfpromo']);
const DURATION_TOLERANCE_SECONDS = 1;
const FOUND_TTL_MS = 60 * 60 * 1000;
const EMPTY_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_SIZE = 128;

function normalizedSegments(segments, category, duration) {
  const ranges = [];
  for (const segment of segments) {
    if (segment?.category !== category || segment.actionType !== 'skip') continue;
    if (!Number.isFinite(segment.videoDuration) || segment.videoDuration <= 0 ||
        Math.abs(segment.videoDuration - duration) > DURATION_TOLERANCE_SECONDS) continue;
    if (!Array.isArray(segment.segment) || segment.segment.length !== 2) continue;
    const [startSeconds, endSeconds] = segment.segment;
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) ||
        startSeconds < 0 || startSeconds >= duration || endSeconds <= startSeconds ||
        endSeconds > duration + DURATION_TOLERANCE_SECONDS) continue;
    ranges.push({ startSeconds, endSeconds: Math.min(endSeconds, duration) });
  }
  ranges.sort((left, right) => left.startSeconds - right.startSeconds);

  const merged = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range.startSeconds <= previous.endSeconds) {
      previous.endSeconds = Math.max(previous.endSeconds, range.endSeconds);
    } else {
      merged.push(range);
    }
  }
  return merged;
}

async function lookup(fetch, videoId, category, duration, signal) {
  const hashPrefix = createHash('sha256').update(videoId).digest('hex').slice(0, 4);
  const url = new URL(`https://sponsor.ajay.app/api/skipSegments/${hashPrefix}`);
  url.searchParams.set('categories', JSON.stringify([category]));
  url.searchParams.set('actionType', 'skip');

  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' });
  if (response.status === 404) return { status: 'no_segment' };
  if (!response.ok) return { status: 'sponsor_unavailable' };

  const payload = await response.json();
  if (!Array.isArray(payload)) return { status: 'sponsor_unavailable' };
  const match = payload.find((entry) => entry?.videoID === videoId);
  if (!match) return { status: 'no_segment' };
  if (!Array.isArray(match.segments)) return { status: 'sponsor_unavailable' };

  const segments = normalizedSegments(match.segments, category, duration);
  return segments.length ? { status: 'ok', segments } : { status: 'no_segment' };
}

export function makeSponsorBlock({ fetch = globalThis.fetch, now = Date.now, enabled = false, timeoutMs = 2500 } = {}) {
  const cache = new Map();

  async function getSegments(videoId, category, duration) {
    if (enabled !== true) return { status: 'sponsor_disabled' };
    if (typeof videoId !== 'string' || !/^[\w-]{11}$/u.test(videoId) || !CATEGORIES.has(category) ||
        !Number.isFinite(duration) || duration <= 0) return { status: 'sponsor_unavailable' };

    const key = `${videoId}:${category}:${duration}`;
    const existing = cache.get(key);
    if (existing?.expiresAt > now()) return structuredClone(existing.result);
    cache.delete(key);

    const controller = new AbortController();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ status: 'sponsor_unavailable' });
      }, timeoutMs);
    });

    try {
      const result = await Promise.race([lookup(fetch, videoId, category, duration, controller.signal), timeout]);
      if (result.status !== 'sponsor_unavailable') {
        const ttl = result.status === 'ok' ? FOUND_TTL_MS : EMPTY_TTL_MS;
        cache.set(key, { result: structuredClone(result), expiresAt: now() + ttl });
        if (cache.size > MAX_CACHE_SIZE) cache.delete(cache.keys().next().value);
      }
      return result;
    } catch {
      return { status: 'sponsor_unavailable' };
    } finally {
      clearTimeout(timer);
    }
  }

  return { getSegments };
}
