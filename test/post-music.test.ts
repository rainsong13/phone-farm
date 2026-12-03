import assert from 'node:assert/strict';
import test from 'node:test';

import { addRecommendedMusic } from '../src/tiktok/post-music.js';

test('opens Add music, waits for the first recommendation, and dismisses via the upper preview', async () => {
    let elapsed = 0;
    const taps: Array<{ x: number; y: number; at: number }> = [];
    await addRecommendedMusic({
        tap: async (x, y) => { taps.push({ x, y, at: elapsed }); },
        pause: async (milliseconds) => { elapsed += milliseconds; },
    }, { width: 375, height: 667 });
    assert.equal(taps.length, 2);
    assert.equal(taps[0].x, 188);
    assert.ok(taps[0].y < 60, 'open the music control at the top');
    assert.ok(taps[1].at >= 4000, 'let TikTok load and select the first track');
    assert.ok(taps[1].y > taps[0].y && taps[1].y < 667 / 2, 'dismiss in the upper preview');
    assert.ok(elapsed > taps[1].at, 'allow the panel to close before continuing');
});

test('waits for a slow recommendation list before closing the music panel', async () => {
    let elapsed = 0;
    const taps: number[] = [];
    await addRecommendedMusic({
        tap: async () => { taps.push(elapsed); },
        pause: async (milliseconds) => { elapsed += milliseconds; },
        recommendationReady: async () => elapsed >= 8000,
    }, { width: 375, height: 667 });
    assert.ok(taps[1] >= 9000);
});

test('does not continue when recommendations never load', async () => {
    let taps = 0;
    await assert.rejects(addRecommendedMusic({
        tap: async () => { taps += 1; },
        pause: async () => {},
        recommendationReady: async () => false,
    }, { width: 375, height: 667 }), /did not load within 20 seconds/);
    assert.equal(taps, 1);
});
