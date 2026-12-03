import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';

import type { OcrWord } from '../src/tiktok/ocr.js';
import { lastVideoTarget, scrollToPickerBottom } from '../src/tiktok/video-picker.js';

const viewport = { width: 375, height: 667, scale: 2, bottom: 577 };
const duration = (text: string, x: number, y: number): OcrWord => ({ text, x, y, width: 60, height: 20, confidence: 90 });

test('selects the last video in a partial bottom row, ignoring the status clock and footer', () => {
    const words = [
        duration('02:21', 300, 10),
        duration('00:15', 170, 440), duration('00:25', 420, 440), duration('00:35', 670, 440),
        duration('00:45', 170, 690), duration('00:55', 420, 692),
        duration('01:00', 670, 1200),
    ];
    assert.deepEqual(lastVideoTarget(words, viewport), { x: 225, y: 351 });
});

test('selects the rightmost video when the bottom row is full', () => {
    assert.deepEqual(lastVideoTarget([
        duration('00:15', 170, 440), duration('00:25', 420, 442), duration('00:35', 670, 440),
    ], viewport), { x: 350, y: 225 });
});

test('short albums use the visible video position instead of a fixed bottom coordinate', () => {
    assert.deepEqual(lastVideoTarget([duration('00:15', 173, 443)], viewport), { x: 102, y: 227 });
    assert.throws(() => lastVideoTarget([duration('02:21', 300, 10)], viewport), /No video duration/);
});

async function frame(brightness: number): Promise<Buffer> {
    return sharp({ create: { width: 750, height: 1334, channels: 3, background: {
        r: brightness, g: brightness, b: brightness,
    } } }).png().toBuffer();
}

test('continues through moving pages and requires two stationary swipes at the bottom', async () => {
    const frames = await Promise.all([10, 40, 80, 120, 120, 120].map(frame));
    let swipes = 0;
    const result = await scrollToPickerBottom({
        screenshot: async () => frames[swipes],
        swipe: async (start, end) => { assert.ok(start.y > end.y); swipes += 1; },
        pause: async () => {},
        tap: async () => { assert.fail('Scrolling must not select a video'); },
    }, viewport);
    assert.equal(swipes, 5);
    assert.equal(result, frames[5]);
});

test('fails instead of selecting from a list that never reaches its bottom', async () => {
    const frames = await Promise.all([10, 80].map(frame));
    let swipes = 0;
    await assert.rejects(scrollToPickerBottom({
        screenshot: async () => frames[swipes % 2],
        swipe: async () => { swipes += 1; },
        pause: async () => {},
        tap: async () => { assert.fail('Do not select an unconfirmed video'); },
    }, viewport), /Could not reach/);
    assert.equal(swipes, 60);
});
