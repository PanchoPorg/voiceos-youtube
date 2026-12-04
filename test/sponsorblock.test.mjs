import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeSponsorBlock } from '../src/sponsorblock.mjs';

const videoId = 'PRU2ShMzQRg';

function segment(start, end, extra = {}) {
  return {
    segment: [start, end], category: 'sponsor', actionType: 'skip',
    videoDuration: 100, UUID: 'uuid', locked: 0, votes: 1, description: '', ...extra,
  };
}

test('only queries the hash prefix and merges overlapping segments for the exact video', async () => {
  const sponsor = makeSponsorBlock({ enabled: true, fetch: async (url, options) => {
    const request = new URL(url);
    assert.equal(request.origin, 'https://sponsor.ajay.app');
    assert.equal(request.pathname, '/api/skipSegments/a1df');
    assert.deepEqual(JSON.parse(request.searchParams.get('categories')), ['sponsor']);
    assert.equal(String(url).includes(videoId), false);
    assert.equal(options.credentials, 'omit');
    return Response.json([
      { videoID: 'unrelated00', segments: [segment(0, 100)] },
      { videoID: videoId, segments: [segment(16, 23), segment(8, 17), segment(40, 50)] },
    ]);
  } });
  assert.deepEqual(await sponsor.getSegments(videoId, 'sponsor', 100), {
    status: 'ok', segments: [{ startSeconds: 8, endSeconds: 23 }, { startSeconds: 40, endSeconds: 50 }],
  });
});

test('discards stale, malformed, out-of-bounds, other-category and non-skip segments', async () => {
  const sponsor = makeSponsorBlock({ enabled: true, fetch: async () => Response.json([{
    videoID: videoId,
    segments: [
      segment(1, 5, { videoDuration: 10 }), segment('10', 15), segment(-5, 6),
      segment(7, 7), segment(10, 200), segment(48, 62, { actionType: 'mute' }),
      segment(8, 20, { category: 'selfpromo' }), segment(90, 100.5),
    ],
  }]) });
  assert.deepEqual(await sponsor.getSegments(videoId, 'sponsor', 100), {
    status: 'ok', segments: [{ startSeconds: 90, endSeconds: 100 }],
  });
});

test('does not make a lookup without opt-in or with invalid inputs', async () => {
  const requests = [];
  const fetch = async (url) => { requests.push(url); return new Response(null, { status: 404 }); };
  assert.deepEqual(await makeSponsorBlock({ fetch }).getSegments(videoId, 'sponsor', 100),
    { status: 'sponsor_disabled' });
  const sponsor = makeSponsorBlock({ enabled: true, fetch });
  assert.deepEqual(await sponsor.getSegments('../invalid', 'sponsor', 100), { status: 'sponsor_unavailable' });
  assert.deepEqual(await sponsor.getSegments(videoId, 'unexpected', 100), { status: 'sponsor_unavailable' });
  assert.deepEqual(await sponsor.getSegments(videoId, 'sponsor', 0), { status: 'sponsor_unavailable' });
  assert.deepEqual(requests, []);
});

test('caches successful and empty results, expires them, and keeps categories distinct', async () => {
  let time = 0;
  const requests = [];
  const sponsor = makeSponsorBlock({ enabled: true, now: () => time, fetch: async (url) => {
    const [category] = JSON.parse(new URL(url).searchParams.get('categories'));
    requests.push(category);
    return category === 'sponsor'
      ? Response.json([{ videoID: videoId, segments: [segment(5, 10)] }])
      : new Response(null, { status: 404 });
  } });
  assert.deepEqual(await sponsor.getSegments(videoId, 'sponsor', 100), {
    status: 'ok', segments: [{ startSeconds: 5, endSeconds: 10 }],
  });
  assert.equal((await sponsor.getSegments(videoId, 'sponsor', 100)).status, 'ok');
  assert.equal((await sponsor.getSegments(videoId, 'intro', 100)).status, 'no_segment');
  assert.equal((await sponsor.getSegments(videoId, 'intro', 100)).status, 'no_segment');
  time += 86_400_000;
  assert.equal((await sponsor.getSegments(videoId, 'intro', 100)).status, 'no_segment');
  assert.equal((await sponsor.getSegments(videoId, 'sponsor', 100)).status, 'ok');
  assert.deepEqual(requests, ['sponsor', 'intro', 'intro', 'sponsor']);
});

test('aborts slow lookups and allows recovery on a later command', async () => {
  let attempt = 0;
  let signal;
  const sponsor = makeSponsorBlock({ enabled: true, timeoutMs: 20, fetch: async (_url, options) => {
    if (++attempt === 1) {
      signal = options.signal;
      return new Promise(() => {});
    }
    return new Response(null, { status: 404 });
  } });
  assert.deepEqual(await sponsor.getSegments(videoId, 'sponsor', 100), { status: 'sponsor_unavailable' });
  assert.equal(signal.aborted, true);
  assert.deepEqual(await sponsor.getSegments(videoId, 'sponsor', 100), { status: 'no_segment' });
});
