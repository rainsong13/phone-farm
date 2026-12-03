import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { OcrWord } from './ocr.js';
import { recognizeScreenWords } from './screen-ocr.js';

export type PostScreen = 'camera' | 'picker' | 'editor' | 'caption' | 'caption-keyboard' | 'home' | 'unknown';

function text(word: OcrWord): string {
    return word.text.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

export function classifyPostScreen(words: OcrWord[], pixelHeight: number): PostScreen {
    const bottom = words.filter((word) => word.y + word.height / 2 > pixelHeight * 0.8);
    const has = (values: OcrWord[], pattern: RegExp) => values.some((word) => pattern.test(text(word)))
        || pattern.test(values.map(text).join(''));
    if (has(bottom, /^(草稿|drafts?)$/) && has(bottom, /^(发布|post)$/)) return 'caption';
    if (has(words, /编辑封面|editcover/) && has(words.filter((word) => word.y < pixelHeight * 0.12), /^(发布|post)$/)) return 'caption-keyboard';
    if (has(words, /最近项目|recents|相机胶卷|cameraroll/) && has(bottom, /多选|selectmultiple/)) return 'picker';
    if (has(bottom, /^(下一步|next)$/)) return 'editor';
    if (has(bottom, /^(相机|camera)$/) && has(words, /添加音乐|addmusic|addsound|15秒|15s/)) return 'camera';
    if (has(bottom, /^(首页|home)$/) && has(bottom, /^(收件箱|inbox|我|profile)$/)) return 'home';
    return 'unknown';
}

export function postUploadError(words: OcrWord[]): string | undefined {
    return words.map(text).join('').match(/上传失败|发布失败|无法发布|无法上传|uploadfailed|couldntupload|couldnotupload|couldntpost|couldnotpost/)?.[0];
}

export function postUploadInProgress(words: OcrWord[], pixelHeight: number): boolean {
    return words.some((word) => word.y > pixelHeight * 0.1
        && (/上传中|正在上传|发布中|正在发布|uploading|posting/.test(text(word)) || /^\d{1,3}%$/.test(word.text.trim())));
}

export interface PostScreenControls {
    screenshot(): Promise<Buffer>;
    pause(milliseconds: number): Promise<void>;
    tap(x: number, y: number, label: string): Promise<void>;
}

export class PostScreenNavigator {
    private sequence = 0;
    constructor(
        private readonly controls: PostScreenControls,
        private readonly screen: { width: number; height: number; scale: number },
        private readonly directory: string,
        private readonly recognize: (image: Buffer) => Promise<OcrWord[]> = recognizeScreenWords,
    ) {}

    async read() {
        const screenshot = await this.controls.screenshot();
        const words = await this.recognize(screenshot);
        return { screenshot, words, stage: classifyPostScreen(words, this.screen.height * this.screen.scale) };
    }

    private async save(label: string, snapshot: Awaited<ReturnType<PostScreenNavigator['read']>>) {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        const base = path.join(this.directory, `${String(++this.sequence).padStart(2, '0')}-${label}`);
        await writeFile(`${base}.png`, snapshot.screenshot);
        await writeFile(`${base}.json`, JSON.stringify({ stage: snapshot.stage, words: snapshot.words }, null, 2));
        console.log(`[post-screen] ${label}: ${snapshot.stage}; screenshot=${base}.png`);
    }

    async waitFor(stage: Exclude<PostScreen, 'unknown'>, label: string, timeoutMs = 15_000) {
        const deadline = Date.now() + timeoutMs;
        let snapshot;
        do {
            snapshot = await this.read();
            if (snapshot.stage === stage) {
                await this.save(label, snapshot);
                return snapshot;
            }
            await this.controls.pause(700);
        } while (Date.now() < deadline);
        await this.save(`${label}-failed`, snapshot);
        throw new Error(`Expected ${stage} screen at ${label}, found ${snapshot.stage}; inspect ${this.directory}`);
    }

    async tapText(pattern: RegExp, label: string, bottomOnly = false): Promise<void> {
        const snapshot = await this.read();
        const eligible = snapshot.words.filter((word) => !bottomOnly || word.y > this.screen.height * this.screen.scale * 0.8);
        let target: OcrWord | undefined;
        for (let start = 0; start < eligible.length && !target; start += 1) {
            const line: OcrWord[] = [];
            for (const word of eligible.slice(start, start + 4)) {
                if (Math.abs(word.y - eligible[start].y) > Math.max(word.height, eligible[start].height)) break;
                line.push(word);
                if (!pattern.test(line.map(text).join(''))) continue;
                const x = Math.min(...line.map((word) => word.x));
                const y = Math.min(...line.map((word) => word.y));
                target = { text: label, x, y,
                    width: Math.max(...line.map((word) => word.x + word.width)) - x,
                    height: Math.max(...line.map((word) => word.y + word.height)) - y, confidence: 100 };
                break;
            }
        }
        if (!target) {
            await this.save(`${label.replace(/[^a-z0-9]/gi, '-')}-missing`, snapshot);
            throw new Error(`Cannot find ${label} on the ${snapshot.stage} screen`);
        }
        await this.controls.tap(
            Math.round((target.x + target.width / 2) / this.screen.scale),
            Math.round((target.y + target.height / 2) / this.screen.scale), label,
        );
    }

    async fillCaption(caption: string, typeCaption: (caption: string) => Promise<void>): Promise<void> {
        await this.tapText(/添加描述|adddescription|writeacaption|describeyourpost/, 'caption field');
        await typeCaption(caption);
        await this.controls.pause(500);
        const snapshot = await this.read();
        if (snapshot.stage === 'caption-keyboard') {
            // The dimmed area below the description dismisses TikTok's
            // keyboard without using Back or tapping the top-right Post.
            await this.controls.tap(Math.round(this.screen.width / 2), Math.round(this.screen.height * 0.53), 'dismiss caption keyboard');
        }
        await this.waitFor('caption', 'caption-entered');
    }

    async waitForSubmission(label: string, timeoutMs = 90_000): Promise<void> {
        const deadline = Date.now() + timeoutMs;
        let snapshot;
        let stable = 0;
        do {
            snapshot = await this.read();
            const error = postUploadError(snapshot.words);
            if (error) {
                await this.save(`${label}-failed`, snapshot);
                throw new Error(`TikTok reported an upload error: ${error}`);
            }
            stable = snapshot.stage === 'home' && !postUploadInProgress(snapshot.words, this.screen.height * this.screen.scale)
                ? stable + 1 : 0;
            if (stable >= 2) {
                await this.save(label, snapshot);
                return;
            }
            await this.controls.pause(1500);
        } while (Date.now() < deadline);
        await this.save(`${label}-unconfirmed`, snapshot);
        throw new Error(`TikTok did not return to its main screen after submission; upload is unconfirmed. Inspect ${this.directory}`);
    }
}
