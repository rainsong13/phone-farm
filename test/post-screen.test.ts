import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { OcrWord } from '../src/tiktok/ocr.js';
import { classifyPostScreen, PostScreenNavigator, postUploadError, postUploadInProgress } from '../src/tiktok/post-screen.js';
import { recognizeScreenWords } from '../src/tiktok/screen-ocr.js';
import { lastVideoTarget } from '../src/tiktok/video-picker.js';

const word = (text: string, x = 100, y = 100): OcrWord => ({ text, x, y, width: 60, height: 20, confidence: 100 });
const frames: Record<string, OcrWord[]> = {
    picker: [word('最近项目'), word('视频', 200), word('00:15', 670, 440), word('多选', 75, 1210)],
    editor: [word('添加音乐'), word('下一步', 500, 1250)],
    caption: [word('添加描述…', 35, 158), word('编辑封面'), word('草稿', 200, 1240), word('发布', 550, 1240)],
    keyboard: [word('编辑封面'), word('发布', 630, 70), word('space', 370, 1270)],
    home: [word('首页', 60, 1280), word('收件箱', 500, 1280), word('我', 680, 1280)],
};

test('recognizes picker, preview, publish form, keyboard mode, and the main screen', () => {
    for (const [frame, expected] of Object.entries({ picker: 'picker', editor: 'editor', caption: 'caption', keyboard: 'caption-keyboard', home: 'home' })) {
        assert.equal(classifyPostScreen(frames[frame], 1334), expected);
    }
    assert.equal(classifyPostScreen([word('00:15', 300, 10)], 1334), 'unknown');
});

test('recognizes English publish controls and does not mistake preview Next for Post', () => {
    assert.equal(classifyPostScreen([word('Drafts', 200, 1250), word('Post', 500, 1250)], 1334), 'caption');
    assert.equal(classifyPostScreen([word('Next', 500, 1250)], 1334), 'editor');
});

test('detects upload errors and progress while ignoring the battery percentage', () => {
    assert.ok(postUploadError([word('上传失败')]));
    assert.ok(postUploadError([word("Couldn't upload")]));
    assert.ok(postUploadError([word("Couldn't"), word('upload', 180)]));
    assert.equal(postUploadInProgress([word('100%', 650, 10)], 1334), false);
    assert.equal(postUploadInProgress([word('37%', 100, 300)], 1334), true);
});

async function harness(context: { after(fn: () => Promise<void>): void }, initial: string) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'post-screen-test-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const state = { frame: initial, taps: [] as string[] };
    const navigator = new PostScreenNavigator({
        screenshot: async () => Buffer.from(state.frame), pause: async () => {},
        tap: async (_x, _y, label) => {
            state.taps.push(label);
            if (label === 'dismiss caption keyboard') state.frame = 'caption';
        },
    }, { width: 375, height: 667, scale: 2 }, directory, async (image) => frames[image.toString()]);
    return { state, navigator };
}

test('does not continue or click Publish when it is still on the preview screen', async (context) => {
    const { state, navigator } = await harness(context, 'editor');
    await assert.rejects(navigator.waitFor('caption', 'before-submit', 0), /Expected caption/);
    await assert.rejects(navigator.tapText(/^(发布|post)$/, 'Post', true), /Cannot find Post/);
    assert.deepEqual(state.taps, []);
});

test('caption entry dismisses the keyboard through the background and verifies the post form', async (context) => {
    const { state, navigator } = await harness(context, 'caption');
    await navigator.fillCaption('example caption', async (caption) => {
        assert.equal(caption, 'example caption'); state.frame = 'keyboard';
    });
    assert.deepEqual(state.taps, ['caption field', 'dismiss caption keyboard']);
    assert.equal(state.frame, 'caption');
});

test('a tap that leaves the publish form open cannot be reported as a successful submission', async (context) => {
    const { navigator } = await harness(context, 'caption');
    await assert.rejects(navigator.waitForSubmission('submitted', 0), /upload is unconfirmed/);
});

test('two stable home screenshots confirm the post was submitted', async (context) => {
    const { navigator } = await harness(context, 'home');
    await navigator.waitForSubmission('submitted', 1000);
});

test('native screen OCR reads small durations in multiple grid columns', { skip: process.platform !== 'darwin', timeout: 70_000 }, async () => {
    // A checked-in PNG keeps the text pixels stable across libvips/font setups.
    const screenshot = await readFile(new URL('./fixtures/picker-duration.png', import.meta.url));
    const words = await recognizeScreenWords(screenshot);
    assert.ok(words.some((word) => word.text === '00:15'));
    assert.ok(words.some((word) => word.text === '00:28'));
    const point = lastVideoTarget(words, { width: 375, height: 667, scale: 2, bottom: 602 });
    assert.ok(point.x > 330 && point.y > 210 && point.y < 240);
});
