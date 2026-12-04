import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVICE_COORDINATES } from '../src/devices/coordinates.js';
import { PluginRegistry } from '../src/registry.js';
import type { JsonObject } from '../src/types.js';
import { createTikTokPlugin } from '../src/tiktok-plugin.js';
import {
    AUTOSCROLL_MAX_INTERVAL_MS,
    AUTOSCROLL_MIN_INTERVAL_MS,
    AUTOSCROLL_SWIPE_MAX_DURATION_MS,
    AUTOSCROLL_SWIPE_MIN_DURATION_MS,
    parseAutoscrollProgress,
    planSwipeWait,
    sampleSwipeIntervalMs,
    sampleSwipePath,
    validateDurationMinutes,
} from '../src/tiktok/autoscroll.js';

test('swipe intervals stay in 3–7s, step by 10ms, and average 5s', () => {
    const samples = Array.from({ length: 10_000 }, () => sampleSwipeIntervalMs());
    for (const interval of samples) {
        assert.ok(interval >= AUTOSCROLL_MIN_INTERVAL_MS, `interval ${interval} is below the floor`);
        assert.ok(interval <= AUTOSCROLL_MAX_INTERVAL_MS, `interval ${interval} is above the ceiling`);
        assert.equal(interval % 10, 0, `interval ${interval} should be rounded to 10ms`);
    }
    const mean = samples.reduce((total, interval) => total + interval, 0) / samples.length;
    assert.ok(Math.abs(mean - 5_000) < 100, `mean interval ${mean} should be close to 5000ms`);
});

test('interval sampling uses the injected random source', () => {
    assert.equal(sampleSwipeIntervalMs(() => 0), 3_000);
    assert.equal(sampleSwipeIntervalMs(() => 0.5), 5_000);
    assert.equal(sampleSwipeIntervalMs(() => 1), 7_000);

    let calls = 0;
    const values = [0, 0.5, 0.25, 0.75];
    const random = () => values[calls++ % values.length]!;
    assert.equal(sampleSwipeIntervalMs(random), 3_000);
    assert.equal(sampleSwipeIntervalMs(random), 5_000);
    assert.equal(calls, 2, 'each sample consumes exactly one random value');
});

for (const [profileName, profile] of Object.entries(DEVICE_COORDINATES)) {
    test(`swipe path keeps the calibrated Y and safe X/Y bands for ${profileName}`, () => {
        const { width, height } = profile.screenSize;
        const calibration = profile.tiktok.swipe;
        for (let index = 0; index < 2_000; index += 1) {
            const path = sampleSwipePath(calibration, profile.screenSize);
            assert.ok(path.startX >= 0.40 * width && path.startX <= 0.60 * width,
                `startX ${path.startX} outside 40–60% of ${width}`);
            assert.ok(path.endX >= 0.40 * width && path.endX <= 0.60 * width,
                `endX ${path.endX} outside 40–60% of ${width}`);
            assert.ok(Math.abs(path.endX - path.startX) <= 0.02 * width,
                `horizontal drift ${path.endX - path.startX} exceeds 2% of ${width}`);
            assert.ok(path.startY < 0.90 * height, `startY ${path.startY} reaches the Home Indicator band`);
            assert.ok(path.endY > 0.15 * height, `endY ${path.endY} reaches the status bar band`);
            assert.ok(path.startY > path.endY + 0.40 * height,
                `vertical distance ${path.startY - path.endY} is too short for ${height}`);
            assert.ok(path.startY > path.endY, 'the swipe must move upwards');
            assert.ok(Math.abs(path.startY - calibration.startY) <= 0.01 * height,
                `startY jitter ${path.startY - calibration.startY} exceeds 1% of ${height}`);
            assert.ok(Math.abs(path.endY - calibration.endY) <= 0.01 * height,
                `endY jitter ${path.endY - calibration.endY} exceeds 1% of ${height}`);
            assert.ok(path.durationMs >= AUTOSCROLL_SWIPE_MIN_DURATION_MS
                && path.durationMs <= AUTOSCROLL_SWIPE_MAX_DURATION_MS,
            `duration ${path.durationMs} outside 300–520ms`);
        }
    });
}

test('swipe sampling is deterministic for an injected random source', () => {
    const profile = DEVICE_COORDINATES.iphone15pro;
    const first = sampleSwipePath(profile.tiktok.swipe, profile.screenSize, () => 0.5);
    const second = sampleSwipePath(profile.tiktok.swipe, profile.screenSize, () => 0.5);
    assert.deepEqual(first, second);
    const low = sampleSwipePath(profile.tiktok.swipe, profile.screenSize, () => 0);
    const high = sampleSwipePath(profile.tiktok.swipe, profile.screenSize, () => 1);
    assert.ok(low.startX < high.startX, 'the random source should move the horizontal base');
});

test('duration validation accepts 1–180 integers only', () => {
    assert.equal(validateDurationMinutes(1), 1);
    assert.equal(validateDurationMinutes(30), 30);
    assert.equal(validateDurationMinutes(180), 180);
    for (const value of [0, -1, 181, 1.5, '30', null, undefined, Number.NaN]) {
        assert.throws(() => validateDurationMinutes(value), /durationMinutes must be an integer between 1 and 180/,
            `expected ${String(value)} to be rejected`);
    }
});

test('autoscroll task definition exposes the agreed metadata and strips unknown payload keys', () => {
    const plugin = createTikTokPlugin();
    const registry = new PluginRegistry([plugin]);
    const validated = registry.validate({
        deviceUdid: 'device-12345678',
        task: {
            pluginId: plugin.id, taskType: 'autoscroll', taskVersion: 1,
            payload: { durationMinutes: 30, ignored: 'value' },
        },
        timing: { kind: 'now' },
    });
    assert.deepEqual(validated.task.payload, { durationMinutes: 30 });
    const definition = registry.task(validated.task);
    assert.equal(definition.displayName, '自动刷视频');
    assert.equal(definition.summarize(validated.task.payload), '自动刷视频 · 30 分钟（3–7 秒/次）');
    assert.equal(definition.estimateDurationMs(validated.task.payload), 30 * 60_000 + 30_000);
    assert.deepEqual(definition.retryPolicy(validated.task.payload), {
        retryLimit: 0, retryDelaySeconds: 0, retryBackoff: false,
    });
    assert.equal(definition.supportsStop(validated.task.payload), true);
});

test('autoscroll v2 defaults to the current page and validates the TikTok launch option', () => {
    const plugin = createTikTokPlugin();
    const registry = new PluginRegistry([plugin]);
    const input = (payload: JsonObject) => registry.validate({
        deviceUdid: 'device-12345678',
        task: { pluginId: plugin.id, taskType: 'autoscroll', taskVersion: 2, payload },
        timing: { kind: 'now' },
    });
    const currentPage = input({ durationMinutes: 30 });
    assert.deepEqual(currentPage.task.payload, { durationMinutes: 30, openTikTok: false });
    assert.match(registry.task(currentPage.task).summarize(currentPage.task.payload), /当前页面/);
    const tiktok = input({ durationMinutes: 30, openTikTok: true, ignored: 'value' });
    assert.deepEqual(tiktok.task.payload, { durationMinutes: 30, openTikTok: true });
    assert.match(registry.task(tiktok.task).summarize(tiktok.task.payload), /自动打开 TikTok/);
    assert.throws(() => input({ durationMinutes: 30, openTikTok: 'true' }), /openTikTok must be a boolean/);
});

test('autoscroll task validation rejects out-of-range and non-integer durations', () => {
    const plugin = createTikTokPlugin();
    const registry = new PluginRegistry([plugin]);
    for (const durationMinutes of [0, 181, 1.5, '30']) {
        assert.throws(() => registry.validate({
            deviceUdid: 'device-12345678',
            task: {
                pluginId: plugin.id, taskType: 'autoscroll', taskVersion: 1,
                payload: { durationMinutes },
            },
            timing: { kind: 'now' },
        }), /durationMinutes must be an integer between 1 and 180/);
    }
});

test('the wait planner stops at the deadline and never bursts to catch up', () => {
    const normal = planSwipeWait(0, 5_000, 0, 60_000);
    assert.equal(normal.nextSwipeAt, 5_000);
    assert.equal(normal.waitMs, 5_000);
    assert.equal(normal.deadlineReached, false);

    // The next start would land after the deadline: wait out the remaining
    // session, then stop without a swipe.
    const finishesDuringWait = planSwipeWait(0, 5_000, 0, 4_000);
    assert.equal(finishesDuringWait.deadlineReached, true);
    assert.equal(finishesDuringWait.waitMs, 4_000);

    // A swipe starting exactly at the deadline is not allowed either.
    const exactlyAtDeadline = planSwipeWait(0, 3_000, 2_999, 3_000);
    assert.equal(exactlyAtDeadline.deadlineReached, true);
    assert.equal(exactlyAtDeadline.waitMs, 1);

    // Already late: wait 0 for at most one swipe; the next plan is recomputed
    // from that swipe's start instead of replaying missed intervals.
    const late = planSwipeWait(0, 5_000, 12_000, 60_000);
    assert.equal(late.deadlineReached, false);
    assert.equal(late.waitMs, 0);
});

test('progress parsing extracts swipe count and next swipe time without throwing on noise', () => {
    const logs = [
        'AUTOSCROLL start duration=30m base=5000 jitter=2000',
        'AUTOSCROLL wait interval=5231 nextSwipeAt=2026-12-03T07:22:10.000Z',
        'AUTOSCROLL swipe #1 start=(211,690) end=(207,210) duration=412ms',
        'AUTOSCROLL swipe #24 start=(211,690) end=(207,210) duration=412ms',
        'AUTOSCROLL wait interval=7 nextSwipeAt=not-a-timestamp',
        'AUTOSCROLL stop reason=deadline elapsed=1800s swipes=24',
    ];
    assert.deepEqual(parseAutoscrollProgress(logs), {
        swipeCount: 24,
        nextSwipeAt: '2026-12-03T07:22:10.000Z',
    });
    assert.deepEqual(parseAutoscrollProgress(['offline', 'AUTOSCROLL wait interval=x']), { swipeCount: 0 });
    assert.deepEqual(parseAutoscrollProgress([]), { swipeCount: 0 });
});
