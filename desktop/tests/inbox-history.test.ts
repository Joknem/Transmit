import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readInbox, stableFiles, observe } from "../electron/inbox-files";
import { clearTransferHistory, historyWithAvailability, listTransferHistory, reconcileInbox,
    recordDirectHistory, relinkDownload } from "../electron/transfer-history";
import { batchSummary, day, deviceKey, entryState, fileKind, groupHistory, groupName } from "../src/history-model";
import type { TransferHistoryItem } from "../electron/ipc";

const state = vi.hoisted(() => ({ data: "" }));
vi.mock("electron", () => ({ app: { getPath: () => state.data } }));
let root: string, inbox: string, pics: string, file: string;
beforeEach(async () => {
    // Windows CI may expose TEMP as a short (8.3) path. Use the canonical test root.
    root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "transmit-scan-"));
    state.data = path.join(root, "app");
    inbox = path.join(root, "Inbox");
    pics = path.join(inbox, "pics");
    file = path.join(pics, "IMG_1.JPG");
    await fs.mkdir(pics, { recursive: true });
    await fs.writeFile(file, "jpg");
});

afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});

const scan = async () => reconcileInbox((await readInbox(inbox)).files);
function receipt(): TransferHistoryItem {
    const time = new Date().toISOString();
    return { id: "direct-1", taskId: "direct-1", direction: "receive", fileName: "IMG_1.JPG",
        totalBytes: 3, transferredBytes: 3, status: "complete", startedAt: time, finishedAt: time,
        localFile: file, destination: pics, targetId: "pc", targetHost: "pc.local", targetName: "电脑" };
}

it("递归扫描跳过临时文件、链接与写入中的文件", async () => {
    const outside = path.join(root, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "outside.txt"), "x");
    await fs.symlink(outside, path.join(inbox, "link"), "junction");
    await Promise.all(["temp.part", ".transmit-inbox-v1", "fake.crdownload", "~$draft.docx",
        "desktop.ini", "tmp.tmp"].map(name => fs.writeFile(path.join(inbox, name), "z")));
    const first = (await readInbox(inbox)).files;
    expect(first.map(item => item.path)).toEqual([file]);
    await fs.appendFile(file, "more");
    const next = (await readInbox(inbox)).files;
    expect(stableFiles(first, next)).toEqual([]);
    expect(stableFiles(next, next)).toHaveLength(1);
});

it("晚到的回执替换补录并保留真实时间与设备，重扫及重放幂等", async () => {
    expect((await scan()).added).toBe(1);
    const [scanned] = await listTransferHistory();
    expect(entryState(scanned, [])).toBe("已补录");
    expect(scanned.targetName).toBe("来源未知");
    const real = receipt();
    expect(await recordDirectHistory([real])).toBe(1);
    expect(await recordDirectHistory([real])).toBe(0);
    expect((await scan()).added).toBe(0);
    expect(await listTransferHistory()).toEqual([real]);
});

it("收件目录内改名、移动、消失、同名替换以及清空后重扫", async () => {
    const real = receipt();
    await recordDirectHistory([real]);
    const renamed = path.join(inbox, "renamed.jpg");
    await fs.rename(file, renamed);
    expect((await scan()).moved).toBe(1);
    expect(await historyWithAvailability()).toMatchObject([{ id: real.id, localFile: renamed,
        destination: inbox, missing: false, finishedAt: real.finishedAt }]);
    await fs.rename(renamed, path.join(root, "outside.jpg"));
    await fs.writeFile(renamed, "jpg");
    expect((await scan()).added).toBe(1);
    const records = await historyWithAvailability();
    expect(records.find(item => item.id === real.id)?.missing).toBe(true);
    expect(records).toHaveLength(2);
    await clearTransferHistory();
    expect((await scan()).added).toBe(0);
    await fs.writeFile(file, "new");
    expect((await scan()).added).toBe(1);
    expect(await listTransferHistory()).toHaveLength(1);
});

it("手动关联校验大小，同一文件不再同时显示为补录", async () => {
    const real = receipt();
    await recordDirectHistory([real]);
    await fs.unlink(file);
    const moved = path.join(inbox, "moved.jpg");
    await fs.writeFile(moved, "shorter");
    expect(await relinkDownload(real.id, (await observe(moved))!)).toBe(false);
    await fs.writeFile(moved, "jpg");
    await scan();
    expect(await relinkDownload(real.id, (await observe(moved))!)).toBe(true);
    expect(await listTransferHistory()).toMatchObject([{ id: real.id, localFile: moved }]);
});

it("文件夹回执排除已有子项，保留之后新增的独立文件", async () => {
    const folder = { ...receipt(), localFile: pics, destination: inbox, folderCount: 1,
        fileName: "pics", finishedAt: new Date(Date.now() + 1000).toISOString() };
    await scan();
    await recordDirectHistory([folder]);
    expect((await scan()).added).toBe(0);
    expect(await listTransferHistory()).toEqual([folder]);
    const incoming = { ...(await observe(file))!, key: "later", created: Date.now() + 2000,
        path: path.join(pics, "new.jpg") };
    expect((await reconcileInbox([incoming])).added).toBe(1);
});

it("159 个媒体文件按目录和本地日期聚合，图片保留原始类型和全部明细", async () => {
    const base = (await observe(file))!;
    const start = new Date(2026, 11, 20, 13).getTime();
    const files = Array.from({ length: 159 }, (_, i) => ({
        ...base, path: path.join(pics, i + (i < 82 ? ".JPG" : i < 158 ? ".CR3" : ".MP4")),
        key: "f" + i, created: start + i * 40000, changed: start + i * 40000,
    }));
    vi.spyOn(Date, "now").mockReturnValue(start + 9000000);
    try {
        expect((await reconcileInbox(files)).added).toBe(159);
        expect((await reconcileInbox(files)).added).toBe(0);
        const entries = await listTransferHistory();
        const groups = groupHistory(entries, []);
        expect(groups).toHaveLength(1);
        expect(groupName(groups[0])).toBe("pics · 159 项");
        expect(batchSummary(groups[0])).toContain("82 JPG · 76 CR3 · 1 MP4");
        expect(day(entries[0].finishedAt)).toBe("2026-12-20");
        expect(entries.filter(item => fileKind(item) === "图片")).toHaveLength(158);
        const phone = "12345678-abcd-1234-bcde-123456789012";
        expect(deviceKey({ ...receipt(), targetId: "phone-" + phone })).toBe("phone:" + phone);
    } finally { vi.restoreAllMocks(); }
});
