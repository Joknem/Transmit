import path from "node:path";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { fileName, publish } from "./phone-transfer.js";
import type { TransferHistoryItem } from "./ipc.js";

export type Delivery = {
    id: string; name: string; size: number; sha: string; sender: string; phone: string; created: number;
};

export async function collectCloudFile(file: Delivery, folder: string, host: string, signal: AbortSignal, ops: {
    existing: (taskId: string) => Promise<boolean>;
    download: (offset: number) => Promise<Response>;
    progress: (bytes: number) => void;
    save: (item: TransferHistoryItem) => Promise<void>;
    ack: () => Promise<void>;
}) {
    const name = typeof file.name === "string" && fileName(encodeURIComponent(file.name));
    if (!name || !/^[a-f0-9-]{36}$/.test(file.id) || !/^[a-f0-9]{64}$/.test(file.sha) ||
        !Number.isSafeInteger(file.size) || file.size < 0 || file.size > 2 * 1024 ** 3)
        throw new Error("云端文件信息无效");
    const taskId = "cloud-" + file.id;
    if (await ops.existing(taskId)) {
        await ops.ack();
        return;
    }
    await fs.mkdir(folder, { recursive: true });
    const temp = path.join(folder, "." + taskId + ".part");
    const existing = await fs.lstat(temp).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
    });
    if (existing && (!existing.isFile() || existing.nlink !== 1 || existing.size > file.size))
        throw new Error("临时文件异常");
    let bytes = existing?.size ?? 0;
    const hash = createHash("sha256");
    if (bytes) {
        for await (const data of createReadStream(temp, { signal })) hash.update(data);
    }
    ops.progress(bytes);
    if (!existing || bytes < file.size) {
        const response = await ops.download(bytes);
        if (!response.ok || !response.body || Number(response.headers.get("content-length")) !== file.size - bytes)
            throw new Error("下载长度不匹配");
        const check = new Transform({
            transform(chunk, _encoding, done) {
                bytes += chunk.length;
                if (bytes > file.size) return done(new Error("文件过长"));
                hash.update(chunk);
                ops.progress(bytes);
                done(null, chunk);
            },
        });
        await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>), check,
            createWriteStream(temp, { flags: existing ? "a" : "wx", mode: 0o600 }), { signal });
    }
    if (bytes !== file.size || hash.digest("hex") !== file.sha) {
        await fs.unlink(temp);
        throw new Error("校验失败");
    }
    signal.throwIfAborted();
    const { finalName, final } = await publish(temp, folder, name);
    const finishedAt = new Date().toISOString();
    try {
        await ops.save({
            id: taskId, taskId, direction: "receive", status: "complete", fileName: finalName,
            totalBytes: bytes, transferredBytes: bytes, localFile: final, destination: folder,
            targetId: "phone-" + file.phone, targetHost: host,
            targetName: file.sender + "（云端快传）",
            startedAt: new Date(file.created).toISOString(), finishedAt,
        });
    } catch (error) {
        // 写历史失败时保留完整临时文件与服务器副本，下次重试。
        await fs.unlink(final);
        throw error;
    }
    await fs.unlink(temp).catch(() => undefined);
    await ops.ack();
}
