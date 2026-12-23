import type { Rectangle } from "electron";

export type Remembered = { full?: Rectangle; quick: Record<string, Rectangle> };
export function decodeLayout(raw: string): Remembered {
    const result: Remembered = { quick: {} };
    const valid = (r: Rectangle) => r && [r.x, r.y, r.width, r.height].every(Number.isSafeInteger)
        && r.width > 0 && r.height > 0;
    try {
        const data = JSON.parse(raw);
        if (valid(data?.full)) result.full = data.full;
        for (const id of Object.keys(data?.quick ?? {}).slice(-24)) {
            if (/^-?\d+$/.test(id) && valid(data.quick[id])) result.quick[id] = data.quick[id];
        }
    } catch {
        // A corrupt preference must not block opening the main window.
    }
    return result;
}

export function fitWindow(area: Rectangle, saved: Rectangle | undefined, width: number, height: number): Rectangle {
    const w = Math.min(area.width, width);
    const h = Math.min(area.height, height);
    const x = saved?.x ?? Math.round(area.x + (area.width - w) / 2);
    const y = saved?.y ?? Math.round(area.y + (area.height - h) / 2);
    return {
        x: Math.max(area.x, Math.min(x, area.x + area.width - w)),
        y: Math.max(area.y, Math.min(y, area.y + area.height - h)),
        width: w, height: h,
    };
}

export function quickHeight(rows: number, extra: number, modal: boolean) {
    const content = rows ? 311 + Math.min(5, rows) * 46 : 304;
    return Math.max(modal ? 450 : 0, content + Math.min(64, extra));
}
