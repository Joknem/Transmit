import { app } from "electron";
import dns from "node:dns/promises";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { SFTPWrapper } from "ssh2";
import { readDeviceConfig, type TargetConfigRecord } from "./device-config.js";
import { readDurableJson, writeDurableJson } from "./durable-json.js";
import type { PeerSettings, PeerRoute, PeerDeliveryStatus } from "./ipc.js";
import {
    createDeliveryKey,
    isOnLocalNetwork,
    parseDeliveryKey,
    type RelayDelivery,
} from "./peer-protocol.js";
import { AsyncMutex } from "./transfer-scheduler.js";
import { withRelaySftp } from "./transfer.js";
import type { TransferJournalBatch } from "./transfer-journal.js";

const settingsLock = new AsyncMutex();

function settingsOptions() {
    return {
        primaryPath: path.join(app.getPath("userData"), "peer.json"),
        label: "双机配对",
        createDefault: () => null,
        decode(value: unknown): { value: PeerSettings | null } | null {
            if (value === null) return { value: null };
            if (!value || typeof value !== "object") return null;
            const data = value as Partial<PeerSettings>;
            if (
                typeof data.peerId !== "string" ||
                !data.peerId ||
                typeof data.serverId !== "string" ||
                !data.serverId ||
                data.peerId === data.serverId ||
                (data.side !== "A" && data.side !== "B") ||
                typeof data.inbox !== "string" ||
                !path.isAbsolute(data.inbox)
            )
                return null;
            return {
                value: {
                    peerId: data.peerId,
                    serverId: data.serverId,
                    side: data.side,
                    inbox: data.inbox,
                },
            };
        },
    };
}

export function getPeerSettings() {
    return settingsLock.runExclusive(() => readDurableJson(settingsOptions()));
}

export function savePeerSettings(settings: PeerSettings | null) {
    return settingsLock.runExclusive(() => writeDurableJson(settingsOptions(), settings));
}

export async function getPair(settings: PeerSettings) {
    const { targets } = await readDeviceConfig();
    const peer = targets.find((target) => target.id === settings.peerId);
    const server = targets.find((target) => target.id === settings.serverId);
    if (!peer?.hostKeyFingerprint || !server?.hostKeyFingerprint || peer.id === server.id) {
        throw new Error("请添加两台不同的目标设备，并分别确认对端电脑和中转服务器的 SSH 指纹");
    }
    return { peer, server };
}

export async function resolvePeerRoute(
    peerId: string,
    probe: (host: string, port?: number) => Promise<boolean>,
): Promise<PeerRoute | null> {
    const settings = await getPeerSettings();
    if (!settings || settings.peerId !== peerId) return null;
    const { peer, server } = await getPair(settings);
    const addresses = await dns
        .lookup(peer.host, { all: true })
        .catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOTFOUND" || error.code === "EAI_AGAIN") return [];
            throw error;
        });
    const interfaces = Object.values(os.networkInterfaces()).flat();
    for (const { address } of addresses) {
        if (isOnLocalNetwork(address, interfaces) && (await probe(address, peer.port))) {
            return { endpointId: peer.id, host: address, viaRelay: false };
        }
    }
    return { endpointId: server.id, host: server.host, viaRelay: true };
}

export function otherSide(side: PeerSettings["side"]) {
    return side === "A" ? "B" : "A";
}

async function remoteStat(sftp: SFTPWrapper, file: string) {
    try {
        return await promisify(sftp.lstat.bind(sftp))(file);
    } catch (error) {
        if ((error as { code?: number }).code === 2) return null;
        throw error;
    }
}

function makeDirectory(sftp: SFTPWrapper, dir: string) {
    return new Promise<void>((resolve, reject) => {
        sftp.mkdir(dir, { mode: 0o700 }, (error) => (error ? reject(error) : resolve()));
    });
}

async function ensureDirectory(sftp: SFTPWrapper, dir: string) {
    let attrs = await remoteStat(sftp, dir);
    if (!attrs) {
        try {
            await makeDirectory(sftp, dir);
        } catch (error) {
            if (!(await remoteStat(sftp, dir))?.isDirectory()) throw error;
        }
        attrs = await remoteStat(sftp, dir);
    }
    if (!attrs?.isDirectory()) throw new Error("中转目录无效或是符号链接");
}

async function mailbox(
    sftp: SFTPWrapper,
    home: string,
    server: TargetConfigRecord,
    side: PeerSettings["side"],
) {
    const dest = (server.destination || "~").replaceAll("\\", "/");
    const base = path.posix.resolve(home, dest === "~" ? "." : dest.replace(/^~\//, ""));
    const root = path.posix.join(base, ".transmit-relay-v1");
    await ensureDirectory(sftp, root);
    const box = path.posix.join(root, side);
    await ensureDirectory(sftp, box);
    return box;
}

export async function prepareRelayUpload(
    server: TargetConfigRecord,
    side: PeerSettings["side"],
    title: string,
    count: number,
) {
    return withRelaySftp(server, async (sftp, home) => {
        const box = await mailbox(sftp, home, server, side);
        const key = createDeliveryKey(title, count);
        const dest = path.posix.join(box, key + ".upload");
        if (await remoteStat(sftp, dest)) throw new Error("中转批次编号已被占用");
        return { dest, delivery: { key, mailbox: box } };
    });
}

export async function inspectMailboxes(server: TargetConfigRecord, side: PeerSettings["side"]) {
    return withRelaySftp(server, async (sftp, home) => {
        const deliveries: PeerDeliveryStatus[] = [];
        const incomingBox = await mailbox(sftp, home, server, side);
        for (const boxSide of [side, otherSide(side)] as const) {
            const box =
                boxSide === side ? incomingBox : await mailbox(sftp, home, server, boxSide);
            const entries = await promisify(sftp.readdir.bind(sftp))(box);
            for (const entry of entries) {
                const match = /^(.+)\.(ready|received|held)$/.exec(entry.filename);
                if (!match || !entry.attrs.isDirectory()) continue;
                const parsed = parseDeliveryKey(match[1]);
                if (!parsed) continue;
                deliveries.push({
                    key: match[1],
                    title: parsed.title,
                    state: match[2] as PeerDeliveryStatus["state"],
                    outgoing: boxSide !== side,
                });
            }
        }
        deliveries.sort((a, b) => b.key.localeCompare(a.key));
        return { deliveries, incomingBox };
    });
}

// The remote directory name is the commit marker. Replaying a rename after
// either computer stops must also accept a later state of the same delivery.
async function advance(
    sftp: SFTPWrapper,
    delivery: RelayDelivery,
    from: string,
    to: string,
    later: string[] = [],
) {
    const base = path.posix.join(delivery.mailbox, delivery.key);
    for (const state of [to, ...later]) {
        if ((await remoteStat(sftp, base + state))?.isDirectory()) return;
    }
    await promisify(sftp.rename.bind(sftp))(base + from, base + to);
}

export async function retryHeldDelivery(server: TargetConfigRecord, delivery: RelayDelivery) {
    await withRelaySftp(server, (sftp) =>
        advance(sftp, delivery, ".held", ".ready", [".received"]),
    );
}

async function clearRemoteDirectory(sftp: SFTPWrapper, dir: string, keepRoot: boolean) {
    const attrs = await remoteStat(sftp, dir);
    if (!attrs) return;
    if (!attrs.isDirectory()) throw new Error("中转目录已被替换");
    const entries = await promisify(sftp.readdir.bind(sftp))(dir);
    for (const { filename, attrs: child } of entries) {
        if (filename === "." || filename === "..") continue;
        if (!filename || /[\\/\0]/.test(filename)) throw new Error("中转目录包含无效文件名");
        const file = path.posix.join(dir, filename);
        if (child.isDirectory()) await clearRemoteDirectory(sftp, file, false);
        else await promisify(sftp.unlink.bind(sftp))(file);
    }
    if (!keepRoot) await promisify(sftp.rmdir.bind(sftp))(dir);
}

export async function finishRelayDelivery(batch: TransferJournalBatch) {
    const delivery = batch.delivery;
    if (
        !delivery ||
        !batch.tasks.length ||
        batch.tasks.some(
            (task) =>
                !["complete", "canceled", "failed"].includes(task.status) ||
                !task.historyRecordedAt ||
                !task.cleanupCompletedAt,
        )
    )
        throw new Error("中转任务尚未完成收尾");
    const success = batch.tasks.every((task) => task.status === "complete");
    const base = path.posix.join(delivery.mailbox, delivery.key);
    await withRelaySftp(batch.request, async (sftp) => {
        if (!(await remoteStat(sftp, delivery.mailbox))?.isDirectory())
            throw new Error("中转收件箱不可用");
        if (batch.direction === "send") {
            if (batch.request.dest !== base + ".upload") throw new Error("中转上传目录无效");
            if (success)
                await advance(sftp, delivery, ".upload", ".ready", [".received", ".held"]);
            else await clearRemoteDirectory(sftp, base + ".upload", false);
            return;
        }
        if (success) {
            await advance(sftp, delivery, ".ready", ".received");
            await clearRemoteDirectory(sftp, base + ".received", true);
        } else {
            await advance(sftp, delivery, ".ready", ".held");
        }
    });
}

export async function createLocalDeliveryDirectory(inbox: string, key: string) {
    const parsed = parseDeliveryKey(key);
    if (!parsed) throw new Error("无效的投递编号");
    const attrs = await fs.stat(inbox);
    if (!attrs.isDirectory()) throw new Error("本机收件目录不可用");
    // Each explicit retry gets its own directory, preserving earlier files.
    return fs.mkdtemp(path.join(inbox, `Transmit-${parsed.id.slice(0, 8)}-`));
}
