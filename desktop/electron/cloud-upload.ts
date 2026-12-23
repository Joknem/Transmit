import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { processTransferScheduler } from "./transfer-scheduler.js";
import type { PickedFilePayload, SendFilesResponse, TransferProgressEvent, TransferHistoryItem } from "./ipc.js";

type Phone = { id: string; name: string };
type Job = {
    file: PickedFilePayload;
    bytes: number;
    paused: boolean;
    wake?: () => void;
    finalizing: boolean;
    controller: AbortController;
};
type Options = {
    origin: string;
    auth: string;
    phone: Phone;
    progress: (event: TransferProgressEvent) => void;
    save: (item: TransferHistoryItem) => Promise<void>;
};

class UploadError extends Error {}
const limit = 2 * 1024 ** 3;
const chunk = 4 * 1024 ** 2;

function report(job: Job, ops: Options, status: TransferProgressEvent["status"], speed = 0, errorMessage?: string) {
    ops.progress({ id: job.file.id, status, totalBytes: job.file.size, transferredBytes: job.bytes,
        speedBytesPerSecond: speed, errorMessage });
}

async function send(job: Job, ops: Options) {
    const { file, controller: { signal } } = job;
    async function post(route: string, value: object, cancel = signal) {
        const binary = value instanceof Uint8Array;
        const response = await fetch(ops.origin + "/api/send/" + route, {
            method: binary ? "PUT" : "POST", redirect: "error",
            headers: { Authorization: "Bearer " + ops.auth,
                "Content-Type": binary ? "application/octet-stream" : "application/json" },
            signal: AbortSignal.any([cancel, AbortSignal.timeout(route.startsWith("discard") ? 5000 : 120000)]),
            body: binary ? new Uint8Array(value) : JSON.stringify(value),
        });
        const result = await response.json();
        if (!response.ok) {
            if (response.status >= 500 || response.status === 429) throw new Error();
            throw new UploadError(result.error || "云端拒绝投递");
        }
        return result;
    }
    const startedAt = new Date().toISOString();
    let status: TransferHistoryItem["status"] = "failed";
    let message: string | undefined;
    try {
        for (let attempt = 0; ; attempt++) {
            try {
                const check = async () => {
                    const stat = await fs.lstat(file.path);
                    if (!stat.isFile() || stat.size !== file.size || stat.mtime.toISOString() !== file.modifiedAt)
                        throw new UploadError("文件已变更，请重新选择");
                };
                await check();
                signal.throwIfAborted();
                const start = await post("begin", { phone: ops.phone.id, id: file.id, name: file.name, size: file.size });
                if (start.phase === "ready" || start.phase === "received") break;
                if (start.phase !== "uploading" || !Number.isSafeInteger(start.offset) || start.offset < 0 || start.offset > file.size)
                    throw new UploadError("续传位置无效");
                job.bytes = start.offset;
                const source = await fs.open(file.path, "r");
                const hash = createHash("sha256");
                try {
                    let at = 0;
                    const buffer = Buffer.alloc(Math.min(chunk, file.size));
                    while (at < file.size) {
                        signal.throwIfAborted();
                        if (job.paused) await new Promise<void>(resolve => { job.wake = resolve; });
                        signal.throwIfAborted();
                        const end = at < job.bytes ? job.bytes : file.size;
                        const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, end - at), at);
                        if (!bytesRead) throw new UploadError("读取文件失败");
                        const data = buffer.subarray(0, bytesRead);
                        hash.update(data);
                        if (at >= job.bytes) {
                            const time = Date.now();
                            const { offset } = await post("part/" + file.id + "/" + at, data);
                            if (offset !== at + bytesRead) throw new Error();
                            job.bytes = offset;
                            report(job, ops, job.paused ? "paused" : "running", Math.round(bytesRead * 1000 / Math.max(1, Date.now() - time)));
                        }
                        at += bytesRead;
                    }
                    await check();
                } finally { await source.close(); }
                if (job.paused) await new Promise<void>(resolve => { job.wake = resolve; });
                signal.throwIfAborted();
                job.finalizing = true;
                report(job, ops, "verifying");
                await post("finish/" + file.id, { sha: hash.digest("hex") });
                break;
            } catch (error) {
                if (signal.aborted || error instanceof UploadError || attempt >= 2) throw error;
                await delay(1000 * (attempt + 1), undefined, { signal });
            }
        }
        job.bytes = file.size;
        status = "complete";
    } catch (error) {
        status = signal.aborted ? "canceled" : "failed";
        message = signal.aborted ? undefined : error instanceof UploadError ? error.message : "未能完成云端投递，请检查文件和网络后重新发送";
        await post("discard/" + file.id, {}, AbortSignal.timeout(5000)).catch(() => undefined);
    }
    try {
        await ops.save({
            id: file.id, taskId: file.id, direction: "send", status, fileName: file.name,
            totalBytes: file.size, transferredBytes: job.bytes, targetId: "phone:" + ops.phone.id,
            targetName: ops.phone.name, targetHost: new URL(ops.origin).hostname,
            ...(status === "complete" ? { destination: "phone://pending" } : {}),
            ...(message ? { errorMessage: message } : {}), startedAt, finishedAt: new Date().toISOString(),
        });
    } catch { message = "无法写入手机投递记录，请在手机确认收件情况"; }
    report(job, ops, status, 0, message);
    return message ?? (status === "canceled" ? "投递已取消" : undefined);
}

export class CloudUploads {
    private readonly picks = new Map<string, PickedFilePayload>();
    private readonly jobs = new Map<string, { job: Job; ops: Options }>();

    remember(files: PickedFilePayload[]) {
        for (const file of files) this.picks.set(file.id, file);
        while (this.picks.size > 10000) this.picks.delete(this.picks.keys().next().value!);
        return files;
    }

    control(id: string, action: "pause" | "resume" | "cancel") {
        const entry = this.jobs.get(id);
        if (!entry) return;
        const { job, ops } = entry;
        if (job.finalizing) return { ok: false, message: "正在确认投递，请稍候" };
        if (action === "cancel") {
            job.controller.abort();
            processTransferScheduler.cancel(id);
        }
        job.paused = action === "pause";
        if (!job.paused) job.wake?.();
        if (action !== "cancel") report(job, ops, job.paused ? "paused" : "running");
        return { ok: true };
    }

    stop() {
        for (const [id, { job }] of this.jobs) {
            job.paused = false;
            job.controller.abort();
            processTransferScheduler.cancel(id);
            job.wake?.();
        }
    }

    async start(ids: string[], ops: Options): Promise<SendFilesResponse> {
        if (!Array.isArray(ids) || !ids.length || ids.length > 5000 || new Set(ids).size !== ids.length ||
            ids.some(id => !this.picks.has(id) || this.jobs.has(id)))
            return { ok: false, taskIds: [], message: "请重新选择文件，每批最多 5000 个" };
        const files = ids.map(id => this.picks.get(id)!);
        if (files.some(file => file.size > limit))
            return { ok: false, taskIds: [], message: "手机快传单文件上限为 2 GB" };
        const results = await Promise.all(files.map(async file => {
            const job: Job = { file, paused: false, bytes: 0, controller: new AbortController(), finalizing: false };
            this.jobs.set(file.id, { job, ops });
            this.picks.delete(file.id);
            try {
                const permit = await processTransferScheduler.acquire("phone-uploads", file.id);
                if (!permit) {
                    report(job, ops, "canceled");
                    return "投递已取消";
                }
                try {
                    report(job, ops, job.paused ? "paused" : "running");
                    return await send(job, ops);
                } finally { permit.release(); }
            } finally { this.jobs.delete(file.id); }
        }));
        const message = results.find(Boolean);
        return { ok: !message, taskIds: ids, message };
    }
}
