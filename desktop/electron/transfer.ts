import { spawn } from "node:child_process";
import type {
    SendFilesRequest,
    SendFilesResponse,
    TransferFilePayload,
    TransferProgressEvent,
} from "./ipc.js";

type EmitTransferUpdate = (update: TransferProgressEvent) => void;

function emitStatus(
    file: TransferFilePayload,
    status: TransferProgressEvent["status"],
    emitUpdate: EmitTransferUpdate,
) {
    emitUpdate({
        id: file.id,
        transferredBytes: status === "complete" ? file.size : 0,
        totalBytes: file.size,
        speedBytesPerSecond: 0,
        status,
    });
}

function runScp(args: string[]) {
    return new Promise<void>((resolve, reject) => {
        const child = spawn("scp", args, {
            stdio: ["ignore", "ignore", "pipe"],
        });

        let errorText = "";

        child.stderr.setEncoding("utf-8");
        child.stderr.on("data", (chunk) => {
            errorText += chunk;
        });

        child.on("error", reject);

        child.on("close", (code) => {
            if (code === 0) {
                resolve();
                return;
            }

            reject(
                new Error(
                    errorText.trim() || `scp 退出，状态码：${code ?? "未知"}`,
                ),
            );
        });
    });
}

async function sendOneFileWithScp(
    request: SendFilesRequest,
    file: TransferFilePayload,
    emitUpdate: EmitTransferUpdate,
) {
    const port = request.port ?? 22;
    const dest = request.dest?.trim() || "~/";
    const remoteTarget = `${request.host}:${dest}`;

    emitStatus(file, "running", emitUpdate);

    await runScp([
        "-P",
        String(port),
        file.path,
        remoteTarget,
    ]);

    emitStatus(file, "complete", emitUpdate);
}

export async function sendFilesWithScp(
    request: SendFilesRequest,
    emitUpdate: EmitTransferUpdate,
): Promise<SendFilesResponse> {
    const failedFiles: string[] = [];

    for (const file of request.files) {
        try {
            await sendOneFileWithScp(request, file, emitUpdate);
        } catch (error) {
            console.log("[transfer failed]", file.name, error);
            failedFiles.push(file.name);
            emitStatus(file, "failed", emitUpdate);
        }
    }

    return {
        ok: failedFiles.length === 0,
        taskIds: request.files.map((file) => file.id),
        message:
            failedFiles.length > 0
                ? `传输失败：${failedFiles.join(", ")}`
                : undefined,
    };
}