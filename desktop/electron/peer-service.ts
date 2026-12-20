import { BrowserWindow, dialog, ipcMain } from "electron";
import path from "node:path";
import type {
    DownloadFilesRequest,
    PeerSettings,
    PeerSyncResult,
    SendFilesRequest,
    SendFilesResponse,
} from "./ipc.js";
import { validateTransferConnectionEnvelope } from "./ssh-ipc-validation.js";
import { preflightSshIdentity } from "./ssh-preflight.js";
import { prepareRemoteDownload, withRelaySftp } from "./transfer.js";
import {
    createTransferJournalBatch,
    listTransferJournalBatches,
    type TransferJournalBatch,
} from "./transfer-journal.js";
import { parseDeliveryKey } from "./peer-protocol.js";
import {
    createLocalDeliveryDirectory,
    getPair,
    getPeerSettings,
    inspectMailboxes,
    otherSide,
    prepareRelayUpload,
    resolvePeerRoute,
    retryHeldDelivery,
    savePeerSettings,
} from "./peer-relay.js";
import { promisify } from "node:util";

type PeerOperations = {
    stopping: () => boolean;
    probe: (host: string, port?: number) => Promise<boolean>;
    execute: (batch: TransferJournalBatch) => Promise<SendFilesResponse>;
    finalize: (id: string) => Promise<unknown>;
    track: <T>(operation: () => Promise<T>) => Promise<T>;
    trackSsh: <T>(operation: () => Promise<T>) => Promise<T>;
};

export function registerPeerHandlers(ops: PeerOperations) {
    let syncing: Promise<PeerSyncResult> | undefined;

    ipcMain.handle("peer:settings", () => getPeerSettings());
    ipcMain.handle("peer:configure", async (_event, input: unknown) => {
        if (syncing) await syncing.catch(() => undefined);
        if (input === null) {
            await savePeerSettings(null);
            return null;
        }
        if (
            !input ||
            typeof input !== "object" ||
            !("peerId" in input) ||
            !("serverId" in input) ||
            !("side" in input) ||
            typeof input.peerId !== "string" ||
            typeof input.serverId !== "string" ||
            (input.side !== "A" && input.side !== "B")
        )
            throw new Error("配对设置无效");
        const settings: PeerSettings = {
            peerId: input.peerId,
            serverId: input.serverId,
            side: input.side,
            inbox: "",
        };
        await getPair(settings);
        const result = await dialog.showOpenDialog({
            title: "选择本机接收云端文件的目录",
            properties: ["openDirectory", "createDirectory"],
        });
        if (result.canceled || !result.filePaths[0]) return getPeerSettings();
        settings.inbox = result.filePaths[0];
        await savePeerSettings(settings);
        return settings;
    });
    ipcMain.handle("peer:route", (_event, id: unknown) => {
        if (typeof id !== "string" || ops.stopping()) throw new Error("无法选择传输路线");
        return ops.trackSsh(() => resolvePeerRoute(id, ops.probe));
    });
    ipcMain.handle("peer:send", async (_event, input: unknown): Promise<SendFilesResponse> => {
        const valid = validateTransferConnectionEnvelope<SendFilesRequest>(input, "send");
        if (!valid.ok) return { ok: false, taskIds: [], message: valid.message };
        const request = valid.value;
        if (!request.files.length || ops.stopping())
            return { ok: false, taskIds: [], message: "无法启动投递" };
        let acceptedIds: string[] = [];
        return ops
            .track(async () => {
                const settings = await getPeerSettings();
                if (!settings || request.targetId !== settings.peerId)
                    throw new Error("配对已变更，请重新发送");
                const { server, peer } = await getPair(settings);
                const identity = await preflightSshIdentity(server.identityFile);
                if (!identity.ok) return { ...identity, taskIds: [] };
                const { delivery, dest } = await prepareRelayUpload(
                    server,
                    otherSide(settings.side),
                    request.files[0].name,
                    request.files.length,
                );
                const batch = await createTransferJournalBatch(
                    "send",
                    {
                        ...request,
                        targetId: server.id,
                        host: server.host,
                        port: server.port,
                        username: server.username,
                        identityFile: identity.identityFile,
                        hostKeyFingerprint: server.hostKeyFingerprint,
                        dest,
                        targetName: peer.name + "（云端中转）",
                        verification: "sha256",
                    },
                    delivery,
                );
                acceptedIds = batch.tasks.map((task) => task.id);
                if (ops.stopping())
                    return {
                        ok: false,
                        taskIds: acceptedIds,
                        message: "应用正在退出，任务将在下次启动后等待恢复",
                    };
                return ops.execute(batch);
            })
            .catch((error: Error) => ({
                ok: false,
                taskIds: acceptedIds,
                message: error.message,
            }));
    });

    async function sync(retryKey?: string): Promise<PeerSyncResult> {
        const settings = await getPeerSettings();
        if (!settings || ops.stopping()) return { deliveries: [] };
        const { server, peer } = await getPair(settings);
        const messages: string[] = [];
        const batches = await listTransferJournalBatches();
        for (const batch of batches) {
            if (ops.stopping()) return { deliveries: [] };
            if (
                batch.delivery &&
                batch.request.hostKeyFingerprint === server.hostKeyFingerprint &&
                batch.tasks.every((task) => task.historyRecordedAt && task.cleanupCompletedAt)
            ) {
                try {
                    await ops.finalize(batch.id);
                } catch (error) {
                    messages.push(error instanceof Error ? error.message : "投递状态同步失败");
                }
            }
        }
        let snapshot = await inspectMailboxes(server, settings.side);
        let changed = false;
        for (const item of snapshot.deliveries) {
            if (ops.stopping()) break;
            if (item.outgoing || item.state === "received") continue;
            if (
                batches.some(
                    (batch) =>
                        batch.direction === "receive" && batch.delivery?.key === item.key,
                )
            )
                continue;
            const delivery = { key: item.key, mailbox: snapshot.incomingBox };
            if (item.state === "held") {
                if (item.key !== retryKey) continue;
                await retryHeldDelivery(server, delivery);
            }
            try {
                changed = true;
                const source = path.posix.join(delivery.mailbox, item.key + ".ready");
                const paths = await withRelaySftp(server, async (sftp) => {
                    const entries = await promisify(sftp.readdir.bind(sftp))(source);
                    return entries
                        .filter((entry) => entry.filename !== "." && entry.filename !== "..")
                        .map((entry) => {
                            if (!entry.filename || /[\\/\0]/.test(entry.filename))
                                throw new Error("投递文件名无效");
                            return path.posix.join(source, entry.filename);
                        });
                });
                const endpoint = {
                    targetId: server.id,
                    host: server.host,
                    port: server.port,
                    username: server.username,
                    identityFile: server.identityFile,
                    hostKeyFingerprint: server.hostKeyFingerprint,
                };
                const prepared = await prepareRemoteDownload({ ...endpoint, paths });
                if (
                    !prepared.ok ||
                    prepared.skippedCount ||
                    prepared.files.length !== parseDeliveryKey(item.key)?.count
                ) {
                    throw new Error(prepared.message || "云端文件清单不完整");
                }
                if (ops.stopping()) break;
                const localDirectory = await createLocalDeliveryDirectory(
                    settings.inbox,
                    item.key,
                );
                const request: DownloadFilesRequest = {
                    ...endpoint,
                    targetName: peer.name + "（云端中转）",
                    localDirectory,
                    files: prepared.files,
                    directories: prepared.directories,
                    verification: "sha256",
                };
                const batch = await createTransferJournalBatch("receive", request, delivery);
                if (ops.stopping()) break;
                for (const window of BrowserWindow.getAllWindows()) {
                    if (!window.webContents.isDestroyed())
                        window.webContents.send("peer:incoming", request);
                }
                const result = await ops.track(() => ops.execute(batch));
                if (!result.ok) messages.push(result.message || "领取中断，请查看传输队列");
            } catch (error) {
                messages.push(error instanceof Error ? error.message : "领取失败");
            }
        }
        if (!ops.stopping() && changed) {
            snapshot = await inspectMailboxes(server, settings.side);
        }
        return { deliveries: snapshot.deliveries, message: messages[0] };
    }

    ipcMain.handle("peer:sync", async (_event, key: unknown) => {
        if (key !== undefined && (typeof key !== "string" || !parseDeliveryKey(key)))
            throw new Error("无效的投递编号");
        if (syncing && key) await syncing;
        syncing ??= ops
            .trackSsh(() => sync(key))
            .finally(() => {
                syncing = undefined;
            });
        return syncing;
    });
}
