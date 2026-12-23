import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectDirectReceipts, prepareDirectInbox, RECEIPT_DIR } from "../electron/direct-inbox";
import { registerDirectInbox } from "../electron/direct-service";
import { savePeerSettings } from "../electron/peer-relay";
import { writeDeviceConfig } from "../electron/device-config";
import { listTransferHistory, recordDirectHistory } from "../electron/transfer-history";

const state = vi.hoisted(() => ({
    data: "", inbox: "", handlers: new Map<string, Function>(),
}));

vi.mock("electron", () => ({
    app: { getPath: () => state.data },
    dialog: { showOpenDialog: () => ({ canceled: false, filePaths: [state.inbox] }) },
    ipcMain: { handle: (name: string, handler: Function) => state.handlers.set(name, handler) },
}));

const peer = { id: "mac", name: "Mac", host: "mac.local" };
const commit = () => collectDirectReceipts(state.inbox, peer, recordDirectHistory);
const invoke = (name: string, ...args: unknown[]) => state.handlers.get(name)!(null, ...args);
let root: string;

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "transmit-direct-"));
    state.data = path.join(root, "app");
    state.inbox = path.join(root, "inbox");
    await fs.mkdir(state.inbox);
});

afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});

async function receipt(items: unknown[], name = "a".repeat(64) + ".json") {
    const file = path.join(state.inbox, RECEIPT_DIR, name);
    await fs.writeFile(file, JSON.stringify({ version: 1, items, finishedAt: new Date().toISOString() }));
    return file;
}

it("单独设置收件目录，无需中转服务器，拒绝未登记的设备", async () => {
    const notify = vi.fn();
    registerDirectInbox({ stopping: () => false, track: (fn) => fn(), notify });
    await writeDeviceConfig({ version: 1, targets: [
        { ...peer, type: "pc", source: "manual", hostKeyFingerprint: "SHA256:test" },
    ] });
    await expect(invoke("direct:configure", "other")).rejects.toThrow();
    expect(await invoke("direct:configure", peer.id)).toMatchObject({ sources: [{ custom: true, peerId: peer.id }] });
    await fs.writeFile(path.join(state.inbox, "实验.txt"), "abc");
    await receipt([{ name: "实验.txt", size: 3 }]);
    expect((await invoke("direct:scan")).received).toBe(1);
    expect(await listTransferHistory()).toMatchObject([{ direction: "receive", fileName: "实验.txt" }]);
    expect(notify).toHaveBeenCalledWith(await listTransferHistory());
    await receipt([{ name: "实验.txt", size: 3 }]);
    expect((await invoke("direct:scan")).received).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(await invoke("direct:configure", peer.id, true)).toEqual({ sources: [], received: 0 });
});

const nas = { id: "nas", name: "家庭存储", host: "nas.local" };

async function setupDevices() {
    registerDirectInbox({ stopping: () => false, track: (fn) => fn(), notify: vi.fn() });
    await writeDeviceConfig({ version: 1, targets: [
        { ...peer, type: "pc", source: "manual", hostKeyFingerprint: "SHA256:first" },
        { ...nas, type: "nas", source: "manual", hostKeyFingerprint: "SHA256:second" },
    ] });
}

it("保留旧版单设备配置，多台设备的同名回执独立记入历史，可单独移除", async () => {
    await setupDevices();
    const first = state.inbox;
    await fs.writeFile(path.join(state.data, "direct.json"), JSON.stringify({ peerId: peer.id, inbox: first }));
    expect((await invoke("direct:scan")).sources).toMatchObject([{ peerId: peer.id, custom: true }]);
    await fs.writeFile(path.join(first, "data.txt"), "abc");
    await receipt([{ name: "data.txt", size: 3 }]);
    state.inbox = path.join(root, "second");
    await fs.mkdir(state.inbox);
    await prepareDirectInbox(state.inbox);
    await fs.writeFile(path.join(state.inbox, "data.txt"), "xyz");
    await receipt([{ name: "data.txt", size: 3 }]);
    const status = await invoke("direct:configure", nas.id);
    expect(status.received).toBe(2);
    expect(status.sources.map((source: { peerId: string }) => source.peerId)).toEqual([peer.id, nas.id]);
    expect((await listTransferHistory()).map((item) => item.targetId).sort()).toEqual(["mac", "nas"]);
    expect((await invoke("direct:scan")).received).toBe(0);
    expect((await invoke("direct:configure", nas.id, true)).sources).toMatchObject([{ peerId: peer.id }]);
    expect(await listTransferHistory()).toHaveLength(2);
});

it("拒绝复用配对目录，单个目录不可用不妨碍其他设备收件", async () => {
    await setupDevices();
    const first = state.inbox;
    await savePeerSettings({ peerId: peer.id, serverId: "relay", side: "A", inbox: first });
    const failed = await invoke("direct:configure", nas.id);
    expect(failed.error).toContain("各自的收件目录");
    expect(failed.sources).toMatchObject([{ peerId: peer.id, custom: false }]);
    state.inbox = path.join(root, "second");
    await fs.mkdir(state.inbox);
    await invoke("direct:configure", nas.id);
    await fs.rename(first, path.join(root, "moved"));
    await fs.writeFile(path.join(state.inbox, "data.txt"), "xyz");
    await receipt([{ name: "data.txt", size: 3 }]);
    const status = await invoke("direct:scan");
    expect(status.received).toBe(1);
    expect(status.sources).toMatchObject([{ peerId: nas.id }, { peerId: peer.id, error: expect.any(String) }]);
    expect(await listTransferHistory()).toMatchObject([{ targetId: nas.id }]);
});

it("忽略普通复制、临时回执、损坏数据、路径越界及大小不符的文件", async () => {
    const { directory } = await prepareDirectInbox(state.inbox);
    await fs.writeFile(path.join(root, "outside.txt"), "abc");
    await fs.writeFile(path.join(state.inbox, "copy.txt"), "abc");
    await receipt([{ name: "copy.txt", size: 3 }], "temporary.part");
    await fs.writeFile(path.join(directory, "b".repeat(64) + ".json"), "{");
    await receipt([
        { name: "../outside.txt", size: 3 }, { name: "..\\outside.txt", size: 3 },
        { name: "copy.txt", size: 7 }, { name: "copy.txt", folderCount: 1, size: 3 },
        { name: RECEIPT_DIR, folderCount: 1, size: 0 },
    ]);
    expect(await commit()).toBe(0);
    expect(await listTransferHistory()).toEqual([]);
    expect(await fs.readFile(path.join(root, "outside.txt"), "utf8")).toBe("abc");
});

it("历史写入失败时保留回执，重试成功后只消费一次", async () => {
    await prepareDirectInbox(state.inbox);
    await fs.writeFile(path.join(state.inbox, "data.bin"), "xyz");
    const file = await receipt([{ name: "data.bin", size: 3 }]);
    await expect(collectDirectReceipts(state.inbox, peer, async () => {
        throw new Error("磁盘忙");
    })).rejects.toThrow("磁盘忙");
    expect((await fs.stat(file)).isFile()).toBe(true);
    expect(await commit()).toBe(1);
    expect(await commit()).toBe(0);
    expect(await listTransferHistory()).toHaveLength(1);
});

it("部分文件稍晚出现时不丢弃同批回执，也不重复登记已入库的文件", async () => {
    await prepareDirectInbox(state.inbox);
    await fs.writeFile(path.join(state.inbox, "a.jpg"), "abc");
    const marker = await receipt([{ name: "a.jpg", size: 3 }, { name: "b.jpg", size: 3 }]);
    expect(await commit()).toBe(1);
    expect(await commit()).toBe(0);
    await fs.writeFile(path.join(state.inbox, "b.jpg"), "xyz");
    expect(await commit()).toBe(1);
    expect(await listTransferHistory()).toHaveLength(2);
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
});
