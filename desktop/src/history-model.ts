import type { PeerDeliveryStatus, TransferHistoryItem } from "../electron/ipc";
import { relayStatus } from "./transfer-home";

export type Entry = TransferHistoryItem;
export const fromScan = (item: Entry) => item.taskId.startsWith("scan-");
export const photo = /\.(?:avif|png|jpe?g|bmp|webp|gif|heic|tiff?|cr[23]|dng|nef|arw|raf)$/i;
export function fileKind(entry: Entry) {
    if (entry.folderCount) return "文件夹";
    if (photo.test(entry.fileName)) return "图片";
    if (/\.(mov|mp4|mkv|webm|avi|m4v)$/i.test(entry.fileName)) return "视频";
    if (/\.(zip|7z|gz|rar|tar)$/i.test(entry.fileName)) return "压缩包";
    if (/\.(docx?|pptx?|xlsx?|pdf|txt|md|csv)$/i.test(entry.fileName)) return "文档";
    return "其他";
}

export function deviceKey(entry: Entry) {
    return entry.targetId.replace(/^phone-([a-f0-9-]{36})$/i, "phone:$1");
}

export function day(value: string) {
    const date = new Date(value);
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, "0")).join("-");
}

export function entryState(entry: Entry, deliveries: PeerDeliveryStatus[]) {
    if (fromScan(entry)) return "已补录";
    if (entry.status === "canceled") return "已取消";
    if (entry.status === "failed") return "失败";
    if (entry.direction === "receive") return "已接收";
    return relayStatus(entry, deliveries) ?? "已发送";
}

export function groupHistory(entries: Entry[], deliveries: PeerDeliveryStatus[]) {
    const buckets = new Map<string, Entry[]>();
    const result: Entry[][] = [];
    const order = new Map(entries.map((item, index) => [item.id, index]));
    for (const item of entries) {
        if (item.status !== "complete" || item.folderCount) {
            result.push([item]);
            continue;
        }
        const key = JSON.stringify([day(item.finishedAt), item.direction, item.targetId,
            item.destination, entryState(item, deliveries)]);
        let group = buckets.get(key);
        const last = group?.[group.length - 1];
        // Directory discoveries are grouped by folder and local day. Actual transfers
        // use short windows so unrelated sessions with one device stay separate.
        if (!group || !last || (!fromScan(item) &&
            Date.parse(last.finishedAt) - Date.parse(item.finishedAt) > 5 * 60_000)) {
            group = [];
            result.push(group);
            buckets.set(key, group);
        }
        group.push(item);
    }
    return result.flatMap(group => group.length < 3 ? group.map(item => [item]) : [group])
        .sort((a, b) => order.get(a[0].id)! - order.get(b[0].id)!);
}

export function groupName(items: Entry[]) {
    if (items.length === 1) return items[0].fileName;
    const name = items[0].destination?.split(/[\\/]/).filter(Boolean).pop();
    const kinds = new Set(items.map(fileKind));
    const title = fromScan(items[0]) && name ? name : kinds.size === 1 ? fileKind(items[0]) : "文件";
    return title + " · " + items.length + " 项";
}

export function batchSummary(items: Entry[]) {
    const types = new Map<string, number>();
    for (const item of items) {
        const ext = /\.([a-z0-9]{1,8})$/i.exec(item.fileName)?.[1].toUpperCase() ?? "其他";
        types.set(ext, (types.get(ext) ?? 0) + 1);
    }
    const time = (value: string) => new Date(value).toLocaleTimeString("zh-CN", {
        hour: "2-digit", minute: "2-digit", hour12: false,
    });
    const first = time(items.reduce((start, item) => item.startedAt < start ? item.startedAt : start, items[0].startedAt));
    const last = time(items[0].finishedAt);
    const labels = [...types].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([type, count]) => count + " " + type);
    if (types.size > labels.length) labels.push("…");
    return [first === last ? first : first + "–" + last, ...labels].join(" · ");
}
