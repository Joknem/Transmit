import type { NotifyReceived } from "./receive-notice.js";
import { app, BrowserWindow, dialog, ipcMain, safeStorage } from "electron";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { isIPv4 } from "node:net";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { AsyncMutex } from "./transfer-scheduler.js";
import { readDurableJson, writeDurableJson, type DurableJsonOptions } from "./durable-json.js";
import { CloudUploads } from "./cloud-upload.js";
import { hasHistoryTask, recordDirectHistory, recordTransferHistory, syncPhoneReceipts } from "./transfer-history.js";
import { collectCloudFile, type Delivery } from "./cloud-download.js";
import type { CloudStatus, CloudAction, PhoneSendRequest, SendFilesResponse, TransferProgressEvent } from "./ipc.js";

type Settings = { ip: string; secret: string; folder: string };
type Desk = { delivered?: string[]; name: string; files: Delivery[]; phones: CloudStatus["phones"] };

export function registerCloud(ops: {
    stopping: () => boolean;
    track: <T>(fn: () => Promise<T>) => Promise<T>;
    progress: (event: TransferProgressEvent) => void;
    notify: NotifyReceived;
}) {
    const lock = new AsyncMutex();
    const uploads = new CloudUploads();
    const state: CloudStatus = {
        enrolled: false, online: false, phones: [], completed: 0, name: "", folder: "",
    };
    const options = (): DurableJsonOptions<Settings | null> => ({
        primaryPath: path.join(app.getPath("userData"), "cloud.json"),
        label: "手机云端快传",
        createDefault: () => null,
        decode(value) {
            if (value === null) return { value: null };
            const s = value as Settings;
            if (!s || !isIPv4(s.ip) || typeof s.secret !== "string" || !s.secret ||
                typeof s.folder !== "string" || !path.isAbsolute(s.folder)) return null;
            return { value: s };
        },
    });
    const seedPath = () => path.join(app.getPath("userData"), "cloud.invite");
    let settings: Settings | null = null;
    let auth = "";
    let socket: WebSocket | undefined;
    let polling: NodeJS.Timeout | undefined;
    let syncing = false;
    let receiving = false;
    let refreshFiles = false;
    let again = false;
    let started = false;
    const abort = new AbortController();
    const emit = () => {
        const [window] = BrowserWindow.getAllWindows();
        if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
            window.webContents.send("cloud:status", state);
    };

    function request(route: string, body?: object, offset?: number) {
        return fetch("https://" + settings!.ip + route, {
            method: body ? "POST" : "GET",
            headers: {
                Authorization: "Bearer " + auth,
                ...(body ? { "Content-Type": "application/json" } : {}),
                ...(offset !== undefined ? { "X-Offset": String(offset) } : {}),
            },
            body: body ? JSON.stringify(body) : undefined, redirect: "error",
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(offset === undefined ? 12000 : 2 * 3600000)]),
        });
    }
    async function api<T>(route: string, body?: object): Promise<T> {
        const response = await request(route, body);
        if (!response.ok) throw new Error("云端请求失败");
        return await response.json() as T;
    }

    function connect() {
        if (socket || !settings || ops.stopping()) return;
        const ws = new WebSocket("wss://" + settings.ip + "/events", {
            headers: { Authorization: "Bearer " + auth }, handshakeTimeout: 10000, maxPayload: 256,
        });
        socket = ws;
        ws.on("message", () => void sync());
        ws.on("error", () => ws.terminate());
        ws.on("close", () => {
            if (socket === ws) socket = undefined;
        });
    }
    async function receive(file: Delivery) {
        let last = 0;
        const id = encodeURIComponent(file.id);
        await collectCloudFile(file, state.folder, settings!.ip, abort.signal, {
            existing: hasHistoryTask,
            download: offset => request("/api/file/" + id, undefined, offset),
            progress: bytes => {
                if (Date.now() - last < 180) return;
                last = Date.now();
                state.progress = { name: file.name, bytes, total: file.size };
                emit();
            },
            save: async item => {
                await recordDirectHistory([item], ops.notify);
                state.completed++;
                emit();
            },
            ack: async () => { await api("/api/ack/" + id, { sha: file.sha }); },
        });
    }
    // 文件串行落盘，配对请求和设备在线状态不必等待大文件传完。
    async function receiveBatch(files: Delivery[]) {
        if (receiving) { refreshFiles = true; return; }
        receiving = true;
        try {
            for (const file of files) {
                if (ops.stopping()) break;
                try {
                    await ops.track(() => receive(file));
                } catch {
                    state.error = "有文件未完成领取，请检查网络和收件目录，稍后会自动重试";
                } finally {
                    state.progress = undefined;
                    emit();
                }
            }
        } finally {
            receiving = false;
            if (refreshFiles) { refreshFiles = false; void sync(); }
        }
    }

    async function sync() {
        if (!settings || !auth || ops.stopping()) return;
        if (syncing) { again = true; return; }
        syncing = true;
        try {
            const desk = await api<Desk>("/api/desk");
            if (ops.stopping()) return;
            state.origin = "https://" + settings.ip;
            state.name = desk.name;
            state.phones = desk.phones.map(phone => ({
                ...phone, name: phone.name + " · " + phone.id.slice(0, 4).toUpperCase(),
            }));
            if (desk.delivered && await syncPhoneReceipts(desk.delivered)) state.receipts = (state.receipts ?? 0) + 1;
            state.online = true;
            state.error = undefined;
            if (desk.phones.some(p => p.code) || (state.expires ?? 0) < Date.now()) state.url = undefined;
            connect();
            if (desk.files.length) void receiveBatch(desk.files);
        } catch {
            state.online = false;
            state.error = "云端暂时不可用，将自动重试。也可以切换到局域网";
        } finally {
            syncing = false;
            emit();
            if (again) { again = false; void sync(); }
        }
    }

    async function enroll(invitation: string) {
        if (settings || typeof invitation !== "string") throw new Error();
        const [ip, code] = invitation.trim().split(":");
        if (!isIPv4(ip) || !/^[\w-]{43}$/.test(code) || !safeStorage.isEncryptionAvailable()) throw new Error();
        const key = randomBytes(32).toString("base64url");
        const secret = safeStorage.encryptString(key).toString("base64");
        const response = await fetch("https://" + ip + "/api/register", {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
            headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
            body: JSON.stringify({ code, name: os.hostname().slice(0, 80) }),
        });
        if (!response.ok || !(await response.json()).ok) throw new Error();
        const next = { ip, secret, folder: state.folder };
        await writeDurableJson(options(), next);
        settings = next;
        auth = key;
        state.enrolled = true;
        await fs.unlink(seedPath()).catch(() => undefined);
    }

    ipcMain.handle("cloud:send", async (event, request: PhoneSendRequest): Promise<SendFilesResponse> => {
        const window = BrowserWindow.fromWebContents(event.sender);
        const phone = state.phones.find(item => !item.code && item.id === request?.phone);
        if (!window || window.webContents !== event.sender || !settings || !auth || !phone ||
            ops.stopping() || !state.online || !state.origin)
            return { ok: false, taskIds: [], message: "请检查云端连接和手机绑定" };
        const options = { phone, auth, origin: state.origin, progress: ops.progress, save: recordTransferHistory };
        const result = await ops.track(() => uploads.start(request.ids, options));
        void sync();
        return result;
    });

    ipcMain.handle("cloud:action", (event, action: CloudAction) => lock.runExclusive(async () => {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window || window.webContents !== event.sender || !action || ops.stopping()) throw new Error("窗口不可用");
        if (action.type === "status") return state;
        if (action.type === "register") await enroll(action.invitation);
        if (!settings || !auth) return state;
        switch (action.type) {
            case "folder": {
                if (state.progress) break;
                const result = await dialog.showOpenDialog(window, { properties: ["openDirectory", "createDirectory"] });
                if (result.canceled || !result.filePaths[0] || state.progress) break;
                const next = { ...settings, folder: result.filePaths[0] };
                await writeDurableJson(options(), next);
                settings = next;
                state.folder = next.folder;
                break;
            }
            case "invite": {
                const { qr, expires } = await api<{qr: string; expires: number}>("/api/invite", {});
                state.url = "https://" + settings.ip + "/#" + qr;
                state.expires = expires;
                break;
            }
            case "cancel":
                state.url = undefined;
                await api("/api/cancel", {});
                break;
            case "approve":
            case "remove":
                if (typeof action.id !== "string" || !/^[a-f0-9-]{36}$/.test(action.id)) throw new Error("无效设备");
                await api("/api/phone/" + action.id, { action: action.type, code: action.code });
                state.url = undefined;
                break;
            case "register":
            case "sync": break;
            default: throw new Error("无效操作");
        }
        emit();
        void sync();
        return state;
    }));

    return {
        uploads,
        start() {
            if (started) return;
            started = true;
            state.folder = path.join(app.getPath("downloads"), "万事屋", "手机快传");
            void lock.runExclusive(async () => {
                try {
                    settings = await readDurableJson(options());
                    if (settings) {
                        state.folder = settings.folder;
                        auth = safeStorage.decryptString(Buffer.from(settings.secret, "base64"));
                        state.enrolled = true;
                    } else {
                        const seed = await fs.readFile(seedPath(), "utf8").catch(() => "");
                        if (seed) await enroll(seed);
                    }
                } catch {
                    state.error = "无法加载云端绑定，请检查网络和本机凭据";
                }
                emit();
                void sync();
                if (!ops.stopping()) polling = setInterval(() => void sync(), 30000);
            });
        },
        stop() {
            clearInterval(polling);
            uploads.stop();
            abort.abort();
            socket?.terminate();
        },
    };
}
