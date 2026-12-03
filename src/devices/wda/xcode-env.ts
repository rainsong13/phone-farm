import { execFileSync } from 'node:child_process';

export function resolveDeveloperDir(
    env: NodeJS.ProcessEnv = process.env,
    selectedDirectory: () => string = () => execFileSync('/usr/bin/xcode-select', ['-p'], { encoding: 'utf8' }),
): string {
    const explicit = env.XCODE_DEVELOPER_DIR?.trim() || env.DEVELOPER_DIR?.trim();
    if (explicit) return explicit;
    try {
        const directory = selectedDirectory().trim();
        if (directory && directory !== '/Library/Developer/CommandLineTools') return directory;
    } catch {
        // Fall through to actionable guidance below.
    }
    throw new Error('Full Xcode is not selected. Run xcode-select -s /Applications/Xcode.app/Contents/Developer or set XCODE_DEVELOPER_DIR.');
}
