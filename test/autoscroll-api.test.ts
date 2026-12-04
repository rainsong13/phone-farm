import { inject } from './support.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// registry.ts freezes its devices.json path at first import, so set the env
// before pulling in any src module (same pattern as device-disable-api.test.ts).
test('autoscroll API validation and current-session contract', async (context) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'pf-autoscroll-api-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const configPath = path.join(directory, 'devices.json');
    await writeFile(configPath, JSON.stringify([
        { name: 'Phone A', udid: 'udid-a', coordinateProfile: 'iphone8', pluginData: {} },
        { name: 'Phone B', udid: 'udid-b', coordinateProfile: 'iphone8', disabled: true, pluginData: {} },
    ]));
    process.env.DEVICES_CONFIG_PATH = configPath;

    const { createApp } = await import('../src/api/app.js');
    const { PluginRegistry } = await import('../src/registry.js');
    const { createTikTokPlugin } = await import('../src/tiktok-plugin.js');
    type SchedulerRepository = import('../src/scheduler/repository.js').SchedulerRepository;

    let executions: Array<Record<string, unknown>> = [];
    let logs: string[] = [];
    let busy: { taskType: string } | null = null;
    let createdTasks = 0;
    const scheduler = {
        async listExecutions() { return executions; },
        async execution() { return { logs }; },
        async activeExecution() { return busy; },
        async createTask() { createdTasks += 1; throw new Error('discovery should have blocked this'); },
    } as unknown as SchedulerRepository;

    const plugin = createTikTokPlugin();
    const app = await createApp({ plugins: new PluginRegistry([plugin]), scheduler });
    context.after(() => app.close());

    const post = (udid: string, payload: Record<string, unknown>) => inject(app, {
        method: 'POST', url: `/api/devices/${udid}/autoscroll`, payload,
    });
    const current = (udid: string) => inject(app, { method: 'GET', url: `/api/devices/${udid}/autoscroll/current` });

    assert.equal((await post('missing', { durationMinutes: 30 })).statusCode, 404);
    assert.equal((await post('udid-a', { durationMinutes: 0 })).statusCode, 400);
    assert.equal((await post('udid-a', { durationMinutes: 1.5 })).statusCode, 400);
    assert.equal((await post('udid-a', { durationMinutes: 30, openTikTok: 'true' })).statusCode, 400);
    assert.equal((await post('udid-b', { durationMinutes: 30 })).statusCode, 409, 'disabled device');
    busy = { taskType: 'post' };
    assert.equal((await post('udid-a', { durationMinutes: 30 })).statusCode, 409, 'busy device');
    assert.equal(createdTasks, 0, 'invalid requests never reach createTask');

    assert.deepEqual((await current('udid-a')).json(), { status: 'idle' });

    logs = [
        'AUTOSCROLL start duration=30m base=5000 jitter=2000',
        'AUTOSCROLL wait interval=5231 nextSwipeAt=2026-12-03T07:22:10.000Z',
        'AUTOSCROLL swipe #1 start=(211,690) end=(207,210) duration=412ms',
        'AUTOSCROLL swipe #2 start=(211,690) end=(207,210) duration=412ms',
    ];
    executions = [{
        id: 'exec-2', scheduleId: 'schedule-1', pluginId: plugin.id, taskType: 'autoscroll', taskVersion: 2, status: 'running',
        payload: { durationMinutes: 30, openTikTok: false }, startedAt: '2026-12-03T07:20:03.000Z', finishedAt: null, error: null,
    }];
    const running = (await current('udid-a')).json();
    assert.equal(running.id, 'exec-2');
    assert.equal(running.status, 'running');
    assert.equal(running.durationMinutes, 30);
    assert.equal(running.openTikTok, false);
    assert.equal(running.swipeCount, 2);
    assert.equal(running.nextSwipeAt, '2026-12-03T07:22:10.000Z');
    assert.deepEqual(running.logs, logs);

    // A finished row still reports the latest result, but a stale next-swipe
    // time is omitted and a running row wins over a newer finished row.
    executions = [
        {
            id: 'exec-newer-finished', scheduleId: 'schedule-2', pluginId: plugin.id, taskType: 'autoscroll', taskVersion: 1, status: 'succeeded',
            payload: { durationMinutes: 5 }, startedAt: '2026-12-03T08:00:00.000Z', finishedAt: '2026-12-03T08:05:00.000Z', error: null,
        },
        ...executions,
    ];
    const liveStillWins = (await current('udid-a')).json();
    assert.equal(liveStillWins.id, 'exec-2', 'the live session is preferred while it runs');

    executions = executions.slice(0, 1);
    const finished = (await current('udid-a')).json();
    assert.equal(finished.id, 'exec-newer-finished');
    assert.equal(finished.status, 'succeeded');
    assert.equal(finished.openTikTok, true, 'legacy tasks retain TikTok launch behavior');
    assert.equal(finished.nextSwipeAt, undefined);
    assert.equal(finished.swipeCount, 2);

    logs = ['AUTOSCROLL wait interval=7 nextSwipeAt=broken'];
    assert.equal((await current('udid-a')).json().nextSwipeAt, undefined, 'unparseable wait lines are ignored');
});
