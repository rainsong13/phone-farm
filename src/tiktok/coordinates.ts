export interface Point { x: number; y: number }
export interface TikTokCoordinates {
    passcodeKeypad: { columnX: [number, number, number]; rowY: [number, number, number, number] };
    tiktok: {
        profileTab: Point; homeTab: Point; accountSwitcher: Point; create: Point; upload: Point;
        selectMultiple: Point; useLayout: Point;
        picker: { circleX: number; columnStep: number; firstY: number; trayY: number; rowStep: number; cellX: number; cellStep: number; cellY: number };
        pickerNext: Point; editorNext: Point; caption: Point; keyboardBack: Point; draft: Point; finish: Point;
        like: Point; save: Point; swipe: { x: number; startY: number; endY: number; durationMs: number };
    };
}

export const DEVICE_COORDINATES = {
    iphone8: {
        passcodeKeypad: { columnX: [103, 191, 275], rowY: [220, 347, 425, 506] },
        tiktok: {
            profileTab: { x: 338, y: 656 }, homeTab: { x: 38, y: 653 }, accountSwitcher: { x: 185, y: 158 },
            create: { x: 187, y: 640 }, upload: { x: 30, y: 635 }, selectMultiple: { x: 24, y: 618 },
            useLayout: { x: 24, y: 489 },
            picker: { circleX: 106, columnStep: 126, firstY: 482, trayY: 360, rowStep: 125, cellX: 62, cellStep: 125, cellY: 526 },
            pickerNext: { x: 277, y: 617 }, editorNext: { x: 277, y: 637 }, caption: { x: 120, y: 236 },
            keyboardBack: { x: 22, y: 42 }, draft: { x: 98, y: 630 }, finish: { x: 277, y: 630 },
            like: { x: 345, y: 313 }, save: { x: 345, y: 444 }, swipe: { x: 187, startY: 550, endY: 150, durationMs: 450 },
        },
    },
    iphonex: {
        passcodeKeypad: { columnX: [94, 187, 281], rowY: [300, 385, 470, 555] },
        tiktok: {
            profileTab: { x: 338, y: 779 }, homeTab: { x: 38, y: 779 }, accountSwitcher: { x: 187, y: 179 },
            create: { x: 187, y: 778 }, upload: { x: 30, y: 764 }, selectMultiple: { x: 24, y: 746 },
            useLayout: { x: 24, y: 607 },
            picker: { circleX: 106, columnStep: 126, firstY: 597, trayY: 437, rowStep: 125, cellX: 62, cellStep: 125, cellY: 639 },
            pickerNext: { x: 277, y: 749 }, editorNext: { x: 277, y: 777 }, caption: { x: 120, y: 263 },
            keyboardBack: { x: 22, y: 66 }, draft: { x: 98, y: 771 }, finish: { x: 277, y: 771 },
            like: { x: 345, y: 410 }, save: { x: 345, y: 559 }, swipe: { x: 187, startY: 660, endY: 195, durationMs: 450 },
        },
    },
    iphone15pro: {
        passcodeKeypad: { columnX: [83, 196, 309], rowY: [317, 393, 470, 548] },
        tiktok: {
            profileTab: { x: 355, y: 819 }, homeTab: { x: 39, y: 819 }, accountSwitcher: { x: 196, y: 183 },
            create: { x: 196, y: 818 }, upload: { x: 36, y: 801 }, selectMultiple: { x: 26, y: 783 },
            useLayout: { x: 26, y: 640 },
            picker: { circleX: 111, columnStep: 131, firstY: 631, trayY: 471, rowStep: 131, cellX: 65, cellStep: 131, cellY: 673 },
            pickerNext: { x: 292, y: 786 }, editorNext: { x: 292, y: 816 }, caption: { x: 126, y: 272 },
            keyboardBack: { x: 24, y: 72 }, draft: { x: 103, y: 810 }, finish: { x: 291, y: 810 },
            like: { x: 361, y: 435 }, save: { x: 361, y: 588 }, swipe: { x: 196, startY: 690, endY: 210, durationMs: 450 },
        },
    },
} satisfies Record<string, TikTokCoordinates>;

export type CoordinateProfile = keyof typeof DEVICE_COORDINATES;
export function coordinatesForProfile(profile = 'iphone8'): TikTokCoordinates {
    if (!(profile in DEVICE_COORDINATES)) throw new Error(`Unknown TikTok coordinate profile "${profile}"`);
    return DEVICE_COORDINATES[profile as CoordinateProfile];
}
