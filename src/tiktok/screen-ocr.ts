import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { resolveDeveloperDir } from '../devices/wda/xcode-env.js';
import type { OcrWord } from './ocr.js';

let executable: Promise<string> | undefined;

async function prepareRecognizer(): Promise<string> {
    const source = fileURLToPath(new URL('./vision-ocr.swift', import.meta.url));
    const hash = createHash('sha256').update(await readFile(source)).digest('hex').slice(0, 16);
    const directory = path.resolve('.wda');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const binary = path.join(directory, `screen-ocr-${hash}`);
    try { await access(binary); return binary; } catch { /* compile once per source version */ }
    const temporary = `${binary}-${process.pid}`;
    await promisify(execFile)('xcrun', ['swiftc', '-O', source, '-o', temporary], {
        env: { ...process.env, DEVELOPER_DIR: resolveDeveloperDir() }, timeout: 60_000,
    });
    await rename(temporary, binary);
    return binary;
}

/** Apple Vision recognizes both the Chinese TikTok UI and small duration labels. */
export async function recognizeScreenWords(screenshot: Buffer): Promise<OcrWord[]> {
    const binary = await (executable ??= prepareRecognizer());
    return new Promise((resolve, reject) => {
        const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'] });
        const output: Buffer[] = [];
        const errors: Buffer[] = [];
        const timer = setTimeout(() => { child.kill(); reject(new Error('Screen text recognition timed out')); }, 10_000);
        child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
        child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
        child.once('error', (error) => { clearTimeout(timer); reject(error); });
        child.once('close', (code) => {
            clearTimeout(timer);
            if (code !== 0) return reject(new Error(`Screen text recognition failed: ${Buffer.concat(errors).toString().slice(0, 1000)}`));
            try { resolve(JSON.parse(Buffer.concat(output).toString()) as OcrWord[]); } catch (error) { reject(error); }
        });
        child.stdin.on('error', () => {});
        child.stdin.end(screenshot);
    });
}
