import fs from "node:fs/promises";
import path from "node:path";
import { normalizeLocation, observe } from "./inbox-files.js";
import { canOpenDownload, type OpenLocalPathResponse, type TransferHistoryItem } from "./ipc.js";
import type { ReceiveTarget } from "./receive-notice.js";

export function isPathStrictlyWithin(base: string, candidate: string) {
    if (!path.isAbsolute(base) || !path.isAbsolute(candidate)) return false;
    const relative = path.relative(normalizeLocation(base), normalizeLocation(candidate));
    return relative.length > 0 && relative !== ".." && !relative.startsWith(".." + path.sep) &&
        !path.isAbsolute(relative);
}

type FileBrowser = {
    openPath: (path: string) => Promise<string>;
    showItemInFolder: (path: string) => void;
};

// Both history and notification actions resolve the current database record.
// Only an explicit "open" action in the history UI may launch a file.
export async function accessDownload(
    record: { item: TransferHistoryItem; key?: string | null } | undefined,
    action: ReceiveTarget["view"] | "open",
    browser: FileBrowser,
): Promise<OpenLocalPathResponse> {
    const entry = record?.item;
    if (entry?.direction !== "receive" || entry.status !== "complete" ||
        !entry.destination || !path.isAbsolute(entry.destination)) return { ok: false };

    async function openPath(location: string) {
        const message = await browser.openPath(location);
        return message ? { ok: false, message } : { ok: true };
    }

    try {
        const base = await fs.realpath(entry.destination);
        if (!(await fs.stat(base)).isDirectory()) return { ok: false };
        // Older history records only have the containing directory.
        if (!entry.localFile) return action === "open" ? { ok: false } : await openPath(base);
        if (!path.isAbsolute(entry.localFile)) return { ok: false };
        const file = await fs.realpath(entry.localFile);
        if (!isPathStrictlyWithin(base, file) || (await fs.lstat(entry.localFile)).isSymbolicLink())
            return { ok: false };
        const attrs = await fs.stat(file);
        if (entry.folderCount) {
            if (action === "open" || !attrs.isDirectory()) return { ok: false };
            return await openPath(action === "directory" ? base : file);
        }
        if (!attrs.isFile() || (record?.key && (await observe(file))?.key !== record.key))
            return { ok: false };
        if (action === "directory") return await openPath(base);
        if (action === "root") {
            // SFTP expands folders to individual history rows. Use the final
            // on-disk name even when a conflict caused the folder to be renamed.
            const parts = path.relative(base, file).split(path.sep);
            if (parts.length < 2) return { ok: false };
            const root = path.join(base, parts[0]);
            if (!(await fs.lstat(root)).isDirectory()) return { ok: false };
            return await openPath(root);
        }
        if (action === "open") {
            if (!canOpenDownload(file)) return { ok: false, message: "请在所在文件夹中确认后打开此类型的文件" };
            return await openPath(file);
        }
        browser.showItemInFolder(file);
        return { ok: true };
    } catch {
        return { ok: false, message: "文件已移动、删除或暂时无法访问" };
    }
}
