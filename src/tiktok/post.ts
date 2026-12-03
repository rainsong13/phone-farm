import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote, type Browser } from 'webdriverio';

import { loadRegisteredDevices, resolveDeviceCoordinates, WdaRemoteControl } from '@git-agni/phone-farm-core';
import type { PostManifest } from './post-manifest.js';
import { type TikTokCoordinates } from './coordinates.js';
import { coordinateProfile, registeredAccounts } from './runtime-settings.js';
import { switchTikTokAccount, tapCoordinate } from './actions.js';
import { recentPickerTargets } from './post-layout.js';
import { isRedCheckboxChecked } from './pixel.js';
import { selectLatestVideo } from './video-picker.js';
import { addRecommendedMusic, musicRecommendationsLoaded } from './post-music.js';
import { PostScreenNavigator } from './post-screen.js';

function positiveInteger(name: string, fallback: number): number {
    const raw = process.env[name] ?? String(fallback);
    const value = Number.parseInt(raw, 10);
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
    return value;
}

async function importMedia(manifest: PostManifest): Promise<number> {
    const wdaUrl = process.env.WDA_URL ?? 'http://127.0.0.1:8100';
    let assetCount = 0;
    // Photos Recents is newest-first. Reverse import makes cell 0 the user's first item.
    for (const [index, file] of [...manifest.files].reverse().entries()) {
        console.log(`Importing media ${manifest.files.length - index}/${manifest.files.length}: ${file.name}`);
        const data = await readFile(file.path);
        // WDA's /wda/import-media takes the whole file base64-encoded in a JSON
        // body. base64 is 4*ceil(n/3) chars and JSON.stringify allocates a
        // second copy; Node's max string length (~512 MiB) caps the input near
        // 384 MiB, so refuse well before that.
        if (data.length > 350 * 1024 * 1024) {
            throw new Error(`${file.name} is ${(data.length / 1_048_576).toFixed(0)} MB — the TikTok media import limit is 350 MB`);
        }
        const response = await fetch(`${wdaUrl}/wda/import-media`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: file.name, mimeType: file.mimeType, data: data.toString('base64') }),
        });
        const result = await response.json() as { value?: { error?: unknown; assetCount?: number } };
        if (!response.ok || (result.value && typeof result.value === 'object' && 'error' in result.value)) {
            throw new Error(`WDA could not import ${file.name}: ${JSON.stringify(result)}`);
        }
        assetCount = result.value?.assetCount ?? 0;
    }
    if (!assetCount) throw new Error('WDA did not return the Photos asset count');
    return assetCount;
}

async function firstDisplayed(driver: Browser, selectors: string[]) {
    for (const selector of selectors) {
        const candidate = await driver.$(selector);
        if (await candidate.isExisting() && await candidate.isDisplayed()) return candidate;
    }
    return undefined;
}

async function clickOne(driver: Browser, label: string, selectors: string[]): Promise<void> {
    const element = await firstDisplayed(driver, selectors);
    if (!element) throw new Error(`TikTok control not found: ${label}`);
    await element.click();
    console.log(`Tapped ${label}`);
}

async function openComposer(
    driver: Browser,
    coordinates: TikTokCoordinates['tiktok'],
    screens: PostScreenNavigator,
    musicUrl?: string,
): Promise<void> {
    if (musicUrl) {
        console.log(`Opening music URL: ${musicUrl}`);
        await driver.execute('mobile: deepLink', { url: musicUrl });
        await driver.pause(4000);
        await clickOne(driver, 'Use this sound', [
            '~Use this sound', '~Use sound', '-ios predicate string:(label CONTAINS[c] "Use this sound") OR (name CONTAINS[c] "Use this sound")',
        ]);
    } else {
        await driver.activateApp(process.env.TIKTOK_BUNDLE_ID ?? 'com.zhiliaoapp.musically');
        await driver.pause(2500);
        // TikTok's live feed can make accessibility queries hang. The center
        // bottom navigation button is stable on the configured device layout.
        await tapCoordinate(
            driver,
            coordinates.create.x,
            coordinates.create.y,
            'Create',
        );
    }
    await screens.waitFor('camera', 'create-camera');
    await tapCoordinate(driver, coordinates.upload.x, coordinates.upload.y, 'Upload');
    await screens.waitFor('picker', 'media-picker');
}

const CHECKBOX_RETRY_ATTEMPTS = 3;

// TikTok's Photos picker checkboxes ("Select multiple", "Use layout") are
// persistent toggles, not one-time buttons — they can already be in the
// desired state from a previous picker session. A blind tap assuming a
// fixed starting state can flip a checkbox the WRONG way (e.g. turning off
// an already-on "Select multiple", silently dropping into single-select
// mode). Check the actual on-screen color before deciding whether to tap.
async function ensureCheckboxState(
    driver: Browser,
    remote: WdaRemoteControl,
    udid: string,
    point: { x: number; y: number },
    label: string,
    desired: boolean,
): Promise<void> {
    const { scale } = await remote.getScreenInfo(udid);
    for (let attempt = 1; attempt <= CHECKBOX_RETRY_ATTEMPTS; attempt += 1) {
        const checked = await isRedCheckboxChecked(await remote.getScreenshot(udid), point, scale);
        if (checked === desired) {
            console.log(`"${label}" confirmed ${desired ? 'on' : 'off'}`);
            return;
        }
        await tapCoordinate(driver, point.x, point.y, `${label} (attempt ${attempt})`);
        await driver.pause(1000);
    }
    throw new Error(`Could not get "${label}" into the ${desired ? 'on' : 'off'} state after ${CHECKBOX_RETRY_ATTEMPTS} attempts`);
}

async function chooseRecentMedia(
    driver: Browser, remote: WdaRemoteControl, udid: string, count: number, assetCount: number,
    coordinates: TikTokCoordinates['tiktok'],
    singleVideo: boolean,
): Promise<void> {
    const latestIndex = assetCount - 1;
    if (count > 1) {
        await ensureCheckboxState(driver, remote, udid, {
            x: coordinates.selectMultiple.x,
            y: coordinates.selectMultiple.y,
        }, 'Select multiple', true);
        const targets = recentPickerTargets(assetCount, count, {
            circleX: coordinates.picker.circleX,
            columnStep: coordinates.picker.columnStep,
            firstY: coordinates.picker.firstY,
            trayY: coordinates.picker.trayY,
            rowStep: coordinates.picker.rowStep,
        });
        for (const [selection, { x, y }] of targets.entries()) {
            await tapCoordinate(driver, x, y, `media ${selection + 1}/${count}`);
            await driver.pause(600);
        }
        await ensureCheckboxState(driver, remote, udid, {
            x: coordinates.useLayout.x,
            y: coordinates.useLayout.y,
        }, 'Use layout', false);
    } else if (singleVideo) {
        await ensureCheckboxState(driver, remote, udid, coordinates.selectMultiple, 'Select multiple', false);
        const { screenSize, scale } = await remote.getScreenInfo(udid);
        await selectLatestVideo({
            screenshot: () => remote.getScreenshot(udid),
            swipe: (start, end) => remote.performAction(udid, {
                type: 'swipe', startX: start.x, startY: start.y, endX: end.x, endY: end.y, durationMs: 450,
            }),
            tap: (point) => tapCoordinate(driver, point.x, point.y, 'latest video at picker bottom'),
            pause: (milliseconds) => driver.pause(milliseconds),
        }, { width: screenSize.width, height: screenSize.height, scale, bottom: coordinates.pickerNext.y - 15 });
        await driver.pause(1000);
        // Single-select opens the preview directly. Configure music there
        // before the caller advances to the caption page.
        return;
    } else {
        const column = latestIndex % 3;
        const x = coordinates.picker.cellX + (column * coordinates.picker.cellStep);
        await tapCoordinate(driver, x, coordinates.picker.cellY, 'media 1/1');
        await driver.pause(1000);
    }
    await tapCoordinate(driver, coordinates.pickerNext.x, coordinates.pickerNext.y, 'picker Next');
    await driver.pause(3000);
}

async function addCaption(driver: Browser, screens: PostScreenNavigator, caption?: string): Promise<void> {
    if (!caption) return;
    const appiumHost = process.env.APPIUM_HOST ?? '127.0.0.1';
    const appiumPort = positiveInteger('APPIUM_PORT', 4725);
    await screens.fillCaption(caption, async (value) => {
        const response = await fetch(`http://${appiumHost}:${appiumPort}/session/${driver.sessionId}/keys`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ value: [value] }),
        });
        if (!response.ok) throw new Error(`Appium could not type the caption: ${await response.text()}`);
    });
    console.log('Caption added');
}

const manifestPath = process.argv[2];
if (!manifestPath) throw new Error('A post manifest path is required');
const prepareOnly = process.argv.includes('--prepare-only');
const manifest = JSON.parse(await readFile(path.resolve(manifestPath), 'utf8')) as PostManifest;
// Saved tasks without a mode keep their original music behavior.
const musicMode = manifest.musicMode ?? (manifest.musicUrl ? 'url' : 'original');

const switchAccountName = manifest.account?.trim() || undefined;
const registeredDevice = (await loadRegisteredDevices()).find((device) => device.udid === manifest.device.udid);
const coordinates = resolveDeviceCoordinates(coordinateProfile(registeredDevice), registeredDevice?.coordinates);
const tiktokCoordinates = coordinates.tiktok;
const accountSwitchCoords = {
    profileTabX: tiktokCoordinates.profileTab.x,
    profileTabY: tiktokCoordinates.profileTab.y,
    switcherTriggerX: tiktokCoordinates.accountSwitcher.x,
    switcherTriggerY: tiktokCoordinates.accountSwitcher.y,
};
// Fail fast, before unlocking or launching TikTok, if the requested account
// isn't one this device is registered for.
const allowedAccounts = switchAccountName
    ? registeredAccounts(registeredDevice)
    : [];
if (switchAccountName && !allowedAccounts.includes(switchAccountName)) {
    throw new Error(`TikTok account "${switchAccountName}" is not listed in devices.json for device ${manifest.device.udid}`);
}

const deviceRemote = new WdaRemoteControl({
    deviceUdid: manifest.device.udid,
    passcodeKeypadLayout: coordinates.passcodeKeypad,
});
const screenInfo = await deviceRemote.getScreenInfo(manifest.device.udid);
if (screenInfo.screenSize.width !== coordinates.screenSize.width
    || screenInfo.screenSize.height !== coordinates.screenSize.height) {
    throw new Error(`Coordinate profile ${coordinateProfile(registeredDevice)} expects ${coordinates.screenSize.width}×${coordinates.screenSize.height} points, but WDA reports ${screenInfo.screenSize.width}×${screenInfo.screenSize.height}; select the matching profile before posting`);
}
console.log('Checking device lock state');
await deviceRemote.unlock(manifest.device.udid);

const assetCount = await importMedia(manifest);

const bundleId = process.env.TIKTOK_BUNDLE_ID ?? 'com.zhiliaoapp.musically';
const capabilities: WebdriverIO.Capabilities & Record<string, unknown> = {
    platformName: 'iOS', 'appium:automationName': 'XCUITest', 'appium:udid': manifest.device.udid,
    'appium:bundleId': bundleId, 'appium:noReset': true, 'appium:forceAppLaunch': true,
    'appium:shouldTerminateApp': !prepareOnly, 'appium:newCommandTimeout': 180,
    'appium:waitForIdleTimeout': 0,
};
if (process.env.WDA_URL) {
    capabilities['appium:webDriverAgentUrl'] = process.env.WDA_URL;
    capabilities['appium:wdaRemotePort'] = positiveInteger('WDA_REMOTE_PORT', 8100);
}

// The composer/picker flow (up to the caption screen) is the fragile part —
// flaky picker checkboxes, transient tooltips, TikTok UI timing — so it gets
// retried with a fresh app relaunch on failure. Caption entry and the final
// Post/Drafts tap are NOT retried: retrying after that risks a duplicate
// post or draft, which is worse than a single clean failure.
const REACH_CAPTION_SCREEN_ATTEMPTS = 3;
let driver: Browser | undefined;
const screens = new PostScreenNavigator({
    screenshot: () => deviceRemote.getScreenshot(manifest.device.udid),
    tap: (x, y, label) => tapCoordinate(driver!, x, y, label),
    pause: (milliseconds) => driver!.pause(milliseconds),
}, { ...screenInfo.screenSize, scale: screenInfo.scale }, path.resolve('.wda', 'post-diagnostics',
    process.env.PHONE_FARM_EXECUTION_ID ?? `${Date.now()}-${process.pid}`));
let reachedCaptionScreen = false;
let lastAttemptError: unknown;

for (let attempt = 1; attempt <= REACH_CAPTION_SCREEN_ATTEMPTS && !reachedCaptionScreen; attempt += 1) {
    if (attempt > 1) {
        console.log(`Retrying up to the caption screen (attempt ${attempt}/${REACH_CAPTION_SCREEN_ATTEMPTS})`);
    }
    try {
        driver = await remote({ hostname: process.env.APPIUM_HOST ?? '127.0.0.1', port: positiveInteger('APPIUM_PORT', 4725), path: '/', logLevel: 'info', connectionRetryCount: 0, connectionRetryTimeout: 180000, capabilities });
        if (process.env.PHONE_FARM_APPIUM_SESSION_FILE) {
            await writeFile(process.env.PHONE_FARM_APPIUM_SESSION_FILE, driver.sessionId, { mode: 0o600 });
        }
        await driver.updateSettings({ defaultActiveApplication: bundleId });
        await screens.waitFor('home', 'before-account-check');
        if (switchAccountName) {
            console.log(`Switching to TikTok account "${switchAccountName}"`);
            await driver.pause(2000);
            await switchTikTokAccount(driver, deviceRemote, manifest.device.udid, switchAccountName, accountSwitchCoords);
        }
        await screens.waitFor('home', 'account-verified');
        await openComposer(driver, tiktokCoordinates, screens, musicMode === 'url' ? manifest.musicUrl : undefined);
        await chooseRecentMedia(driver, deviceRemote, manifest.device.udid, manifest.files.length, assetCount, tiktokCoordinates,
            manifest.files.length === 1 && manifest.files[0].mimeType.startsWith('video/'));
        await screens.waitFor('editor', 'video-preview');
        if (musicMode === 'recommended') {
            console.log('Opening Add music and waiting for the first recommendation');
            const { screenSize } = await deviceRemote.getScreenInfo(manifest.device.udid);
            await addRecommendedMusic({
                tap: (x, y, label) => tapCoordinate(driver!, x, y, label),
                pause: (milliseconds) => driver!.pause(milliseconds),
                recommendationReady: async () => musicRecommendationsLoaded(
                    await deviceRemote.getScreenshot(manifest.device.udid),
                ),
            }, screenSize);
            await screens.waitFor('editor', 'music-panel-closed');
        }
        await screens.tapText(/^(下一步|next)$/, 'editor Next', true);
        await screens.waitFor('caption', 'publish-form');
        reachedCaptionScreen = true;
    } catch (error) {
        lastAttemptError = error;
        console.error(`Attempt ${attempt}/${REACH_CAPTION_SCREEN_ATTEMPTS} failed before reaching the caption screen: ${error instanceof Error ? error.message : String(error)}`);
        if (driver) {
            await driver.deleteSession().catch(() => {});
            driver = undefined;
        }
    }
}

if (!reachedCaptionScreen || !driver) {
    throw lastAttemptError instanceof Error
        ? lastAttemptError
        : new Error(`Could not reach the TikTok caption screen after ${REACH_CAPTION_SCREEN_ATTEMPTS} attempts`);
}

try {
    await screens.waitFor('caption', 'before-caption');
    await addCaption(driver, screens, manifest.caption);
    await screens.waitFor('caption', 'before-submit');
    if (prepareOnly) {
        console.log('Prepare-only check completed: video, music, and caption are ready; no Post or Drafts action was taken');
    } else if (manifest.destination === 'publish') {
        await screens.tapText(/^(发布|post)$/, 'Post', true);
        console.log('Post tapped; waiting for TikTok upload');
        // The upload to TikTok continues in the background after this tap —
        // tearing down the session too soon can interrupt it.
        await driver.pause(60_000);
        await screens.waitForSubmission('post-submitted');
        console.log('TikTok post submitted; returned to the main screen without an upload error');
    } else {
        await screens.tapText(/^(草稿|drafts?)$/, 'Drafts', true);
        await driver.pause(2500);
        await screens.waitForSubmission('draft-saved', 20_000);
        console.log('TikTok draft saved; returned to the main screen');
    }
} finally {
    await driver.deleteSession();
}
