import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { TaskExecutionContext } from '../src/plugin.js';
import type { JsonObject } from '../src/types.js';

test('new autoscroll tasks keep the foreground app unless TikTok launch is selected', async (context) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'pf-autoscroll-mode-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    process.env.DEVICES_CONFIG_PATH = path.join(directory, 'devices.json');
    await writeFile(process.env.DEVICES_CONFIG_PATH, JSON.stringify([
        { name: 'Phone A', udid: 'udid-a', coordinateProfile: 'iphone15pro', pluginData: {} },
    ]));

    const { createTikTokPlugin } = await import('../src/tiktok-plugin.js');
    const { PluginRegistry } = await import('../src/registry.js');
    const registry = new PluginRegistry([createTikTokPlugin()]);

    const cases: Array<{ version: 1 | 2; payload: JsonObject; expectedLaunch: boolean }> = [
        { version: 2, payload: { durationMinutes: 1 }, expectedLaunch: false },
        { version: 2, payload: { durationMinutes: 1, openTikTok: true }, expectedLaunch: true },
        { version: 1, payload: { durationMinutes: 1 }, expectedLaunch: true },
    ];
    for (const { version, payload, expectedLaunch } of cases) {
        const events: string[] = [];
        const controller = new AbortController();
        const envelope = {
            pluginId: 'com.git-agni.tiktok', taskType: 'autoscroll', taskVersion: version, payload,
        };
        const task = registry.task(envelope);
        const validated = task.validate(payload, { timingKind: 'now', devicePluginData: {} });
        const executionContext = {
            device: { udid: 'udid-a' },
            signal: controller.signal,
            log: async () => {},
            automation: {
                unlock: async () => { events.push('unlock'); },
                activateApp: async (bundleId: string) => { events.push(`launch:${bundleId}`); },
                pause: async () => { events.push('pause'); },
                screenSize: async () => ({ width: 393, height: 852 }),
                isLocked: async () => false,
                swipe: async () => { events.push('swipe'); controller.abort(); },
            },
        } as unknown as TaskExecutionContext;

        const result = await task.execute(executionContext, validated);
        assert.equal(events.some((event) => event.startsWith('launch:')), expectedLaunch, `autoscroll@${version}`);
        assert.equal(events.includes('swipe'), true, `autoscroll@${version} should swipe`);
        assert.equal(result.stopped, true);
    }
});
