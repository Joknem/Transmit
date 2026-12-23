import path from "node:path";
import type { TransferHistoryItem } from "./ipc.js";

export type ReceiveTarget = { id: string; view: "reveal" | "directory" | "root" };
export type NotifyReceived = (items: TransferHistoryItem[]) => void;

// Keep one notification per sender and destination for a burst of phone uploads.
export function collectPhoneNotices(notify: NotifyReceived) {
    const pending = new Map<string, { items: TransferHistoryItem[]; timer: NodeJS.Timeout }>();
    return (items: TransferHistoryItem[]) => {
        for (const item of items) {
            const key = JSON.stringify([item.targetId, item.destination]);
            const group = pending.get(key);
            if (group) clearTimeout(group.timer);
            const batch = group?.items ?? [];
            batch.push(item);
            const timer = setTimeout(() => {
                pending.delete(key);
                notify(batch);
            }, 600);
            pending.set(key, { items: batch, timer });
        }
    };
}

function displaySize(bytes: number) {
    if (bytes < 1024) return bytes + " B";
    const power = Math.min(4, Math.floor(Math.log2(bytes) / 10));
    return (bytes / 1024 ** power).toFixed(1) + " " + ["B", "KB", "MB", "GB", "TB"][power];
}

function topFolder(item: TransferHistoryItem) {
    if (!item.localFile || !item.destination || item.folderCount) return;
    const parts = path.relative(item.destination, item.localFile).split(path.sep);
    if (parts.length > 1 && parts[0] !== "..") return parts[0];
}

function line(value: string) {
    return value.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
}

export function receiveNotice(items: TransferHistoryItem[]) {
    const first = items[0];
    if (!first) return;
    const root = topFolder(first);
    const oneFolder = root && items.every(item => topFolder(item) === root);
    const target: ReceiveTarget = {
        id: first.id,
        view: oneFolder ? "root" : items.length === 1 ? "reveal" : "directory",
    };
    const folder = oneFolder || (items.length === 1 && first.folderCount);
    const name = oneFolder ? root : items.length === 1
        ? path.basename(first.localFile || first.fileName) : items.length + (items.some(item => item.folderCount) ? " 个项目" : " 个文件");
    const sender = line(first.targetName.replace(/（(局域网直传|手机快传|云端快传)）$/, ""));
    const size = displaySize(items.reduce((total, item) => total + item.totalBytes, 0));
    const action = folder ? "打开文件夹" : items.length === 1 ? "打开所在文件夹" : "打开收件目录";
    return {
        title: "万事屋 · 收到来自 " + sender + " 的" + (folder ? "文件夹" : "文件"),
        body: line(name) + " · " + size + "\n点击" + action,
        target,
    };
}

function escapeXml(value: string) {
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

// Windows may activate a toast after its JS instance is gone. Only reference a
// local history ID, never accept a filesystem path from the activation arguments.
export function receiptToast(notice: NonNullable<ReturnType<typeof receiveNotice>>) {
    const launch = new URLSearchParams({ type: "click", receipt: notice.target.id, view: notice.target.view });
    return '<toast launch="' + escapeXml(launch.toString()) + '"><visual><binding template="ToastGeneric">' +
        '<text>' + escapeXml(notice.title) + '</text><text>' + escapeXml(notice.body) +
        '</text></binding></visual></toast>';
}

export function receiptActivation(args: string): ReceiveTarget | undefined {
    if (args.length > 512) return;
    const query = new URLSearchParams(args);
    const id = query.get("receipt");
    const view = query.get("view");
    if (!id || !/^[a-zA-Z0-9-]{1,180}$/.test(id)) return;
    if (view === "reveal" || view === "directory" || view === "root") return { id, view };
}
