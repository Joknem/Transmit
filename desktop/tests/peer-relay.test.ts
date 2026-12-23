import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ssh2 from "ssh2";
import { expect, it, vi } from "vitest";
import type { NetworkInterfaceInfo } from "node:os";
import {
    createDeliveryKey,
    isOnLocalNetwork,
    isRelayDelivery,
    parseDeliveryKey,
} from "../electron/peer-protocol";

const state = vi.hoisted(() => ({ data: "", handlers: new Map<string, Function>() }));
vi.mock("electron", () => ({
    app: { getPath: () => state.data },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: {
        handle: (channel: string, handler: Function) => state.handlers.set(channel, handler),
    },
}));

import { prepareDirectInbox, publishDirectReceipt } from "../electron/direct-inbox";
import { registerDirectInbox } from "../electron/direct-service";
import { listTransferHistory } from "../electron/transfer-history";
import type { TransferCheckpoint } from "../electron/transfer";
import { writeDeviceConfig, type TargetConfigRecord } from "../electron/device-config";
import { registerPeerHandlers } from "../electron/peer-service";
import {
    finishRelayDelivery,
    inspectMailboxes,
    savePeerSettings,
} from "../electron/peer-relay";
import { browseRemoteDirectory, downloadFilesWithSftp, previewRemoteFile, sendFilesWithSftp } from "../electron/transfer";
import { fingerprintHostKey } from "../electron/ssh-auth";
import {
    getTransferJournalBatch,
    listTransferJournalBatches,
    removeTransferJournalBatchIfFinalized,
    updateTransferJournalTask,
} from "../electron/transfer-journal";

it("matches addresses against active interface prefixes and rejects unsafe delivery names", () => {
    const nic = {
        family: "IPv4",
        address: "192.168.4.18",
        cidr: "192.168.4.18/24",
        internal: false,
    } as NetworkInterfaceInfo;
    expect(isOnLocalNetwork("192.168.4.21", [nic])).toBe(true);
    expect(isOnLocalNetwork("192.168.5.21", [nic])).toBe(false);
    expect(isOnLocalNetwork("192.168.4.21", [{ ...nic, internal: true }])).toBe(false);
    const key = createDeliveryKey("文档.txt", 2);
    expect(parseDeliveryKey(key)?.title).toBe("文档.txt 等 2 个文件");
    expect(isRelayDelivery({ key, mailbox: "/srv/.transmit-relay-v1/B" })).toBe(true);
    expect(isRelayDelivery({ key, mailbox: "/srv/../.transmit-relay-v1/B" })).toBe(false);
    expect(parseDeliveryKey(key + "/..")).toBeNull();
});

// Run the real OpenSSH SFTP subsystem over a loopback-only, ephemeral SSH
// server. Machines without OpenSSH still run the protocol and journal tests.
const subsystem = [
    path.join(process.env.WINDIR || "C:/Windows", "System32/OpenSSH/sftp-server.exe"),
    "/usr/lib/openssh/sftp-server",
    "/usr/libexec/sftp-server",
    "/usr/lib/ssh/sftp-server",
].find(existsSync);

it.skipIf(!subsystem)(
    "delivers a folder offline, replays a lost receipt, and cleans up only the cloud payload",
    async () => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), "transmit-relay-test-"));
        state.data = path.join(root, "app");
        const cloud = path.join(root, "cloud");
        const inbox = path.join(root, "inbox");
        const identityFile = path.join(root, "client-key");
        const host = ssh2.utils.generateKeyPairSync("ed25519");
        const keys = ssh2.utils.generateKeyPairSync("ed25519");
        const userKey = ssh2.utils.parseKey(keys.private);
        const hostKey = ssh2.utils.parseKey(host.private);
        if (userKey instanceof Error || hostKey instanceof Error)
            throw new Error("测试密钥无效");
        const clients = new Set<ssh2.Connection>();
        const subsystemExits: Promise<void>[] = [];
        const server = new ssh2.Server({ hostKeys: [host.private] }, (client) => {
            clients.add(client);
            client.on("error", () => {}).on("close", () => clients.delete(client));
            client
                .on("authentication", (auth) => {
                    if (
                        auth.method === "publickey" &&
                        auth.key.data.equals(userKey.getPublicSSH()) &&
                        (!auth.signature || userKey.verify(auth.blob!, auth.signature) === true)
                    )
                        auth.accept();
                    else auth.reject();
                })
                .on("ready", () =>
                    client.on("session", (accept) => {
                        accept().on("subsystem", (acceptSubsystem, reject, info) => {
                            if (info.name !== "sftp") return reject();
                            const channel = acceptSubsystem();
                            const child = spawn(subsystem!, [], {
                                cwd: cloud,
                                windowsHide: true,
                                stdio: ["pipe", "pipe", "ignore"],
                            });
                            subsystemExits.push(
                                new Promise((resolve) => child.once("close", () => resolve())),
                            );
                            channel.pipe(child.stdin);
                            child.stdout.pipe(channel);
                            child.stdin.on("error", () => {});
                            channel.on("close", () => child.kill());
                        });
                    }),
                );
        });
        try {
            await fs.mkdir(cloud);
            await fs.mkdir(inbox);
            await fs.writeFile(identityFile, keys.private, { mode: 0o600 });
            await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
            const endpoint: TargetConfigRecord = {
                id: "server",
                name: "中转",
                type: "pc",
                source: "manual",
                host: "127.0.0.1",
                username: "tester",
                port: server.address().port,
                identityFile,
                hostKeyFingerprint: fingerprintHostKey(hostKey.getPublicSSH()),
            };
            const peer = { ...endpoint, id: "peer", name: "电脑" };
            await writeDeviceConfig({ version: 1, targets: [peer, endpoint] });
            const settings = {
                peerId: peer.id,
                serverId: endpoint.id,
                side: "A" as const,
                inbox,
            };
            await savePeerSettings(settings);
            let loseReceipt = true;
            let cancelNextReceive = false;
            let downloads = 0;
            async function finalize(id: string) {
                const batch = (await getTransferJournalBatch(id))!;
                if (batch.direction === "receive" && loseReceipt) {
                    loseReceipt = false;
                    throw new Error("模拟回执前断线");
                }
                await finishRelayDelivery(batch);
                // Replaying after a crash between the remote rename and journal removal is safe.
                await finishRelayDelivery(batch);
                await removeTransferJournalBatchIfFinalized(id, true);
            }
            const probe = vi.fn(async () => false);
            registerPeerHandlers({
                stopping: () => false,
                probe,
                track: (fn) => fn(),
                trackSsh: (fn) => fn(),
                finalize,
                execute: async (batch) => {
                    if (batch.direction === "receive") downloads++;
                    if (batch.direction === "receive" && cancelNextReceive) {
                        cancelNextReceive = false;
                        const now = new Date().toISOString();
                        for (const task of batch.tasks) {
                            await updateTransferJournalTask(batch.id, task.id, {
                                status: "canceled",
                                historyRecordedAt: now,
                                cleanupCompletedAt: now,
                            });
                        }
                        await finalize(batch.id);
                        return { ok: false, taskIds: [], message: "用户取消领取" };
                    }
                    const result =
                        batch.direction === "send"
                            ? await sendFilesWithSftp(batch.request, () => {})
                            : await downloadFilesWithSftp(batch.request, () => {});
                    expect(result.ok, result.message).toBe(true);
                    for (const task of batch.tasks) {
                        const now = new Date().toISOString();
                        await updateTransferJournalTask(batch.id, task.id, {
                            status: "complete",
                            historyRecordedAt: now,
                            cleanupCompletedAt: now,
                            transferredBytes: task.totalBytes,
                        });
                    }
                    expect(await removeTransferJournalBatchIfFinalized(batch.id)).toBe(false);
                    await finalize(batch.id);
                    return result;
                },
            });
            const invoke = (name: string, arg?: unknown) =>
                state.handlers.get(name)!(null, arg);
            const interfaces = vi.spyOn(os, "networkInterfaces").mockReturnValue({
                test: [
                    {
                        address: "127.0.0.1",
                        internal: false,
                        family: "IPv4",
                        cidr: "127.0.0.1/8",
                    } as NetworkInterfaceInfo,
                ],
            });
            try {
                probe.mockResolvedValueOnce(true);
                expect(await invoke("peer:route", "peer")).toMatchObject({
                    viaRelay: false,
                    endpointId: "peer",
                    host: "127.0.0.1",
                });
                expect(await invoke("peer:route", "peer")).toMatchObject({
                    viaRelay: true,
                    endpointId: "server",
                });
                await expect(
                    inspectMailboxes({ ...endpoint, hostKeyFingerprint: "unexpected" }, "A"),
                ).rejects.toThrow();
            } finally {
                interfaces.mockRestore();
            }
            const files = [];
            for (const [name, content] of [
                ["你好.txt", "远端收件"],
                ["two.txt", "second"],
            ]) {
                const file = path.join(root, name);
                await fs.writeFile(file, content);
                files.push({
                    id: name,
                    name,
                    path: file,
                    size: Buffer.byteLength(content),
                    relativePath: "资料/" + name,
                });
            }
            // 模拟对方关掉 Transmit 但保留系统 SSH 服务。直传完成后才读取回执。
            const direct = path.join(cloud, "direct");
            await fs.mkdir(direct);
            const { directory } = await prepareDirectInbox(direct);
            await fs.writeFile(path.join(direct, "two.txt"), "earlier");
            const checkpoints: TransferCheckpoint[] = [];
            const upload = await sendFilesWithSftp({
                targetId: peer.id, targetName: peer.name,
                host: peer.host, port: peer.port, username: peer.username,
                hostKeyFingerprint: peer.hostKeyFingerprint, identityFile,
                dest: "~/direct",
                files: [...files, { ...files[1], id: "separate", relativePath: undefined }],
            }, () => {}, {
                onCheckpoint: (item) => { if (item.completed) checkpoints.push(item); },
                onUploadsFinished: (sftp, dest) =>
                    publishDirectReceipt(sftp, dest, "batch-1", checkpoints),
            });
            expect(upload.ok, upload.message).toBe(true);
            expect(upload.receiptWarning).toBeUndefined();
            // Exercise the same OpenSSH subsystem used by remote path completion.
            const browse = (path: string) => browseRemoteDirectory({
                targetId: peer.id, host: peer.host, port: peer.port, username: peer.username,
                hostKeyFingerprint: peer.hostKeyFingerprint, identityFile, path,
            });
            const listing = await browse("~/direct/");
            expect(listing.ok, listing.message).toBe(true);
            expect(listing.homePath).toBeTruthy();
            expect(listing.parentPath).toBe(listing.homePath);
            const folder = listing.entries.find(item => item.type === "directory" && item.name === "资料");
            expect(folder).toBeDefined();
            const preview = (path: string) => previewRemoteFile({
                targetId: peer.id, host: peer.host, port: peer.port, username: peer.username,
                hostKeyFingerprint: peer.hostKeyFingerprint, identityFile, path,
            });
            const sample = await preview(folder!.path + "/你好.txt");
            expect(sample.ok, sample.ok ? "" : sample.message).toBe(true);
            if (sample.ok) expect(new TextDecoder().decode(sample.bytes)).toEqual("远端收件");
            expect(await preview(folder!.path + "/unknown.exe")).toMatchObject({ ok: false });
            await fs.writeFile(path.join(cloud, "long.txt"), "z".repeat(300000));
            const clipped = await preview(listing.homePath + "/long.txt");
            expect(clipped).toMatchObject({ ok: true, truncated: true });
            if (clipped.ok) expect(clipped.bytes.byteLength).toBe(256 * 1024);
            expect(await browse(folder!.path)).toMatchObject({ ok: true, parentPath: listing.currentPath });
            expect(await browse("~/direct/不存在的测试目录")).toMatchObject({
                ok: false, message: "远端目录不存在",
            });
            const [receiptFile] = await fs.readdir(directory);
            expect(receiptFile).toMatch(/^[a-f0-9]{64}\.json$/);
            const manifest = await fs.readFile(path.join(directory, receiptFile), "utf8");
            expect(manifest).not.toContain(identityFile);
            expect(await listTransferHistory()).toHaveLength(0);
            await savePeerSettings({ ...settings, inbox: direct });
            const notify = vi.fn();
            registerDirectInbox({ notify, track: (fn) => fn(), stopping: () => false });
            const results = await Promise.all([invoke("direct:scan"), invoke("direct:scan")]);
            expect(results.map((item) => item.received)).toEqual([3, 0]);
            const receivedEntries = await listTransferHistory();
            expect(notify).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining(receivedEntries));
            expect(notify.mock.calls[0][0]).toHaveLength(2);
            expect(receivedEntries).toHaveLength(2);
            expect(receivedEntries).toContainEqual(expect.objectContaining({
                direction: "receive", fileName: "资料", folderCount: 2,
                targetName: "电脑（局域网直传）", totalBytes: files[0].size + files[1].size,
            }));
            expect(receivedEntries).toContainEqual(expect.objectContaining({
                direction: "receive", fileName: "two (1).txt", status: "complete",
                localFile: path.join(await fs.realpath(direct), "two (1).txt"),
            }));
            expect(await fs.readdir(directory)).toEqual([]);
            await fs.writeFile(path.join(directory, receiptFile), manifest);
            expect((await invoke("direct:scan")).received).toBe(0);
            expect(await listTransferHistory()).toEqual(receivedEntries);
            expect(notify).toHaveBeenCalledTimes(1);
            await savePeerSettings(settings);

            const sent = await invoke("peer:send", {
                targetId: peer.id,
                targetName: peer.name,
                host: peer.host,
                files,
            });
            expect(sent.ok, sent.message).toBe(true);
            expect((await inspectMailboxes(endpoint, "A")).deliveries).toMatchObject([
                { state: "ready", outgoing: true },
            ]);
            await savePeerSettings({ ...settings, side: "B" });
            expect((await invoke("peer:sync")).message).toContain("回执前断线");
            expect(await listTransferJournalBatches()).toHaveLength(1);
            await Promise.all([invoke("peer:sync"), invoke("peer:sync")]);
            expect(downloads).toBe(1);
            const [received] = await fs.readdir(inbox);
            expect(
                await fs.readFile(path.join(inbox, received, "资料", "你好.txt"), "utf8"),
            ).toBe("远端收件");
            const status = await inspectMailboxes(endpoint, "A");
            expect(status.deliveries).toMatchObject([{ state: "received", outgoing: true }]);
            const receipt = path.join(
                cloud,
                ".transmit-relay-v1",
                "B",
                status.deliveries[0].key + ".received",
            );
            expect(await fs.readdir(receipt)).toEqual([]);
            expect(await listTransferJournalBatches()).toEqual([]);

            // Send in the opposite direction. An explicit cancellation is held
            // across polls and only retried after the user selects this delivery.
            const reverse = await invoke("peer:send", {
                targetId: peer.id,
                targetName: peer.name,
                host: peer.host,
                files,
            });
            expect(reverse.ok, reverse.message).toBe(true);
            await savePeerSettings(settings);
            cancelNextReceive = true;
            const canceled = await invoke("peer:sync");
            const held = canceled.deliveries.find(
                (item: { state: string }) => item.state === "held",
            );
            expect(held).toBeDefined();
            await invoke("peer:sync");
            expect(downloads).toBe(2);
            const retried = await invoke("peer:sync", held.key);
            expect(downloads).toBe(3);
            expect(retried.deliveries).toContainEqual(
                expect.objectContaining({ key: held.key, state: "received" }),
            );
        } finally {
            for (const client of clients) client.end();
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await Promise.all(subsystemExits);
            await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
        }
    },
    30_000,
);
