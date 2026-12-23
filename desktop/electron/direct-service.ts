import type { NotifyReceived } from "./receive-notice.js";
import { app, dialog, ipcMain, type BrowserWindow } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import { collectDirectReceipts, prepareDirectInbox } from "./direct-inbox.js";
import { readDeviceConfig } from "./device-config.js";
import { readDurableJson, writeDurableJson, type DurableJsonOptions } from "./durable-json.js";
import type { DirectInboxSource, DirectInboxStatus } from "./ipc.js";
import { getPeerSettings } from "./peer-relay.js";
import { recordDirectHistory } from "./transfer-history.js";
import { AsyncMutex } from "./transfer-scheduler.js";

type DirectSettings = { peerId: string; inbox: string };

function options(): DurableJsonOptions<DirectSettings[]> {
    return {
        primaryPath: path.join(app.getPath("userData"), "direct.json"),
        label: "直传收件设置",
        createDefault: () => [],
        decode(value) {
            // 旧版只存一台设备，直到用户再次保存时才改写为列表。
            const entries = value === null ? [] : Array.isArray(value) ? value : [value];
            const sources: DirectSettings[] = [];
            for (const entry of entries) {
                if (typeof entry?.peerId !== "string" || !entry.peerId ||
                    typeof entry.inbox !== "string" || !path.isAbsolute(entry.inbox) ||
                    sources.some((item) => item.peerId === entry.peerId)) return null;
                sources.push({ peerId: entry.peerId, inbox: entry.inbox });
            }
            return { value: sources };
        },
    };
}

const duplicateDirectory = "不同设备需要使用各自的收件目录";

async function resolveSources(custom: DirectSettings[]) {
    const sources: DirectInboxSource[] = custom.map((item) => ({ ...item, custom: true }));
    const pair = await getPeerSettings();
    if (pair && !custom.some((item) => item.peerId === pair.peerId)) {
        sources.push({ peerId: pair.peerId, inbox: pair.inbox, custom: false });
    }

    // 回执不带发送者身份。配对目录变化或链接指向同一目录时，不猜测来源。
    const owners = new Map<string, DirectInboxSource>();
    for (const source of sources) {
        try {
            const base = await fs.realpath(source.inbox);
            const stat = await fs.stat(base, { bigint: true });
            const key = stat.ino ? stat.dev + ":" + stat.ino : base;
            const other = owners.get(key);
            if (other) {
                other.error = source.error = duplicateDirectory;
            } else {
                owners.set(key, source);
            }
        } catch {
            source.error = "收件目录不可用，请检查路径与权限";
        }
    }
    return sources;
}

export function registerDirectInbox(ops: {
    stopping: () => boolean;
    notify: NotifyReceived;
    track: <T>(operation: () => Promise<T>) => Promise<T>;
}) {
    const lock = new AsyncMutex();
    async function scan(): Promise<DirectInboxStatus> {
        const sources = await resolveSources(await readDurableJson(options()));
        const result: DirectInboxStatus = { sources, received: 0 };
        if (!sources.length || ops.stopping()) return result;
        const { targets } = await readDeviceConfig();
        for (const source of sources) {
            if (ops.stopping()) break;
            if (source.error) continue;
            const peer = targets.find((item) => item.id === source.peerId);
            if (!peer?.hostKeyFingerprint) {
                source.error = "请重新确认设备指纹或移除此设置";
                continue;
            }
            try {
                result.received += await collectDirectReceipts(source.inbox, peer,
                    items => recordDirectHistory(items, ops.notify));
            } catch {
                source.error = "无法读取直传回执或保存历史，请检查目录及写入权限";
            }
        }
        return result;
    }

    const sync = () => ops.stopping() ? null : ops.track(() => lock.runExclusive(scan));
    ipcMain.handle("direct:scan", sync);
    ipcMain.handle("direct:configure", async (_event, id: unknown, remove: unknown = false) => {
        if (ops.stopping()) return null;
        if (typeof id !== "string" || !id || typeof remove !== "boolean") throw new Error("无效设备");
        let directory: string | undefined;
        if (!remove) {
            const { targets } = await readDeviceConfig();
            const peer = targets.find((item) => item.id === id);
            if (!peer?.hostKeyFingerprint) throw new Error("请先确认设备指纹");
            const selection = await dialog.showOpenDialog({
                title: "选择「" + peer.name + "」上传到本机的专用目录",
                properties: ["openDirectory", "createDirectory"],
            });
            if (selection.canceled || !selection.filePaths[0] || ops.stopping()) return null;
            directory = selection.filePaths[0];
        }
        return ops.track(() => lock.runExclusive(async () => {
            if (ops.stopping()) return null;
            const current = await readDurableJson(options());
            const next = current.filter((item) => item.peerId !== id);
            if (directory) {
                const { targets } = await readDeviceConfig();
                if (!targets.some((item) => item.id === id && item.hostKeyFingerprint))
                    throw new Error("请先确认设备指纹");
                const { base } = await prepareDirectInbox(directory);
                next.push({ peerId: id, inbox: base });
                const resolved = await resolveSources(next);
                if (resolved.find((item) => item.peerId === id)?.error === duplicateDirectory) {
                    return { ...await scan(), error: duplicateDirectory };
                }
            }
            await writeDurableJson(options(), next);
            return scan();
        }));
    });

    // 后台窗口中的计时器可能会被 Chromium 限速，收件检查放在主进程。
    return (window: BrowserWindow) => {
        let timer: NodeJS.Timeout | undefined;
        async function poll() {
            if (ops.stopping() || window.isDestroyed()) return;
            try {
                const result = await sync();
                if (result && !window.isDestroyed()) window.webContents.send("direct:status", result);
            } catch {
                if (!window.isDestroyed()) window.webContents.send("direct:status", {
                    sources: [], received: 0, error: "无法读取直传收件设置",
                });
            }
            if (!ops.stopping() && !window.isDestroyed()) timer = setTimeout(poll, 5000);
        }
        timer = setTimeout(poll, 5000);
        window.once("closed", () => clearTimeout(timer));
    };
}
