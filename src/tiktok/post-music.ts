import sharp from 'sharp';

export type PostMusicMode = 'recommended' | 'original' | 'url';

interface MusicControls {
    tap(x: number, y: number, label: string): Promise<void>;
    pause(milliseconds: number): Promise<void>;
    recommendationReady?(): Promise<boolean>;
}

export async function musicRecommendationsLoaded(screenshot: Buffer): Promise<boolean> {
    const { width, height } = await sharp(screenshot).metadata();
    // Loading placeholders are pale grey. Loaded recommendation titles have
    // dark text; exclude the tab bar and the persistent audio toolbar.
    const { data } = await sharp(screenshot).extract({
        left: Math.round(width! * 0.2), top: Math.round(height! * 0.6),
        width: Math.round(width! * 0.7), height: Math.round(height! * 0.29),
    }).greyscale().raw().toBuffer({ resolveWithObject: true });
    return data.filter((value) => value < 100).length / data.length > 0.002;
}

export async function addRecommendedMusic(
    controls: MusicControls,
    screen: { width: number; height: number },
): Promise<void> {
    const centerX = Math.round(screen.width / 2);
    await controls.tap(centerX, Math.round(screen.height * 0.055), 'Add music');
    // TikTok selects the first recommendation after this panel loads.
    await controls.pause(4000);
    if (controls.recommendationReady) {
        let ready = await controls.recommendationReady();
        for (let attempt = 0; !ready && attempt < 16; attempt += 1) {
            await controls.pause(1000);
            ready = await controls.recommendationReady();
        }
        if (!ready) throw new Error('Music recommendations did not load within 20 seconds; no default track could be selected');
        await controls.pause(1000);
    }
    await controls.tap(centerX, Math.round(screen.height * 0.27), 'upper preview to close music panel');
    await controls.pause(800);
}

