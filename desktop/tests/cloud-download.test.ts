import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectCloudFile } from "../electron/cloud-download";
import type { TransferHistoryItem } from "../electron/ipc";

let folder: string;
beforeEach(async () => { folder = await fs.mkdtemp(path.join(os.tmpdir(), "transmit-cloud-")); });
afterEach(async () => { await fs.rm(folder, { recursive: true, force: true }); });

function delivery() {
    const data = "abcdefgh";
    const file = {
        id: randomUUID(), phone: randomUUID(), sender: "Phone", created: Date.now(),
        name: "照片.png", size: data.length, sha: createHash("sha256").update(data).digest("hex"),
    };
    const ops = {
        existing: vi.fn(async (_id: string) => false),
        download: vi.fn(async (offset: number) => new Response(data.slice(offset), {
            headers: { "content-length": String(data.length - offset) },
        })),
        progress: vi.fn(),
        save: vi.fn(async (_entry: TransferHistoryItem) => {}),
        ack: vi.fn(async () => {}),
    };
    return {
        file, ops, data, temp: path.join(folder, ".cloud-" + file.id + ".part"),
        run: () => collectCloudFile(file, folder, "192.0.2.1", new AbortController().signal, ops),
    };
}

it("从已有字节继续，校验整份文件并保留原有同名文件", async () => {
    const { file, ops, temp, run, data } = delivery();
    await fs.writeFile(temp, data.slice(0, 3));
    await fs.writeFile(path.join(folder, file.name), "original");
    await run();
    expect(ops.download).toHaveBeenCalledWith(3);
    expect(ops.save).toHaveBeenCalledWith(expect.objectContaining({
        direction: "receive", taskId: "cloud-" + file.id, fileName: "照片 (1).png", status: "complete",
    }));
    expect(await fs.readFile(path.join(folder, file.name), "utf8")).toBe("original");
    expect(await fs.readFile(path.join(folder, "照片 (1).png"), "utf8")).toBe(data);
    expect(ops.ack).toHaveBeenCalledOnce();
    expect(await fs.readdir(folder)).toHaveLength(2);
});

it("回执失败后只补回执，不重复收件", async () => {
    const { ops, run, file } = delivery();
    ops.ack.mockRejectedValueOnce(new Error("offline"));
    await expect(run()).rejects.toThrow("offline");
    ops.existing.mockImplementation(async id => id === "cloud-" + file.id);
    await run();
    expect(ops.ack).toHaveBeenCalledTimes(2);
    expect(ops.download).toHaveBeenCalledOnce();
    expect(ops.save).toHaveBeenCalledOnce();
    expect(await fs.readdir(folder)).toEqual([file.name]);
});

it("历史写入失败保留校验过的临时文件，重试不重复下载", async () => {
    const { ops, run, temp, data } = delivery();
    ops.save.mockRejectedValueOnce(new Error("disk"));
    await expect(run()).rejects.toThrow("disk");
    expect(ops.ack).not.toHaveBeenCalled();
    expect(await fs.readFile(temp, "utf8")).toBe(data);
    await run();
    expect(ops.download).toHaveBeenCalledOnce();
    expect(ops.ack).toHaveBeenCalledOnce();
});

it("拒绝非法名称和错误摘要，均不发送回执", async () => {
    const { file, ops, run } = delivery();
    file.name = "../photo.png";
    await expect(run()).rejects.toThrow("信息无效");
    expect(ops.download).not.toHaveBeenCalled();
    file.name = "photo.png";
    file.sha = "0".repeat(64);
    await expect(run()).rejects.toThrow("校验失败");
    expect(await fs.readdir(folder)).toEqual([]);
    expect(ops.save).not.toHaveBeenCalled();
    expect(ops.ack).not.toHaveBeenCalled();
});
