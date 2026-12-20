import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { NetworkInterfaceInfo } from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { PhoneState, TransferHistoryItem } from "./ipc.js";
import { isOnLocalNetwork } from "./peer-protocol.js";

export const qrLifetime = 5 * 60_000;
const idleLifetime = 15 * 60_000;
const maxSize = 2 * 1024 ** 3;
const secret = () => randomBytes(32).toString("base64url");

export function phoneNetworks(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>) {
    return Object.entries(interfaces).flatMap(([name, list]) => (list ?? [])
        .filter((nic) => nic.family === "IPv4" && !nic.internal && nic.cidr &&
            /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(nic.address))
        .map((nic) => ({ name, address: nic.address, nic })))
        .sort((a, b) => {
            const rank = (name: string) => /wi-?fi|wlan|无线|^en0$/i.test(name) ? 0 :
                /virtual|vmware|vpn|vEthernet|docker|bridge|utun/i.test(name) ? 2 : 1;
            return rank(a.name) - rank(b.name);
        });
}

export function fileName(header: string | string[] | undefined) {
    if (typeof header !== "string") return;
    try {
        const name = decodeURIComponent(header).normalize("NFC");
        if (!name || name !== name.trim() || Buffer.byteLength(name) > 230 ||
            /[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name) ||
            /^\.|\.$|^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(name)) return;
        return name;
    } catch {
        return;
    }
}

// 先完成临时文件，再以独占方式发布。文件系统不支持硬链接时仍然不覆盖同名文件。
export async function publish(temp: string, folder: string, name: string) {
    const { name: stem, ext } = path.parse(name);
    for (let i = 0; i < 10000; i++) {
        const finalName = i ? stem + " (" + i + ")" + ext : name;
        const final = path.join(folder, finalName);
        try {
            try {
                await fs.link(temp, final);
            } catch (error) {
                if (!["ENOTSUP", "EPERM", "ENOSYS", "EXDEV"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
                await fs.copyFile(temp, final, constants.COPYFILE_EXCL);
            }
            return { finalName, final };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
    }
    throw new Error("重名文件过多");
}

type Options = {
    assets: string;
    network: NetworkInterfaceInfo;
    state: PhoneState;
    notify: (state: PhoneState) => void;
    save: (item: TransferHistoryItem) => Promise<void>;
    track: <T>(fn: () => Promise<T>) => Promise<T>;
};

function reply(res: ServerResponse, status: number, data: object = {}) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(data));
}

export class PhoneReceiver {
    private readonly server = createServer((req, res) => {
        void this.handle(req, res).catch(() => {
            if (!res.headersSent) reply(res, 500, { error: "电脑接收失败，请检查收件目录和可用空间" });
            else res.destroy();
        });
    });
    private readonly qr = secret();
    private readonly access = secret();
    private readonly abort = new AbortController();
    private timer?: NodeJS.Timeout;
    private host = "";
    private uploading?: Promise<string>;
    private readonly state: PhoneState;

    constructor(private readonly options: Options) {
        this.state = options.state;
        this.server.maxConnections = 12;
        this.server.headersTimeout = 15_000;
        this.server.requestTimeout = 60 * 60_000;
        this.server.setTimeout(90_000);
    }

    async start() {
        await fs.mkdir(this.state.folder, { recursive: true });
        this.state.folder = await fs.realpath(this.state.folder);
        await fs.access(this.state.folder, constants.W_OK);
        await new Promise<void>((resolve, reject) => {
            this.server.once("error", reject);
            this.server.listen(0, this.options.network.address, () => {
                this.server.off("error", reject);
                resolve();
            });
        });
        this.server.on("error", () => { void this.stop("error"); });
        const address = this.server.address();
        if (!address || typeof address === "string") throw new Error("无法开启手机快传");
        this.host = address.address + ":" + address.port;
        this.state.address = address.address;
        this.state.url = "http://" + this.host + "/#" + this.qr;
        this.state.phase = "waiting";
        this.arm(qrLifetime);
        return this.state;
    }

    private arm(duration: number) {
        clearTimeout(this.timer);
        this.state.expiresAt = Date.now() + duration;
        this.timer = setTimeout(() => { void this.stop("expired"); }, duration);
    }

    async stop(phase: "stopped" | "expired" | "error" = "stopped") {
        clearTimeout(this.timer);
        this.abort.abort();
        this.server.close();
        this.server.closeAllConnections();
        await this.uploading?.catch(() => undefined);
        this.state.phase = phase;
        this.state.url = undefined;
        this.state.client = undefined;
        this.state.expiresAt = undefined;
        if (phase === "error") this.state.error = "连接中断，请重新开启手机快传";
        this.options.notify(this.state);
        return this.state;
    }

    async decide(code: string, approve: boolean) {
        if (this.state.phase !== "pending" || this.state.client?.code !== code ||
            this.abort.signal.aborted || Date.now() >= (this.state.expiresAt ?? 0)) return this.state;
        if (!approve) return this.stop();
        this.state.phase = "connected";
        this.arm(idleLifetime);
        this.options.notify(this.state);
        return this.state;
    }

    private async handle(req: IncomingMessage, res: ServerResponse) {
        const ip = req.socket.remoteAddress;
        const url = req.url ?? "";
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "same-origin");
        res.setHeader("Content-Security-Policy",
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
        if (this.abort.signal.aborted || req.headers.host !== this.host ||
            !ip || !isOnLocalNetwork(ip, [this.options.network]) ||
            (req.headers.origin && req.headers.origin !== "http://" + this.host)) return reply(res, 403);

        // 只提供独立构建的手机网页。不会把桌面应用、收件目录或文件路径映射到 HTTP。
        if (req.method === "GET" && (url === "/" || /^\/assets\/[\w.-]+\.(js|css|png)$/.test(url))) {
            const asset = url === "/" ? "index.html" : url.slice(1);
            const mime: Record<string, string> = {
                ".html": "text/html; charset=utf-8", ".js": "text/javascript",
                ".css": "text/css", ".png": "image/png",
            };
            const content = await fs.readFile(path.join(this.options.assets, asset)).catch(() => null);
            if (!content) return reply(res, 404);
            res.writeHead(200, { "Content-Type": mime[path.extname(asset)] });
            res.end(content);
            return;
        }

        if (this.state.expiresAt && Date.now() >= this.state.expiresAt) return reply(res, 410);
        if (req.method === "POST" && url === "/pair" && this.state.phase === "waiting" &&
            req.headers.authorization === "Bearer " + this.qr) {
            const ua = req.headers["user-agent"] ?? "";
            const name = /iPhone/i.test(ua) ? "iPhone" : /iPad/i.test(ua) ? "iPad" :
                /Android/i.test(ua) ? "Android" : "移动设备";
            const code = String(randomInt(100000, 1000000));
            this.state.client = { name, address: ip, code };
            this.state.url = undefined;
            this.state.phase = "pending";
            this.options.notify(this.state);
            return reply(res, 200, { token: this.access, code });
        }
        if (req.headers.authorization !== "Bearer " + this.access ||
            this.state.client?.address !== ip) return reply(res, 403);
        if (req.method === "GET" && url === "/status") {
            return reply(res, 200, { phase: this.state.phase, code: this.state.client.code });
        }
        if (this.state.phase !== "connected") return reply(res, 403);
        if (req.method !== "POST" || url !== "/upload") return reply(res, 404);
        if (this.uploading) return reply(res, 409, { error: "有文件正在接收，请稍后重试" });
        const name = fileName(req.headers["x-file-name"]);
        const size = Number(req.headers["content-length"]);
        if (!name) return reply(res, 400, { error: "请缩短文件名或移除特殊字符" });
        if (!Number.isSafeInteger(size) || size < 0 || size > maxSize)
            return reply(res, 413, { error: "单个文件不能超过 2 GB" });

        clearTimeout(this.timer);
        this.state.expiresAt = undefined;
        this.state.error = undefined;
        this.state.progress = { name, total: size, bytes: 0 };
        this.options.notify(this.state);
        try {
            this.uploading = this.options.track(() => this.receive(req, name, size));
            const saved = await this.uploading;
            if (!res.destroyed) reply(res, 200, { name: saved });
        } catch {
            if (!this.abort.signal.aborted) this.state.error = "接收中断，请在手机上重试";
            if (!res.destroyed) reply(res, 500, { error: "传输中断或电脑无法保存文件" });
        } finally {
            this.uploading = undefined;
            this.state.progress = undefined;
            if (!this.abort.signal.aborted) {
                this.arm(idleLifetime);
                this.options.notify(this.state);
            }
        }
    }

    private async receive(req: IncomingMessage, name: string, size: number) {
        const { folder, client } = this.state;
        if (!client) throw new Error("未连接");
        const taskId = "phone-" + randomUUID();
        const temp = path.join(folder, "." + taskId + ".part");
        const startedAt = new Date().toISOString();
        let bytes = 0;
        let last = 0;
        const progress = new Transform({
            transform: (chunk, _encoding, done) => {
                bytes += chunk.length;
                if (Date.now() - last >= 150) {
                    last = Date.now();
                    this.state.progress = { name, total: size, bytes };
                    this.options.notify(this.state);
                }
                done(null, chunk);
            },
        });
        try {
            await pipeline(req, progress, createWriteStream(temp, { flags: "wx", mode: 0o600 }),
                { signal: this.abort.signal });
            if (bytes !== size || this.abort.signal.aborted) throw new Error("接收未完成");
            const { final, finalName } = await publish(temp, folder, name);
            this.state.completed++;
            this.state.lastFile = finalName;
            try {
                await this.options.save({
                    id: taskId, taskId, direction: "receive", status: "complete",
                    targetId: "phone-" + client.address, targetName: client.name + "（手机快传）",
                    targetHost: client.address, destination: folder, localFile: final,
                    fileName: finalName, totalBytes: size, transferredBytes: size,
                    startedAt, finishedAt: new Date().toISOString(),
                });
            } catch {
                this.state.error = "文件已保存，但未能写入历史";
            }
            return finalName;
        } finally {
            await fs.unlink(temp).catch(() => undefined);
        }
    }
}
