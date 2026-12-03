// Pure sampling and validation helpers for the `autoscroll` task.
//
// The random source is injectable everywhere so the scheduler can use
// Math.random while unit tests get a deterministic sequence. Nothing in this
// module touches WDA, the device registry, or the scheduler.

export const AUTOSCROLL_BASE_INTERVAL_MS = 5_000;
export const AUTOSCROLL_INTERVAL_JITTER_MS = 2_000;
export const AUTOSCROLL_MIN_INTERVAL_MS = 3_000;
export const AUTOSCROLL_MAX_INTERVAL_MS = 7_000;
export const AUTOSCROLL_INTERVAL_STEP_MS = 10;

export const AUTOSCROLL_X_JITTER_RATIO = 0.08;
export const AUTOSCROLL_X_DRIFT_RATIO = 0.02;
export const AUTOSCROLL_Y_JITTER_RATIO = 0.01;
export const AUTOSCROLL_X_MIN_RATIO = 0.40;
export const AUTOSCROLL_X_MAX_RATIO = 0.60;
export const AUTOSCROLL_Y_START_MAX_RATIO = 0.90;
export const AUTOSCROLL_Y_END_MIN_RATIO = 0.15;
export const AUTOSCROLL_MIN_VERTICAL_DISTANCE_RATIO = 0.40;

export const AUTOSCROLL_SWIPE_MIN_DURATION_MS = 300;
export const AUTOSCROLL_SWIPE_MAX_DURATION_MS = 520;

export const AUTOSCROLL_MIN_DURATION_MINUTES = 1;
export const AUTOSCROLL_MAX_DURATION_MINUTES = 180;

/** A `() => number` source returning values in [0, 1), same contract as Math.random. */
export type RandomSource = () => number;

/** The swipe vector from a device coordinate profile, already calibration-adjusted. */
export interface AutoscrollSwipeCalibration {
    x: number;
    startY: number;
    endY: number;
}

export interface AutoscrollScreenSize {
    width: number;
    height: number;
}

export interface AutoscrollSwipePath {
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    durationMs: number;
}

export interface AutoscrollWaitPlan {
    /** When the next swipe should start, measured from the previous swipe's start. */
    nextSwipeAt: number;
    /** How long to wait before it (0 when already late — never catch up with extra swipes). */
    waitMs: number;
    /** True when the deadline arrives before another swipe could start. */
    deadlineReached: boolean;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function uniform(random: RandomSource, min: number, max: number): number {
    return min + (max - min) * random();
}

/** `durationMinutes` must be an integer in 1–180; throws otherwise. */
export function validateDurationMinutes(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value)
        || value < AUTOSCROLL_MIN_DURATION_MINUTES || value > AUTOSCROLL_MAX_DURATION_MINUTES) {
        throw new Error('durationMinutes must be an integer between 1 and 180');
    }
    return value;
}

/**
 * Sample the start-to-start gap between two swipes:
 * clamp(5000 + U(-2000, 2000), 3000, 7000), rounded to 10 ms.
 */
export function sampleSwipeIntervalMs(random: RandomSource = Math.random): number {
    const raw = AUTOSCROLL_BASE_INTERVAL_MS + uniform(random, -AUTOSCROLL_INTERVAL_JITTER_MS, AUTOSCROLL_INTERVAL_JITTER_MS);
    const rounded = Math.round(raw / AUTOSCROLL_INTERVAL_STEP_MS) * AUTOSCROLL_INTERVAL_STEP_MS;
    return clamp(rounded, AUTOSCROLL_MIN_INTERVAL_MS, AUTOSCROLL_MAX_INTERVAL_MS);
}

/**
 * Build one upward swipe from the calibrated profile vector.
 *
 * - X starts near `profile.swipe.x` (±8% width) and drifts by at most ±2% width.
 * - Y starts/ends near the calibrated Y values with a ±1% height jitter.
 * - The result always stays inside the safe touch bands and keeps the vertical
 *   distance that actually turns the TikTok feed page.
 */
export function sampleSwipePath(
    calibration: AutoscrollSwipeCalibration,
    screen: AutoscrollScreenSize,
    random: RandomSource = Math.random,
): AutoscrollSwipePath {
    const { width, height } = screen;
    if (!(width > 0) || !(height > 0)) throw new Error('Screen size must be positive');

    // X: integer points keep the logs readable. `floor` on the drift limit
    // guarantees |xEnd - xStart| <= 2% of the width even after rounding.
    const minX = Math.ceil(AUTOSCROLL_X_MIN_RATIO * width);
    const maxX = Math.floor(AUTOSCROLL_X_MAX_RATIO * width);
    const maxDrift = Math.max(0, Math.floor(AUTOSCROLL_X_DRIFT_RATIO * width));
    const rawX = calibration.x + uniform(random, -AUTOSCROLL_X_JITTER_RATIO * width, AUTOSCROLL_X_JITTER_RATIO * width);
    const xStart = clamp(Math.round(rawX), minX, maxX);
    const drift = clamp(Math.round(uniform(random, -AUTOSCROLL_X_DRIFT_RATIO * width, AUTOSCROLL_X_DRIFT_RATIO * width)), -maxDrift, maxDrift);
    const xEnd = clamp(xStart + drift, Math.max(minX, xStart - maxDrift), Math.min(maxX, xStart + maxDrift));

    // Y: keep the calibrated distance; the safety clamps only kick in for a
    // profile whose calibrated points sit in the unsafe bands.
    const minEndY = Math.ceil(AUTOSCROLL_Y_END_MIN_RATIO * height);
    const maxStartY = Math.ceil(AUTOSCROLL_Y_START_MAX_RATIO * height) - 1;
    const minVerticalDistance = Math.ceil(AUTOSCROLL_MIN_VERTICAL_DISTANCE_RATIO * height);
    const minStartY = minEndY + minVerticalDistance + 1;
    if (maxStartY < minStartY) {
        throw new Error(`Screen is too small (${width}x${height}) for the autoscroll swipe constraints`);
    }

    const startJitter = uniform(random, -AUTOSCROLL_Y_JITTER_RATIO * height, AUTOSCROLL_Y_JITTER_RATIO * height);
    const jitteredStartY = clamp(
        Math.round(calibration.startY + startJitter),
        Math.ceil(calibration.startY - AUTOSCROLL_Y_JITTER_RATIO * height),
        Math.floor(calibration.startY + AUTOSCROLL_Y_JITTER_RATIO * height),
    );
    const yStart = clamp(jitteredStartY, minStartY, maxStartY);

    const endJitter = uniform(random, -AUTOSCROLL_Y_JITTER_RATIO * height, AUTOSCROLL_Y_JITTER_RATIO * height);
    const jitteredEndY = clamp(
        Math.round(calibration.endY + endJitter),
        Math.ceil(calibration.endY - AUTOSCROLL_Y_JITTER_RATIO * height),
        Math.floor(calibration.endY + AUTOSCROLL_Y_JITTER_RATIO * height),
    );
    const yEnd = clamp(jitteredEndY, minEndY, yStart - minVerticalDistance - 1);

    const durationMs = Math.round(uniform(random, AUTOSCROLL_SWIPE_MIN_DURATION_MS, AUTOSCROLL_SWIPE_MAX_DURATION_MS));

    return { startX: xStart, startY: yStart, endX: xEnd, endY: yEnd, durationMs };
}

/**
 * Plan the next start-to-start wait. Returning `deadlineReached` without a
 * swipe is what stops the loop at the deadline; a late loop gets `waitMs = 0`
 * and performs at most one swipe, never a burst of catch-up swipes.
 */
export function planSwipeWait(
    previousSwipeStartedAt: number,
    intervalMs: number,
    now: number,
    deadline: number,
): AutoscrollWaitPlan {
    const nextSwipeAt = previousSwipeStartedAt + intervalMs;
    const deadlineReached = now >= deadline || nextSwipeAt >= deadline;
    const waitMs = Math.max(0, Math.min(nextSwipeAt, deadline) - now);
    return { nextSwipeAt, waitMs, deadlineReached };
}

export interface AutoscrollProgress {
    /** Highest `AUTOSCROLL swipe #N` seen; 0 when no swipe has been logged yet. */
    swipeCount: number;
    /** ISO timestamp from the latest `AUTOSCROLL wait ... nextSwipeAt=...` line, when parseable. */
    nextSwipeAt?: string;
}

/**
 * Parse the structured autoscroll log lines the UI polls for progress.
 * Malformed values are ignored rather than throwing — a log line is
 * diagnostic data, not a control input.
 */
export function parseAutoscrollProgress(logs: readonly string[]): AutoscrollProgress {
    let swipeCount = 0;
    let nextSwipeAt: string | undefined;
    for (const line of logs) {
        const swipe = /AUTOSCROLL swipe #(\d+)\b/.exec(line);
        if (swipe) {
            const value = Number(swipe[1]);
            if (Number.isSafeInteger(value) && value > swipeCount) swipeCount = value;
        }
        const wait = /AUTOSCROLL wait interval=\S+ nextSwipeAt=(\S+)/.exec(line);
        if (wait) {
            const timestamp = Date.parse(wait[1]);
            if (Number.isFinite(timestamp)) nextSwipeAt = new Date(timestamp).toISOString();
        }
    }
    return { swipeCount, ...(nextSwipeAt ? { nextSwipeAt } : {}) };
}
