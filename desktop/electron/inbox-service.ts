import { app, dialog, ipcMain, type BrowserWindow } from "electron";
import path from "node:path";
import fs from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { readDurableJson, writeDurableJson, type DurableJsonOptions } from "./durable-json.js";
import { normalizeLocation, readInbox, stableFiles, type ObservedFile } from "./inbox-files.js";
import { clearTransferHistory, reconcileInbox } from "./transfer-history.js";
import { AsyncMutex } from "./transfer-scheduler.js";
import type { InboxReport } from "./ipc.js";

function options(): DurableJsonOptions<string> {
    return {
        primaryPath: path.join(app.getPath("userData"), "inbox-watch.json"),
        label: "收件目录", createDefault: () => "",
        decode(value) {
            return typeof value === "string" && (!value || path.isAbsolute(value)) ? { value } : null;
        },
    };
}

export function registerInbox(stopping: () => boolean) {
    const lock = new AsyncMutex();
    let previous: ObservedFile[] = [];
    let folder: string | undefined;
    let window: BrowserWindow | undefined;
    let lastError = "";
    let settled = false;
    const configured = async () => folder ??= await readDurableJson(options());

    async function scan(manual: boolean): Promise<InboxReport> {
        const root = await configured();
        if (!root || stopping()) return { folder: root };
        try {
            if (manual || !settled && !previous.length) {
                previous = (await readInbox(root, stopping)).files;
                await delay(2200);
            }
            const { files, skipped } = await readInbox(root, stopping);
            if (stopping()) return { folder: root };
            const stable = stableFiles(previous, files);
            const unchanged = settled && files.length === previous.length && stable.length === files.length;
            const result = unchanged && !manual ? { added: 0, moved: 0, updated: 0 } : await reconcileInbox(stable);
            settled = files.length === stable.length;
            const current = new Set(files.map(file => file.path));
            const changed = previous.some(file => !current.has(file.path));
            previous = files;
            lastError = skipped ? "部分目录或文件暂时不可读" : "";
            if ((result.added || result.moved || result.updated || changed) && window && !window.isDestroyed())
                window.webContents.send("history:changed");
            return { folder: root, ...result, skipped: skipped + files.length - stable.length, error: lastError };
        } catch {
            previous = [];
            settled = false;
            lastError = "未完成扫描，请检查收件目录和权限";
            return { folder: root, error: lastError };
        }
    }

    ipcMain.handle("history:inbox", async (_event, action: unknown): Promise<InboxReport> => {
        if (stopping()) throw new Error("应用正在退出");
        if (action === "status") return { folder: await configured(), error: lastError };
        if (action === "scan") return lock.runExclusive(() => scan(true));
        if (action !== "choose" && action !== "stop") throw new Error("无效操作");
        let next = "";
        if (action === "choose") {
            const result = await dialog.showOpenDialog({
                title: "选择专用收件目录（含子目录）", properties: ["openDirectory", "createDirectory"],
            });
            if (result.canceled || !result.filePaths[0]) return { folder: await configured() };
            next = await fs.realpath(result.filePaths[0]);
            const data = normalizeLocation(app.getPath("userData"));
            const root = normalizeLocation(next);
            if (root === path.parse(root).root || root === normalizeLocation(app.getPath("home")) ||
                root === data || root.startsWith(data + path.sep) || data.startsWith(root + path.sep))
                return { folder: await configured(), error: "请选择专用收件目录" };
        }
        return lock.runExclusive(async () => {
            await writeDurableJson(options(), next);
            folder = next;
            previous = [];
            settled = false;
            lastError = "";
            return scan(true);
        });
    });
    return {
        clear: () => lock.runExclusive(async () => {
            const root = await configured();
            const files = root ? await readInbox(root, stopping).then(r => r.files, () => previous) : [];
            await clearTransferHistory(files);
        }),
        start(view: BrowserWindow) {
            window = view;
            let timer: NodeJS.Timeout;
            async function poll() {
                if (stopping() || view.isDestroyed()) return;
                try { await lock.runExclusive(() => scan(false)); }
                catch { lastError = "无法读取收件目录设置"; }
                if (!stopping() && !view.isDestroyed()) timer = setTimeout(poll, 12000);
            }
            timer = setTimeout(poll, 750);
            view.once("closed", () => clearTimeout(timer));
        },
    };
}
