import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { SFTPWrapper } from "ssh2";
import type { TransferHistoryItem } from "./ipc.js";
import type { TransferCheckpoint } from "./transfer.js";

export const RECEIPT_DIR = ".transmit-inbox-v1";
const maxBytes = 8 * 1024 * 1024;
const receiptName = /^([a-f0-9]{64})\.json$/;
type Sender = { id: string; name: string; host: string };
type Item = { name: string; size: number; folderCount?: number };

function validName(name: unknown): name is string {
    return typeof name === "string" && !!name && name.length <= 1024 &&
        name !== "." && name !== ".." && name.toLowerCase() !== RECEIPT_DIR &&
        !/[\\/:\x00-\x1f]/.test(name) && !/[. ]$/.test(name);
}

// 只发布已经提交的实际文件名。文件夹按顶层目录聚合，不暴露本机源路径。
export async function publishDirectReceipt(
    sftp: SFTPWrapper,
    destination: string,
    batchId: string,
    completed: TransferCheckpoint[],
) {
    if (!completed.length) return;
    const remote = path.posix.join(destination, RECEIPT_DIR);
    const marker = await promisify(sftp.lstat.bind(sftp))(remote)
        .catch((error: { code?: number }) => {
            if (error.code === 2) return null;
            throw error;
        });
    if (!marker?.isDirectory()) return;
    const items = new Map<string, Item>();
    const hash = createHash("sha256").update(batchId);
    for (const file of completed.slice().sort((a, b) => a.taskId.localeCompare(b.taskId))) {
        if (!file.completed || file.direction !== "send") continue;
        const relative = path.posix.relative(destination, file.finalPath);
        const [name, child] = relative.split("/");
        if (!validName(name)) continue;
        hash.update("\0" + file.taskId);
        const item = items.get(name) ?? { name, size: 0 };
        item.size += file.totalBytes;
        if (child) item.folderCount = (item.folderCount ?? 0) + 1;
        items.set(name, item);
    }
    if (!items.size) return;
    const payload = Buffer.from(JSON.stringify({
        version: 1,
        finishedAt: new Date().toISOString(),
        items: [...items.values()],
    }));
    if (payload.length > maxBytes) throw new Error("直传回执超出大小限制");
    const pending = path.posix.join(remote, randomUUID() + ".part");
    const final = path.posix.join(remote, hash.digest("hex") + ".json");
    await new Promise<void>((resolve, reject) => {
        sftp.writeFile(pending, payload, { flag: "wx", mode: 0o600 }, (error) =>
            error ? reject(error) : resolve());
    });
    await promisify(sftp.rename.bind(sftp))(pending, final);
}

export async function prepareDirectInbox(inbox: string) {
    const base = await fs.realpath(inbox);
    const directory = path.join(base, RECEIPT_DIR);
    try {
        await fs.mkdir(directory, { mode: 0o700 });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (!(await fs.lstat(directory)).isDirectory()) throw new Error("直传回执目录无效");
    return { base, directory };
}

async function readReceipt(
    file: string, base: string, id: string, sender: Sender,
): Promise<{ entries: TransferHistoryItem[]; pending: boolean } | undefined> {
    const attrs = await fs.lstat(file);
    if (!attrs.isFile() || attrs.size > maxBytes) return;
    const data = JSON.parse(await fs.readFile(file, "utf8"));
    if (data?.version !== 1 || !Array.isArray(data.items) ||
        data.items.length > 16_384 || typeof data.finishedAt !== "string" ||
        !Number.isFinite(Date.parse(data.finishedAt))) return;
    const finishedAt = new Date(Math.min(Date.now(), Date.parse(data.finishedAt))).toISOString();
    const entries: TransferHistoryItem[] = [];
    let pending = false;
    for (const item of data.items) {
        if (!validName(item?.name) || !Number.isSafeInteger(item.size) || item.size < 0) continue;
        const folder = item.folderCount !== undefined;
        if (folder && (!Number.isSafeInteger(item.folderCount) ||
            item.folderCount < 1 || item.folderCount > 16_384)) continue;
        const localFile = path.join(base, item.name);
        const stat = await fs.lstat(localFile).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return null;
            throw error;
        });
        // 回执来自外部，仅允许收件目录的普通文件或真实目录，不跟随链接。
        if (!stat || (!folder && stat.isFile() && stat.size !== item.size)) {
            // Delay consumption for a briefly unavailable sibling. The already committed
            // items have stable task IDs, so rereading this receipt is idempotent.
            if (Date.now() - attrs.mtimeMs < 300_000) pending = true;
            continue;
        }
        if (folder ? !stat.isDirectory() : !stat.isFile()) continue;
        const taskId = "direct-" + id + "-" + createHash("sha256").update(sender.id).update("\0").update(item.name).digest("hex");
        entries.push({
            id: taskId, taskId, direction: "receive", status: "complete",
            fileName: item.name, totalBytes: item.size, transferredBytes: item.size,
            targetId: sender.id, targetName: sender.name + "（局域网直传）",
            targetHost: sender.host, destination: base, localFile,
            ...(folder ? { folderCount: item.folderCount } : {}),
            startedAt: finishedAt, finishedAt,
        });
    }
    return { entries, pending };
}

export async function collectDirectReceipts(
    inbox: string, sender: Sender,
    commit: (entries: TransferHistoryItem[]) => Promise<number>,
) {
    const { base, directory } = await prepareDirectInbox(inbox);
    let received = 0;
    for (const file of await fs.readdir(directory, { withFileTypes: true })) {
        const match = receiptName.exec(file.name);
        if (!file.isFile() || !match) continue;
        const location = path.join(directory, file.name);
        let receipt: Awaited<ReturnType<typeof readReceipt>>;
        try {
            receipt = await readReceipt(location, base, match[1], sender);
        } catch (error) {
            if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") continue;
            throw error;
        }
        if (!receipt?.entries.length) continue;
        received += await commit(receipt.entries);
        if (receipt.pending) continue;
        // 先落盘再消费；崩溃重放时按稳定任务 ID 去重。
        await fs.unlink(location).catch(() => undefined);
    }
    return received;
}
