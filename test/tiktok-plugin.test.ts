import assert from 'node:assert/strict';
import test from 'node:test';

import { PluginRegistry } from '../src/registry.js';
import { createTikTokPlugin } from '../src/tiktok-plugin.js';

const plugin = createTikTokPlugin({ doomscrollEntrypoint: '/example/doomscroll.js', postEntrypoint: '/example/post.js' });

function validatePostMusic(options: Record<string, string> = {}) {
    return new PluginRegistry([plugin]).validate({
        deviceUdid: 'device-12345678',
        task: {
            pluginId: plugin.id, taskType: 'post', taskVersion: 1,
            payload: {
                media: [{ assetId: 'asset-1', name: 'video.mp4', mimeType: 'video/mp4' }],
                destination: 'draft', account: '@internal', ...options,
            },
        },
        timing: { kind: 'now' },
    }).task.payload;
}

test('new posts default to the first recommended track while existing URL inputs retain URL mode', () => {
    assert.equal(validatePostMusic().musicMode, 'recommended');
    assert.equal(validatePostMusic({ musicUrl: 'https://www.tiktok.com/music/example-123' }).musicMode, 'url');
});

test('posts without an account use the device current TikTok login', () => {
    const registry = new PluginRegistry([plugin]);
    const result = registry.validate({
        deviceUdid: 'device-12345678',
        task: { pluginId: plugin.id, taskType: 'post', taskVersion: 1, payload: {
            media: [{ assetId: 'asset-1', name: 'video.mp4', mimeType: 'video/mp4' }],
            destination: 'publish', caption: 'Hello',
        } },
        timing: { kind: 'now' },
    });
    assert.equal(result.task.payload.account, undefined);
});

test('music mode validates required URLs and rejects unknown modes', () => {
    assert.throws(() => validatePostMusic({ musicMode: 'unknown' }), /Choose default music/);
    assert.throws(() => validatePostMusic({ musicMode: 'url' }), /music URL is required/);
    assert.throws(() => validatePostMusic({ musicMode: 'url', musicUrl: 'https://example.com/song' }), /HTTPS TikTok URL/);
});

test('switching away from URL mode removes a stale music URL', () => {
    for (const musicMode of ['recommended', 'original']) {
        const payload = validatePostMusic({ musicMode, musicUrl: 'https://www.tiktok.com/music/old-123' });
        assert.equal(payload.musicMode, musicMode);
        assert.equal(payload.musicUrl, undefined);
    }
});

test('built-in TikTok plugin validates versioned doomscroll tasks', () => {
    const registry = new PluginRegistry([plugin]);
    const value = registry.validate({
        deviceUdid: 'device-12345678',
        task: {
            pluginId: plugin.id, taskType: 'doomscroll', taskVersion: 1,
            payload: { durationMinutes: 5, personality: 'casual', likeEnabled: true, saveEnabled: false },
        },
        timing: { kind: 'daily', localTime: '09:00', timezone: 'Asia/Kolkata' },
    });
    assert.equal(value.task.payload.durationMinutes, 5);
});

test('recurring public posts require confirmation', () => {
    const registry = new PluginRegistry([plugin]);
    assert.throws(() => registry.validate({
        deviceUdid: 'device-12345678',
        task: {
            pluginId: plugin.id, taskType: 'post', taskVersion: 1,
            payload: {
                media: [{ assetId: 'asset-1', name: 'video.mp4', mimeType: 'video/mp4' }],
                destination: 'publish', account: '@internal',
            },
        },
        timing: { kind: 'weekly', localTime: '10:00', timezone: 'Asia/Kolkata', weekdays: [1] },
    }), /explicit confirmation/);
});
