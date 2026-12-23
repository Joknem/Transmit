import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accessDownload } from "../electron/download-access";
import { observe } from "../electron/inbox-files";
import type { TransferHistoryItem } from "../electron/ipc";
import { collectPhoneNotices, receiptActivation, receiptToast, receiveNotice } from "../electron/receive-notice";

let base: string;
const browser = { openPath: vi.fn(async (_path: string) => ""), showItemInFolder: vi.fn() };

function entry(name: string, id = "cloud-123"): TransferHistoryItem {
    return {
        id, taskId: id, direction: "receive", status: "complete", targetId: "phone",
        targetName: "Android（云端快传）", targetHost: "test", destination: base,
        fileName: name, localFile: path.join(base, name), totalBytes: 3, transferredBytes: 3,
        startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:01:00Z",
    };
}

beforeEach(async () => {
    base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "receive-notice-")));
});

afterEach(async () => {
    vi.useRealTimers();
    vi.clearAllMocks();
    await fs.rm(base, { recursive: true, force: true, maxRetries: 3 });
});

describe("接收通知", () => {
    it("选中最终保存的文件，即使是可执行文件也不直接运行", async () => {
        const item = { ...entry("工具 (1).exe"), fileName: "工具.exe" };
        await fs.writeFile(item.localFile!, "abc");
        const notice = receiveNotice([item])!;
        expect(notice.title).toContain("来自 Android 的文件");
        expect(notice.body).toContain("工具 (1).exe · 3 B");
        expect((await accessDownload({ item }, notice.target.view, browser)).ok).toBe(true);
        expect(browser.showItemInFolder).toHaveBeenCalledWith(item.localFile);
        expect(browser.openPath).not.toHaveBeenCalled();
    });

    it("多选文件只打开一次收件目录", async () => {
        const item = entry("a.txt");
        await fs.writeFile(item.localFile!, "abc");
        const notice = receiveNotice([item, entry("b.txt", "cloud-456")])!;
        expect(notice.body).toContain("2 个文件 · 6 B");
        await accessDownload({ item }, notice.target.view, browser);
        expect(browser.openPath).toHaveBeenCalledExactlyOnceWith(base);
        expect(browser.showItemInFolder).not.toHaveBeenCalled();
    });

    it("直传文件夹直接进入，SFTP 展开的文件夹按实际根目录打开", async () => {
        const item = { ...entry("图集 (1)"), folderCount: 20 };
        await fs.mkdir(path.join(item.localFile!, "子目录"), { recursive: true });
        await accessDownload({ item }, receiveNotice([item])!.target.view, browser);
        expect(browser.openPath).toHaveBeenCalledWith(item.localFile);
        const nested = entry("图集 (1)/子目录/test.jpg");
        await fs.writeFile(nested.localFile!, "abc");
        const notice = receiveNotice([nested, entry("图集 (1)/2.jpg", "b")])!;
        expect(notice.target.view).toBe("root");
        await accessDownload({ item: nested }, notice.target.view, browser);
        expect(browser.openPath).toHaveBeenLastCalledWith(item.localFile);
    });

    it("文件缺失、同名替换、越界、清空历史或系统打开失败时返回失败", async () => {
        const item = entry("文件.txt");
        await fs.writeFile(item.localFile!, "abc");
        const key = (await observe(item.localFile!))!.key;
        await fs.rename(item.localFile!, path.join(base, "moved.txt"));
        expect((await accessDownload({ item, key }, "reveal", browser)).ok).toBe(false);
        await fs.writeFile(item.localFile!, "def");
        expect((await accessDownload({ item, key }, "reveal", browser)).ok).toBe(false);
        expect((await accessDownload(undefined, "reveal", browser)).ok).toBe(false);
        await fs.mkdir(path.join(base, "other"));
        expect((await accessDownload({ item: { ...item, destination: path.join(base, "other") } }, "reveal", browser)).ok).toBe(false);
        expect(browser.showItemInFolder).not.toHaveBeenCalled();
        browser.openPath.mockResolvedValueOnce("denied");
        expect((await accessDownload({ item }, "directory", browser)).ok).toBe(false);
    });

    it("只合并同一设备、同一目录的连续收件", () => {
        vi.useFakeTimers();
        const notify = vi.fn();
        const collect = collectPhoneNotices(notify);
        const a = entry("a");
        const b = entry("b", "second");
        const c = { ...entry("c"), targetId: "other" };
        const d = { ...entry("d"), destination: "other" };
        collect([a]);
        vi.advanceTimersByTime(300);
        collect([b, c, d]);
        vi.advanceTimersByTime(600);
        expect(notify.mock.calls).toEqual([[[a, b]], [[c]], [[d]]]);
        collect([a]);
        vi.advanceTimersByTime(600);
        expect(notify.mock.calls.at(-1)).toEqual([[a]]);
    });

    it("Windows 通知参数只携带记录 ID，转义显示文本，拒绝路径和打开文件操作", () => {
        const notice = receiveNotice([{ ...entry("A&B.jpg"), targetName: "<&>" }])!;
        const xml = receiptToast(notice);
        expect(xml).toContain("A&amp;B.jpg");
        expect(xml).toContain("&lt;&amp;&gt;");
        expect(xml).not.toContain(base);
        const args = xml.match(/launch="([^"]+)"/)![1].replaceAll("&amp;", "&");
        expect(receiptActivation(args)).toEqual(notice.target);
        expect(receiptActivation("receipt=../foo&view=reveal")).toBeUndefined();
        expect(receiptActivation("receipt=cloud-123&view=open")).toBeUndefined();
    });
});
