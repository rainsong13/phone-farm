import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../src/api/app.js';
import { PluginRegistry } from '../src/registry.js';
import { closeInterruptedPostSession, runPluginProcess } from '../src/scheduler/executor.js';
import type { SchedulerRepository } from '../src/scheduler/repository.js';
import { createTikTokPlugin } from '../src/tiktok-plugin.js';
import { inject } from './support.js';

test('post tasks allow interrupting an active run', () => {
    const plugin = createTikTokPlugin();
    const definition = new PluginRegistry([plugin]).task({
        pluginId: plugin.id, taskType: 'post', taskVersion: 1, payload: {},
    });
    assert.equal(definition.supportsStop({}), true);
});

test('stop API accepts queued/running tasks and reports already-finished tasks as conflicts', async (context) => {
    const outcomes: Record<string, string> = { queued: 'queued', running: 'running', finished: 'unsupported', missing: 'not-found' };
    const requested: string[] = [];
    const app = await createApp({
        plugins: new PluginRegistry([]),
        scheduler: {
            requestStop: async (id: string) => { requested.push(id); return outcomes[id]; },
        } as unknown as SchedulerRepository,
    });
    context.after(() => app.close());
    for (const id of ['queued', 'running']) {
        const response = await inject(app, { method: 'POST', url: `/api/executions/${id}/stop` });
        assert.equal(response.statusCode, 200);
        assert.equal(response.json().result, id);
    }
    assert.equal((await inject(app, { method: 'POST', url: '/api/executions/finished/stop' })).statusCode, 409);
    assert.equal((await inject(app, { method: 'POST', url: '/api/executions/missing/stop' })).statusCode, 404);
    assert.deepEqual(requested, ['queued', 'running', 'finished', 'missing']);
});

test('post interrupt targets the running post even when a newer post is queued', async (context) => {
    let posts = [
        { id: 'newer-queued', status: 'queued' },
        { id: 'older-running', status: 'running' },
        { id: 'past-success', status: 'succeeded' },
    ];
    const plugin = createTikTokPlugin();
    const app = await createApp({
        plugins: new PluginRegistry([plugin]),
        scheduler: {
            listExecutions: async () => posts.map((post) => ({ ...post, pluginId: plugin.id, taskType: 'post', payload: { destination: 'draft' } })),
            execution: async () => ({ logs: [] }),
        } as unknown as SchedulerRepository,
    });
    context.after(() => app.close());
    const current = () => inject(app, { method: 'GET', url: '/api/devices/test-device/posts/current' });
    assert.equal((await current()).json().id, 'older-running');
    posts = posts.filter(({ status }) => status !== 'running');
    assert.equal((await current()).json().id, 'newer-queued');
});

test('interrupt terminates a real automation subprocess before its next operation', { timeout: 10_000 }, async (context) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'post-interrupt-test-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const entrypoint = path.join(directory, 'automation.mjs');
    await writeFile(entrypoint, `console.log('ready'); setTimeout(() => console.log('next-operation'), 8000);`);
    const controller = new AbortController();
    const safety = setTimeout(() => controller.abort(), 6000);
    context.after(() => clearTimeout(safety));
    const lines: string[] = [];
    const result = await runPluginProcess({ entrypoint }, process.env, controller.signal, async (chunk) => {
        lines.push(...chunk);
        if (lines.includes('ready')) controller.abort();
    });
    assert.ok(lines.includes('ready'), 'the subprocess was running when interrupted');
    assert.equal(result.stopped, true);
    assert.notEqual(result.exitCode, 0);
    assert.ok(!lines.includes('next-operation'), 'no later automation action ran');
});

test('interrupt cleanup closes only the recorded Appium session', async (context) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'post-session-test-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const sessionFile = path.join(directory, 'session-id');
    const id = '12345678-1234-1234-1234-123456789abc';
    await writeFile(sessionFile, id);
    const requests: Array<{ url: string; method: string | undefined }> = [];
    const fetchImpl: typeof fetch = async (url, options) => {
        requests.push({ url: String(url), method: options?.method });
        return new Response('{}');
    };
    await closeInterruptedPostSession(sessionFile, fetchImpl);
    assert.equal(requests.length, 1);
    assert.ok(requests[0].url.endsWith(`/session/${id}`));
    assert.equal(requests[0].method, 'DELETE');
    await closeInterruptedPostSession(path.join(directory, 'not-created-yet'), fetchImpl);
    assert.equal(requests.length, 1, 'stopping before Appium starts closes no unrelated session');
});

test('interrupt forcibly terminates a subprocess that ignores SIGTERM', { timeout: 12_000 }, async (context) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'post-force-stop-test-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const entrypoint = path.join(directory, 'stuck.mjs');
    await writeFile(entrypoint, `process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000);`);
    const controller = new AbortController();
    const result = await runPluginProcess({ entrypoint }, process.env, controller.signal, async (lines) => {
        if (lines.includes('ready')) controller.abort();
    });
    assert.equal(result.stopped, true);
    assert.match(result.error ?? '', /SIGKILL/);
});
