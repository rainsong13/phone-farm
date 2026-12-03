import sharp from 'sharp';

import type { Point } from './coordinates.js';
import type { OcrWord } from './ocr.js';
import { recognizeScreenWords } from './screen-ocr.js';

interface PickerViewport {
    width: number;
    height: number;
    scale: number;
    bottom: number;
}

interface PickerControls {
    screenshot(): Promise<Buffer>;
    swipe(start: Point, end: Point): Promise<void>;
    tap(point: Point): Promise<void>;
    pause(milliseconds: number): Promise<void>;
}

const VIDEO_DURATION = /\d{1,3}[:：][0-5]\d(?:[:：][0-5]\d)?/;

// Use the visible video-duration labels, rather than the total number of
// Photos assets: TikTok may filter/reorder that collection and its last row
// may contain only one or two items. The duration itself is inside the tile.
export function lastVideoTarget(words: OcrWord[], viewport: PickerViewport): Point {
    const candidates = words.filter((word) => {
        const y = (word.y + word.height / 2) / viewport.scale;
        const x = (word.x + word.width / 2) / viewport.scale;
        return VIDEO_DURATION.test(word.text)
            && y > viewport.height * 0.17 && y < viewport.bottom
            && x > 0 && x < viewport.width;
    });
    if (!candidates.length) throw new Error('No video duration found at the bottom of the media picker; refusing to select an unknown item');
    const lastRowY = Math.max(...candidates.map((word) => word.y + word.height / 2));
    const last = candidates.filter((word) => Math.abs(word.y + word.height / 2 - lastRowY) < 12 * viewport.scale)
        .sort((a, b) => b.x - a.x)[0];
    return {
        x: Math.round((last.x + last.width / 2) / viewport.scale),
        y: Math.round((last.y + last.height / 2) / viewport.scale),
    };
}

// Vision reads the actual labels, including small white text on thumbnails.
// Tesseract's strip crops missed readable durations on this device.
export async function bottomVideoTarget(screenshot: Buffer, viewport: PickerViewport): Promise<Point> {
    return lastVideoTarget(await recognizeScreenWords(screenshot), viewport);
}

async function pickerFingerprint(screenshot: Buffer, viewport: PickerViewport): Promise<Buffer> {
    const { width, height } = await sharp(screenshot).metadata();
    const top = Math.round(viewport.height * 0.17 * viewport.scale);
    const bottom = Math.min(height!, Math.round(viewport.bottom * viewport.scale));
    // Exclude the status-bar clock, selection controls, and upload button.
    return sharp(screenshot).extract({ left: 0, top, width: width!, height: bottom - top })
        .resize(64, 64, { fit: 'fill' }).greyscale().raw().toBuffer();
}

export async function scrollToPickerBottom(controls: PickerControls, viewport: PickerViewport): Promise<Buffer> {
    let screenshot = await controls.screenshot();
    let previous = await pickerFingerprint(screenshot, viewport);
    let stableSwipes = 0;
    for (let attempt = 1; attempt <= 60; attempt += 1) {
        await controls.swipe(
            { x: Math.round(viewport.width / 2), y: Math.round(viewport.bottom - 40) },
            { x: Math.round(viewport.width / 2), y: Math.round(viewport.height * 0.17 + 45) },
        );
        await controls.pause(650);
        screenshot = await controls.screenshot();
        const current = await pickerFingerprint(screenshot, viewport);
        const difference = current.reduce((sum, value, index) => sum + Math.abs(value - previous[index]), 0) / current.length;
        stableSwipes = difference <= 1.5 ? stableSwipes + 1 : 0;
        previous = current;
        if (stableSwipes >= 2) {
            console.log(`Media picker bottom confirmed after ${attempt} upward swipes`);
            return screenshot;
        }
    }
    throw new Error('Could not reach the media picker bottom after 60 swipes; no video was selected');
}

export async function selectLatestVideo(controls: PickerControls, viewport: PickerViewport): Promise<void> {
    const screenshot = await scrollToPickerBottom(controls, viewport);
    const target = await bottomVideoTarget(screenshot, viewport);
    console.log(`Selecting the last video at the media picker bottom (${target.x}, ${target.y})`);
    await controls.tap(target);
}
