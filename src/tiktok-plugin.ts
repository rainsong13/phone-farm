import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';

import type { PhoneFarmPlugin, TaskDefinition, TaskExecutionContext } from './plugin.js';
import { resolveDeviceCoordinates } from './devices/coordinates.js';
import { discoverConnectedDevices } from './devices/discovery.js';
import { loadRegisteredDevices } from './devices/registry.js';
import type { ScheduleRow } from './database/schema.js';
import {
    AUTOSCROLL_BASE_INTERVAL_MS,
    AUTOSCROLL_INTERVAL_JITTER_MS,
    parseAutoscrollProgress,
    planSwipeWait,
    sampleSwipeIntervalMs,
    sampleSwipePath,
    validateDurationMinutes,
} from './tiktok/autoscroll.js';
import type { JsonObject, JsonValue, ScheduleTiming } from './types.js';

export interface TikTokPluginConfiguration {
    doomscrollEntrypoint?: string;
    postEntrypoint?: string;
    bundleId?: string;
}

type DoomscrollPayload = JsonObject & {
    durationMinutes: number;
    personality: 'skimmer' | 'casual' | 'engaged';
    likeEnabled: boolean;
    saveEnabled: boolean;
    account?: string;
};

type PostMedia = JsonObject & {
    assetId: string;
    name: string;
    mimeType: string;
};

type PostPayload = JsonObject & {
    media: PostMedia[];
    destination: 'draft' | 'publish';
    account?: string;
    caption?: string;
    musicUrl?: string;
    musicMode?: 'recommended' | 'original' | 'url';
    recurringPublishConfirmed?: boolean;
    batchId?: string;
};

type AutoscrollPayload = JsonObject & {
    durationMinutes: number;
};

function objectPayload(value: JsonValue): Record<string, JsonValue> {
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Payload must be an object');
    return value;
}

function optionalString(value: JsonValue | undefined, name: string): string | undefined {
    if (value === undefined) return;
    if (typeof value !== 'string') throw new Error(`${name} must be a string`);
    return value;
}

function openTikTokOption(value: JsonValue | undefined): boolean {
    if (value === undefined) return false;
    if (typeof value !== 'boolean') throw new Error('openTikTok must be a boolean');
    return value;
}

function createDoomscrollTask(configuration: TikTokPluginConfiguration): TaskDefinition<DoomscrollPayload> {
    return {
        type: 'doomscroll', version: 1, displayName: 'TikTok doomscroll',
        validate(value) {
            const input = objectPayload(value);
            const durationMinutes = input.durationMinutes;
            const personality = input.personality;
            if (!Number.isInteger(durationMinutes) || typeof durationMinutes !== 'number' || durationMinutes < 1 || durationMinutes > 180) {
                throw new Error('durationMinutes must be between 1 and 180');
            }
            if (personality !== 'skimmer' && personality !== 'casual' && personality !== 'engaged') {
                throw new Error('Invalid personality');
            }
            if (typeof input.likeEnabled !== 'boolean' || typeof input.saveEnabled !== 'boolean') {
                throw new Error('Engagement settings must be boolean');
            }
            const account = optionalString(input.account, 'account');
            return {
                durationMinutes, personality, likeEnabled: input.likeEnabled, saveEnabled: input.saveEnabled,
                ...(account ? { account } : {}),
            };
        },
        summarize: (payload) => `Doomscroll · ${payload.personality} · ${payload.durationMinutes} 分钟`,
        estimateDurationMs: (payload) => payload.durationMinutes * 60_000,
        retryPolicy: () => ({ retryLimit: 2, retryDelaySeconds: 60, retryBackoff: true }),
        supportsStop: () => true,
        execute: (context, payload) => context.runProcess({
            entrypoint: configuration.doomscrollEntrypoint ?? fileURLToPath(new URL('./tiktok/doomscroll.ts', import.meta.url)),
            env: {
                IOS_UDID: context.device.udid,
                TIKTOK_BUNDLE_ID: configuration.bundleId ?? 'com.zhiliaoapp.musically',
                DOOMSCROLL_DURATION_MINUTES: String(payload.durationMinutes),
                DOOMSCROLL_PERSONALITY: payload.personality,
                DOOMSCROLL_LIKE_ENABLED: String(payload.likeEnabled),
                DOOMSCROLL_SAVE_ENABLED: String(payload.saveEnabled),
                ...(payload.account ? { TIKTOK_SWITCH_ACCOUNT: payload.account } : {}),
            },
        }),
    };
}

function createPostTask(configuration: TikTokPluginConfiguration): TaskDefinition<PostPayload> {
    return {
        type: 'post', version: 1, displayName: 'TikTok post',
        validate(value, context) {
            const input = objectPayload(value);
            if (!Array.isArray(input.media) || input.media.length < 1 || input.media.length > 3) {
                throw new Error('Choose one to three media files');
            }
            const media = input.media.map((item) => {
                const candidate = objectPayload(item);
                if (typeof candidate.assetId !== 'string' || typeof candidate.name !== 'string' || typeof candidate.mimeType !== 'string') {
                    throw new Error('Invalid media item');
                }
                return { assetId: candidate.assetId, name: candidate.name, mimeType: candidate.mimeType };
            });
            if (input.destination !== 'draft' && input.destination !== 'publish') throw new Error('Invalid post destination');
            const account = optionalString(input.account, 'account')?.trim();
            const caption = optionalString(input.caption, 'caption');
            if (caption && caption.length > 2200) throw new Error('Caption must be 2,200 characters or fewer');
            const musicMode = input.musicMode ?? (input.musicUrl ? 'url' : 'recommended');
            if (musicMode !== 'recommended' && musicMode !== 'original' && musicMode !== 'url') {
                throw new Error('Choose default music, original audio, or a music URL');
            }
            const musicUrl = musicMode === 'url' ? optionalString(input.musicUrl, 'musicUrl') : undefined;
            if (musicMode === 'url' && !musicUrl) throw new Error('A music URL is required for URL music mode');
            if (musicUrl) {
                const parsed = new URL(musicUrl);
                if (parsed.protocol !== 'https:' || !/(^|\.)tiktok\.com$/i.test(parsed.hostname)) {
                    throw new Error('Music URL must be an HTTPS TikTok URL');
                }
            }
            const batchId = optionalString(input.batchId, 'batchId')?.trim();
            if (batchId && !/^[A-Za-z0-9._-]{1,80}$/.test(batchId)) throw new Error('Invalid batch id');
            const recurring = context.timingKind === 'daily' || context.timingKind === 'weekly';
            if (recurring && input.destination === 'publish' && input.recurringPublishConfirmed !== true) {
                throw new Error('Recurring public posts require explicit confirmation');
            }
            return {
                media, destination: input.destination, musicMode,
                ...(account ? { account } : {}),
                ...(caption ? { caption } : {}), ...(musicUrl ? { musicUrl } : {}),
                ...(batchId ? { batchId } : {}),
                ...(input.recurringPublishConfirmed === true ? { recurringPublishConfirmed: true } : {}),
            };
        },
        summarize: (payload) => `发布 · ${payload.destination === 'publish' ? '公开' : '草稿'} · ${payload.media.length} 个素材`,
        estimateDurationMs: () => 60_000,
        retryPolicy: () => ({ retryLimit: 0, retryDelaySeconds: 0, retryBackoff: false }),
        supportsStop: () => true,
        async execute(context: TaskExecutionContext, payload) {
            const byId = new Map(context.assets.map((asset) => [asset.id, asset]));
            const files = payload.media.map((media) => {
                const asset = byId.get(media.assetId);
                if (!asset) throw new Error(`Scheduled media asset ${media.assetId} is missing`);
                return { path: asset.path, name: media.name, mimeType: media.mimeType };
            });
            const manifestPath = path.join(context.workspaceDirectory, 'manifest.json');
            await writeFile(manifestPath, JSON.stringify({
                device: context.device, files, destination: payload.destination,
                ...(payload.account ? { account: payload.account } : {}),
                ...(payload.caption ? { caption: payload.caption } : {}),
                ...(payload.musicUrl ? { musicUrl: payload.musicUrl } : {}),
                ...(payload.musicMode ? { musicMode: payload.musicMode } : {}),
            }));
            return context.runProcess({
                entrypoint: configuration.postEntrypoint ?? fileURLToPath(new URL('./tiktok/post.ts', import.meta.url)),
                args: [manifestPath],
            });
        },
    };
}

function createAutoscrollTask(configuration: TikTokPluginConfiguration, version: 1 | 2): TaskDefinition<AutoscrollPayload> {
    return {
        type: 'autoscroll', version, displayName: '自动刷视频',
        validate(value): AutoscrollPayload {
            const input = objectPayload(value);
            const durationMinutes = validateDurationMinutes(input.durationMinutes);
            // v1 keeps its original TikTok launch behavior for saved schedules.
            if (version === 1) return { durationMinutes };
            return { durationMinutes, openTikTok: openTikTokOption(input.openTikTok) };
        },
        summarize: (payload) => `自动刷视频 · ${payload.durationMinutes} 分钟（3–7 秒/次）${version === 2 ? (payload.openTikTok ? ' · 自动打开 TikTok' : ' · 当前页面') : ''}`,
        estimateDurationMs: (payload) => payload.durationMinutes * 60_000 + 30_000,
        retryPolicy: () => ({ retryLimit: 0, retryDelaySeconds: 0, retryBackoff: false }),
        supportsStop: () => true,
        async execute(context: TaskExecutionContext, payload) {
            const registered = (await loadRegisteredDevices()).find(({ udid }) => udid === context.device.udid);
            if (!registered) throw new Error('Device is not registered');
            // Reuse the calibrated swipe vector, with per-device overrides applied
            // by resolveDeviceCoordinates. X is re-randomized per swipe below.
            const calibratedSwipe = resolveDeviceCoordinates(
                registered.coordinateProfile, registered.coordinates,
            ).tiktok.swipe;
            const signal = context.signal;
            const deadlineMs = payload.durationMinutes * 60_000;
            const runStartedAt = Date.now();
            let swipes = 0;
            let stopReason: 'deadline' | 'stop' | 'locked' | 'error' = 'deadline';

            await context.log(
                `AUTOSCROLL start duration=${payload.durationMinutes}m base=${AUTOSCROLL_BASE_INTERVAL_MS} jitter=${AUTOSCROLL_INTERVAL_JITTER_MS}`,
            );
            try {
                await context.automation.unlock();
                if (version === 1 || payload.openTikTok) {
                    await context.automation.activateApp(configuration.bundleId ?? 'com.zhiliaoapp.musically');
                    // Give TikTok time to show its feed after an explicit launch.
                    await context.automation.pause(2_000 + Math.round(Math.random() * 1_000), signal);
                }
                if (signal.aborted) {
                    stopReason = 'stop';
                    return { exitCode: 0, stopped: true };
                }
                const { width, height } = await context.automation.screenSize();
                const sessionStartedAt = Date.now();
                const deadline = sessionStartedAt + deadlineMs;
                let previousSwipeStartedAt = sessionStartedAt;

                while (true) {
                    if (signal.aborted) { stopReason = 'stop'; break; }
                    if (Date.now() >= deadline) { stopReason = 'deadline'; break; }
                    if (await context.automation.isLocked()) {
                        stopReason = 'locked';
                        throw new Error('Device is locked; autoscroll stopped');
                    }

                    const interval = sampleSwipeIntervalMs();
                    const plan = planSwipeWait(previousSwipeStartedAt, interval, Date.now(), deadline);
                    await context.log(
                        `AUTOSCROLL wait interval=${interval} nextSwipeAt=${new Date(plan.nextSwipeAt).toISOString()}`,
                    );
                    if (plan.waitMs > 0) await context.automation.pause(plan.waitMs, signal);
                    if (signal.aborted) { stopReason = 'stop'; break; }
                    if (plan.deadlineReached || Date.now() >= deadline) { stopReason = 'deadline'; break; }
                    if (await context.automation.isLocked()) {
                        stopReason = 'locked';
                        throw new Error('Device is locked; autoscroll stopped');
                    }

                    const path = sampleSwipePath(calibratedSwipe, { width, height });
                    swipes += 1;
                    await context.log(
                        `AUTOSCROLL swipe #${swipes} start=(${path.startX},${path.startY}) end=(${path.endX},${path.endY}) duration=${path.durationMs}ms`,
                    );
                    // Start-to-start timing is measured from the gesture, not
                    // from the log write above.
                    const swipeStartedAt = Date.now();
                    // A stop request that arrives mid-gesture lets this call
                    // finish (WDA has already started the touch); the loop then
                    // exits without starting another one.
                    await context.automation.swipe(path.startX, path.startY, path.endX, path.endY, path.durationMs);
                    previousSwipeStartedAt = swipeStartedAt;
                }
                if (signal.aborted) stopReason = 'stop';
                return { exitCode: 0, stopped: stopReason === 'stop' };
            } catch (error) {
                if (signal.aborted) {
                    stopReason = 'stop';
                    return { exitCode: 0, stopped: true };
                }
                if (stopReason !== 'locked') stopReason = 'error';
                throw error;
            } finally {
                const elapsedSeconds = Math.round((Date.now() - runStartedAt) / 1_000);
                try {
                    await context.log(`AUTOSCROLL stop reason=${stopReason} elapsed=${elapsedSeconds}s swipes=${swipes}`);
                } catch {
                    // Losing the final log line must not replace the real outcome
                    // (especially a stop or lock failure) with a database error.
                }
            }
        },
    };
}

export function createTikTokPlugin(configuration: TikTokPluginConfiguration = {}): PhoneFarmPlugin {
    return {
        id: 'com.git-agni.tiktok',
        version: '0.1.0',
        displayName: 'TikTok automation',
        tasks: [createDoomscrollTask(configuration), createPostTask(configuration),
            createAutoscrollTask(configuration, 1), createAutoscrollTask(configuration, 2)],
        devicePanels: [{
            id: 'tiktok-controls', title: 'TikTok',
            fragmentPath: fileURLToPath(new URL('../static/tiktok/device-panel.html', import.meta.url)), order: 100,
        }],
        async registerRoutes(context) {
            const deviceData = async (udid: string) => (await context.loadDevices()).find((device) => device.udid === udid);
            context.app.patch<{ Params: { udid: string }; Body: { accounts?: string[] } }>('/api/devices/:udid/accounts', async (request, reply) => {
                if (!Array.isArray(request.body.accounts)) return reply.code(400).send({ error: 'accounts must be an array' });
                const accounts = [...new Set(request.body.accounts.map((value) => value.trim()).filter(Boolean)
                    .map((value) => value.startsWith('@') ? value : `@${value}`))];
                if (accounts.some((value) => !/^@[A-Za-z0-9._]{1,64}$/.test(value))) {
                    return reply.code(400).send({ error: 'TikTok handles may contain letters, numbers, periods, and underscores' });
                }
                const found = await context.mutateDevices((devices) => {
                    const device = devices.find(({ udid }) => udid === request.params.udid);
                    if (!device) return false;
                    device.pluginData = { ...device.pluginData, 'com.git-agni.tiktok': { ...device.pluginData['com.git-agni.tiktok'], accounts } };
                    return true;
                });
                if (!found) return reply.code(404).send({ error: 'Device is not registered' });
                return { accounts };
            });

            context.app.post<{ Params: { udid: string }; Body: Record<string, string> }>(
                '/api/devices/:udid/fragments/scroll-run', async (request, reply) => {
                    const device = await deviceData(request.params.udid);
                    if (!device) return reply.code(404).send({ error: 'Device is not registered' });
                    if (device.disabled) return reply.code(409).send({ error: 'This device is disconnected — reconnect it before scheduling automation' });
                    const body = request.body;
                    const kind = body.scheduleKind ?? 'now';
                    const timing: ScheduleTiming = kind === 'now' ? { kind: 'now' }
                        : kind === 'once' ? { kind: 'once', runAt: body.runAt ?? '' }
                            : kind === 'daily' ? { kind: 'daily', localTime: body.localTime ?? '', timezone: body.timezone ?? 'UTC' }
                                : { kind: 'weekly', localTime: body.localTime ?? '', timezone: body.timezone ?? 'UTC', weekdays: (body.weekdays ?? '').split(',').filter(Boolean).map(Number) };
                    try {
                        await context.scheduler.createTask({
                            deviceUdid: device.udid,
                            task: {
                                pluginId: 'com.git-agni.tiktok', taskType: 'doomscroll', taskVersion: 1,
                                payload: {
                                    durationMinutes: Number(body.durationMinutes), personality: body.personality,
                                    likeEnabled: body.likeEnabled === 'on', saveEnabled: body.saveEnabled === 'on',
                                    ...(body.account?.trim() ? { account: body.account.trim() } : {}),
                                },
                            },
                            timing,
                            runWindowMinutes: body.runWindowMinutes ? Number(body.runWindowMinutes) : undefined,
                        }, device.pluginData['com.git-agni.tiktok'] ?? {});
                        return reply.code(202).type('text/html').send(await context.renderActivity(device.udid));
                    } catch (error) {
                        return reply.type('text/html').send(await context.renderActivity(device.udid, error instanceof Error ? error.message : String(error)));
                    }
                },
            );

            context.app.get<{ Params: { udid: string } }>('/api/devices/:udid/posts/current', async (request) => {
                const posts = (await context.scheduler.listExecutions(200, request.params.udid))
                    .filter(({ pluginId, taskType }) => pluginId === 'com.git-agni.tiktok' && taskType === 'post');
                const latest = posts.find(({ status }) => status === 'running')
                    ?? posts.find(({ status }) => status === 'queued') ?? posts[0];
                if (!latest) return { status: 'idle', logs: [] };
                const detail = await context.scheduler.execution(latest.id);
                return { ...latest, destination: latest.payload.destination ?? null, logs: detail?.logs ?? [] };
            });

            context.app.post<{ Params: { udid: string } }>('/api/devices/:udid/posts', async (request, reply) => {
                const device = await deviceData(request.params.udid);
                if (!device) return reply.code(404).send({ error: 'Device is not registered' });
                if (device.disabled) return reply.code(409).send({ error: 'This device is disconnected — reconnect it before posting' });
                const dataRoot = path.resolve(process.env.SCHEDULER_DATA_DIR ?? '.scheduler-data');
                const assetRoot = path.join(dataRoot, 'assets');
                await mkdir(assetRoot, { recursive: true });
                const directory = await mkdtemp(path.join(assetRoot, 'post-'));
                const files: Array<{ path: string; name: string; mimeType: string }> = [];
                const fields = new Map<string, string>();
                let assetIds: string[] = [];
                try {
                    for await (const part of request.parts()) {
                        if (part.type === 'field') { fields.set(part.fieldname, String(part.value)); continue; }
                        if (part.fieldname !== 'media') continue;
                        const originalName = path.basename(part.filename || `upload-${files.length + 1}`);
                        const safeName = originalName.replace(/[^a-zA-Z0-9._-]/g, '_') || `upload-${files.length + 1}`;
                        const filePath = path.join(directory, `${String(files.length).padStart(2, '0')}-${safeName}`);
                        await pipeline(part.file, createWriteStream(filePath, { flags: 'wx' }));
                        if (part.file.truncated) throw new Error(`${originalName} exceeds the upload limit`);
                        files.push({ path: filePath, name: originalName, mimeType: part.mimetype });
                    }
                    if (files.length < 1 || files.length > 3) throw new Error('Choose one to three media files');
                    const videos = files.filter(({ mimeType }) => mimeType.startsWith('video/'));
                    const images = files.filter(({ mimeType }) => mimeType.startsWith('image/'));
                    if (!((videos.length === 1 && files.length === 1) || images.length === files.length)) {
                        throw new Error('Upload exactly one video, or upload only slideshow images');
                    }
                    const destination = fields.get('destination');
                    if (destination !== 'draft' && destination !== 'publish') throw new Error('Choose Draft or Post');
                    const account = fields.get('account')?.trim();
                    const timing = fields.has('timing') ? JSON.parse(fields.get('timing')!) as ScheduleTiming : { kind: 'now' } as const;
                    const stored = await context.scheduler.registerAssets(await Promise.all(files.map(async (file) => ({
                        relativePath: path.relative(dataRoot, file.path), originalName: file.name, mimeType: file.mimeType,
                        size: (await stat(file.path)).size,
                        sha256: await new Promise<string>((resolve, reject) => {
                            const hash = crypto.createHash('sha256');
                            createReadStream(file.path).on('data', (chunk) => hash.update(chunk)).once('error', reject).once('end', () => resolve(hash.digest('hex')));
                        }),
                    }))));
                    assetIds = stored.map(({ id }) => id);
                    const schedule = await context.scheduler.createTask({
                        deviceUdid: device.udid,
                        task: {
                            pluginId: 'com.git-agni.tiktok', taskType: 'post', taskVersion: 1,
                            payload: {
                                media: stored.map(({ id, name, mimeType }) => ({ assetId: id, name, mimeType })),
                                destination, ...(account ? { account } : {}),
                                ...(fields.get('musicMode') ? { musicMode: fields.get('musicMode')! } : {}),
                                ...(fields.get('caption')?.trim() ? { caption: fields.get('caption')!.trim() } : {}),
                                ...(fields.get('musicUrl')?.trim() ? { musicUrl: fields.get('musicUrl')!.trim() } : {}),
                                ...(fields.get('batchId')?.trim() ? { batchId: fields.get('batchId')!.trim() } : {}),
                                ...(fields.get('recurringPublishConfirmed') === 'true' ? { recurringPublishConfirmed: true } : {}),
                            },
                        },
                        timing,
                        runWindowMinutes: fields.get('runWindowMinutes') ? Number(fields.get('runWindowMinutes')) : undefined,
                    }, device.pluginData['com.git-agni.tiktok'] ?? {}, new Date(), assetIds);
                    return reply.code(202).send(schedule);
                } catch (error) {
                    if (assetIds.length) await context.scheduler.deleteAssets(assetIds);
                    await rm(directory, { recursive: true, force: true });
                    return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
                }
            });

            context.app.post<{ Params: { udid: string }; Body: { durationMinutes?: number; openTikTok?: boolean } }>(
                '/api/devices/:udid/autoscroll', async (request, reply) => {
                    const device = await deviceData(request.params.udid);
                    if (!device) return reply.code(404).send({ error: 'Device is not registered' });
                    let durationMinutes: number;
                    let openTikTok: boolean;
                    try {
                        durationMinutes = validateDurationMinutes(request.body?.durationMinutes);
                        openTikTok = openTikTokOption(request.body?.openTikTok);
                    } catch (error) {
                        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
                    }
                    if (device.disabled) {
                        return reply.code(409).send({ error: 'This device is disconnected — reconnect it before starting autoscroll' });
                    }
                    const active = await context.scheduler.activeExecution(device.udid);
                    if (active) {
                        return reply.code(409).send({ error: `This device is busy with a ${active.taskType} execution` });
                    }
                    let connected = false;
                    try {
                        connected = (await discoverConnectedDevices()).some(({ udid }) => udid === device.udid);
                    } catch {
                        // Treat a broken discovery/USB layer as offline rather than a 500.
                    }
                    if (!connected) return reply.code(409).send({ error: 'Device is offline — connect it before starting autoscroll' });
                    let schedule: ScheduleRow;
                    try {
                        schedule = await context.scheduler.createTask({
                            deviceUdid: device.udid,
                            task: {
                                pluginId: 'com.git-agni.tiktok', taskType: 'autoscroll', taskVersion: 2,
                                payload: { durationMinutes, openTikTok },
                            },
                            timing: { kind: 'now' },
                            // A 180-minute session must not expire while the device
                            // queue is busy, and estimateDurationMs feeds pg-boss's
                            // expireInSeconds.
                            runWindowMinutes: Math.max(30, durationMinutes + 10),
                        }, device.pluginData['com.git-agni.tiktok'] ?? {});
                    } catch (error) {
                        return reply.code(409).send({ error: error instanceof Error ? error.message : String(error) });
                    }
                    // createTask materializes a 'now' schedule immediately, so
                    // the execution usually exists already; fall back to
                    // 'queued' and let the next current poll re-read it.
                    const execution = await context.scheduler.listExecutions(50, device.udid)
                        .then((rows) => rows.find((row) => row.scheduleId === schedule.id && row.taskType === 'autoscroll'))
                        .catch(() => undefined);
                    return reply.code(202).send({
                        scheduleId: schedule.id,
                        status: execution?.status ?? 'queued',
                        ...(execution ? { executionId: execution.id } : {}),
                        scheduledFor: schedule.nextRunAt,
                    });
                },
            );

            context.app.get<{ Params: { udid: string } }>('/api/devices/:udid/autoscroll/current', async (request) => {
                const executions = (await context.scheduler.listExecutions(200, request.params.udid))
                    .filter(({ pluginId, taskType }) => pluginId === 'com.git-agni.tiktok' && taskType === 'autoscroll');
                // Prefer the live session even if a newer completed row exists
                // (e.g. a retry queued after the previous run finished).
                const latest = executions.find(({ status }) => status === 'running')
                    ?? executions.find(({ status }) => status === 'queued') ?? executions[0];
                if (!latest) return { status: 'idle' };
                const detail = await context.scheduler.execution(latest.id);
                const logs = detail?.logs ?? [];
                const progress = parseAutoscrollProgress(logs);
                const active = latest.status === 'running' || latest.status === 'queued';
                return {
                    id: latest.id,
                    status: latest.status,
                    durationMinutes: typeof latest.payload.durationMinutes === 'number' ? latest.payload.durationMinutes : null,
                    openTikTok: latest.taskVersion === 1 || latest.payload.openTikTok === true,
                    startedAt: latest.startedAt,
                    finishedAt: latest.finishedAt,
                    error: latest.error,
                    logs,
                    swipeCount: progress.swipeCount,
                    // A next-swipe time only means something while the session is alive.
                    ...(active && progress.nextSwipeAt ? { nextSwipeAt: progress.nextSwipeAt } : {}),
                };
            });
        },
    };
}
