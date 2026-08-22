import {
    app,
    BrowserWindow,
    dialog,
    ipcMain,
    shell,
    type MessageBoxOptions,
} from "electron";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import {
    flushDeviceConfig,
    mutateDeviceConfig,
    readDeviceConfig,
    type TargetConfigRecord,
} from "./device-config.js";
import { inspectDroppedPaths } from "./dropped-files.js";
import { setDurableJsonEventListener } from "./durable-json.js";
import {
    flushDiagnosticLogs,
    getDiagnosticLogDirectory,
    initializeDiagnosticLogging,
    logDiagnostic,
} from "./diagnostic-log.js";
import type {
    AuthorizeSshKeyRequest,
    BrowseRemoteDirectoryRequest,
    BrowseRemoteDirectoryResponse,
    ClearTransferHistoryResponse,
    CreateTargetRequest,
    CreateTargetResponse,
    DeleteTargetRequest,
    DeleteTargetResponse,
    DiscardRecoverableTransfersRequest,
    DownloadFilesRequest,
    DownloadFilesResponse,
    InspectDroppedPathsRequest,
    InspectDroppedPathsResponse,
    ListRecoverableTransfersResponse,
    OpenLocalPathRequest,
    OpenLocalPathResponse,
    PickedFilePayload,
    PickDownloadDirectoryResponse,
    PickSshIdentityResponse,
    PrepareRemoteDownloadRequest,
    PrepareRemoteDownloadResponse,
    RecoverTransfersRequest,
    SendFilesRequest,
    SendFilesResponse,
    SshAuthenticationRequest,
    SshAuthenticationResponse,
    TargetPayload,
    TargetType,
    TransferControlRequest,
    TransferControlResponse,
    TransferHistoryItem,
    TransferHistoryStatus,
    TransferFilePayload,
    TransferProgressEvent,
    UpdateTargetRequest,
    UpdateTargetResponse,
} from "./ipc.js";
import {
    authorizeSshKey,
    inspectSshIdentity,
    testSshAuthentication,
} from "./ssh-auth.js";
import { classifyTransferError } from "./transfer-errors.js";
import {
    readUserSshTargets,
    type SshConfigTarget,
} from "./ssh-config.js";
import {
    browseRemoteDirectory,
    cancelTransfer,
    downloadFilesWithSftp,
    interruptActiveTransfers,
    isTransferActive,
    pauseTransfer,
    prepareRemoteDownload,
    resumeTransfer,
    sendFilesWithSftp,
    type TransferCheckpoint,
    type TransferReliabilityOptions,
} from "./transfer.js";
import {
    clearTransferHistory,
    flushTransferHistory,
    listTransferHistory,
    recordTransferHistory,
} from "./transfer-history.js";
import {
    createTransferJournalBatch,
    discardRecoverableTransferTasks,
    findTransferJournalBatches,
    flushTransferJournal,
    getTransferJournalBatch,
    listRecoverableTransfers,
    listTransferJournalBatches,
    markUnfinishedTransfersInterrupted,
    reconcileTransferJournalTask,
    removeTransferJournalBatchIfFinalized,
    updateTransferJournalLayout,
    updateTransferJournalTask,
    type PersistedTransferTask,
    type TransferJournalBatch,
} from "./transfer-journal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const devServerUrl = "http://127.0.0.1:5173";

app.setName("Transmit");
if (process.platform === "win32") {
    app.setAppUserModelId("dev.joknem.transmit");
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
let activeTransferOperations = 0;
const activeTransferPromises = new Set<Promise<unknown>>();
let allowExitWithActiveTransfers = false;
let isPreparingToExit = false;
let exitPreparationPromise: Promise<void> | undefined;
let closeConfirmationPromise: Promise<void> | undefined;
const claimedTransferTaskIds = new Set<string>();
let recoveryOperationQueue: Promise<void> = Promise.resolve();

async function trackActiveTransfer<T>(operation: () => Promise<T>) {
    activeTransferOperations += 1;
    const operationPromise = Promise.resolve().then(operation);
    activeTransferPromises.add(operationPromise);
    try {
        return await operationPromise;
    } finally {
        activeTransferOperations -= 1;
        activeTransferPromises.delete(operationPromise);
    }
}

function enqueueRecoveryOperation<T>(operation: () => Promise<T>) {
    const result = recoveryOperationQueue.then(operation, operation);
    recoveryOperationQueue = result.then(
        () => undefined,
        () => undefined,
    );
    return result;
}

function hasActiveTransfers() {
    return (
        activeTransferOperations > 0 ||
        activeTransferPromises.size > 0 ||
        claimedTransferTaskIds.size > 0
    );
}

async function waitForTransferOperations() {
    const pendingOperations = [
        ...activeTransferPromises,
        recoveryOperationQueue,
    ];
    await Promise.allSettled(pendingOperations);
}

function prepareForExit() {
    if (exitPreparationPromise) {
        return exitPreparationPromise;
    }

    isPreparingToExit = true;
    exitPreparationPromise = (async () => {
        let interruptedIds: string[] = [];
        try {
            interruptedIds = interruptActiveTransfers();
        } catch (error) {
            reportDiagnostic(
                "error",
                "transfer",
                "exit-interrupt-failed",
                { error },
            );
        }
        if (interruptedIds.length > 0) {
            reportDiagnostic(
                "warn",
                "application",
                "transfers-interrupted-for-exit",
                { transferIds: interruptedIds },
            );
        }

        await waitForTransferOperations();

        await markUnfinishedTransfersInterrupted().catch((error) => {
            reportDiagnostic(
                "error",
                "persistence",
                "exit-journal-interrupt-failed",
                { error },
            );
        });

        const flushResults = await Promise.allSettled([
            flushDeviceConfig(),
            flushTransferHistory(),
            flushTransferJournal(),
        ]);
        flushResults.forEach((result, index) => {
            if (result.status === "rejected") {
                reportDiagnostic(
                    "error",
                    "persistence",
                    "exit-flush-failed",
                    {
                        store: ["config", "history", "journal"][index],
                        error: result.reason,
                    },
                );
            }
        });
        await flushDiagnosticLogs().catch(() => undefined);
    })();
    return exitPreparationPromise;
}

async function finishApplicationExit() {
    try {
        await prepareForExit();
    } catch (error) {
        reportDiagnostic("error", "application", "exit-preparation-failed", {
            error,
        });
        await flushDiagnosticLogs().catch(() => undefined);
    } finally {
        allowExitWithActiveTransfers = true;
        app.quit();
    }
}

function requestApplicationExit(window?: BrowserWindow) {
    if (closeConfirmationPromise || isPreparingToExit) {
        return;
    }

    const options: MessageBoxOptions = {
        type: "warning",
        title: "传输尚未完成",
        message: "仍有文件正在传输",
        detail: "现在退出会中断未完成的传输。是否退出 Transmit？",
        buttons: ["继续传输", "退出应用"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
    };
    const confirmation =
        window && !window.isDestroyed()
            ? dialog.showMessageBox(window, options)
            : dialog.showMessageBox(options);
    closeConfirmationPromise = confirmation
        .then(async ({ response }) => {
            if (response === 1) {
                await finishApplicationExit();
            }
        })
        .finally(() => {
            closeConfirmationPromise = undefined;
        });
}

function isTargetType(type: string): type is TargetType {
    return type === "pc" || type === "nas" || type === "smartphone";
}

function mapTargetToDevice(
    target: TargetConfigRecord,
    state: TargetPayload["state"],
): TargetPayload {
    const detail = target.username
        ? `${target.username}@${target.host}`
        : target.host;
    return {
        id: target.id,
        name: target.name,
        detail,
        state,
        type: target.type,
        accent: target.source === "ssh-import" ? "indigo" : "green",
        host: target.host,
        port: target.port,
        username: target.username,
        identityFile: target.identityFile,
        hostKeyFingerprint: target.hostKeyFingerprint,
        dest: target.destination,
        source: target.source,
        sshAlias: target.sshAlias,
    };
}

function mapSshTargetToDevice(
    target: SshConfigTarget,
    state: TargetPayload["state"],
): TargetPayload {
    const resolvedHost = target.hostName ?? target.alias;
    return {
        id: `ssh:${target.alias}`,
        name: target.alias,
        detail: target.user ? `${target.user}@${resolvedHost}` : resolvedHost,
        state,
        type: "pc",
        accent: "indigo",
        host: resolvedHost,
        port: target.port,
        username: target.user,
        identityFile: target.identityFile,
        source: "ssh-import",
        sshAlias: target.alias,
    };
}

type TargetRecord = {
    payload: TargetPayload;
    checkHost: string;
    checkPort: number;
};

async function readTargetRecords(): Promise<TargetRecord[]> {
    const config = await readDeviceConfig();
    return config.targets.map((target) => ({
        payload: mapTargetToDevice(target, "离线"),
        checkHost: target.host,
        checkPort: target.port ?? 22,
    }));
}

ipcMain.handle("targets:list", async () => {
    const records = await readTargetRecords();
    return records.map((record) => record.payload);
});

ipcMain.handle("targets:ssh-candidates", async () => {
    const [config, sshTargets] = await Promise.all([
        readDeviceConfig(),
        readUserSshTargets(),
    ]);
    const importedAliases = new Set(
        config.targets.flatMap((target) =>
            target.sshAlias ? [target.sshAlias.toLowerCase()] : [],
        ),
    );
    const existingNames = new Set(
        config.targets.map((target) => target.name.toLowerCase()),
    );

    return sshTargets
        .filter(
            (target) =>
                !importedAliases.has(target.alias.toLowerCase()) &&
                !existingNames.has(target.alias.toLowerCase()),
        )
        .map((target) => mapSshTargetToDevice(target, "离线"));
});

function checkTcpConnection(host: string, port = 22, timeoutMs = 1200) {
    return new Promise<boolean>((resolve) => {
        const socket = net.createConnection({ host, port });
        const finish = (online: boolean) => {
            socket.removeAllListeners();
            socket.destroy();
            resolve(online);
        };
        socket.setTimeout(timeoutMs);
        socket.once("connect", () => finish(true));
        socket.once("timeout", () => finish(false));
        socket.once("error", () => finish(false));
    });
}

ipcMain.handle("targets:check", async () => {
    const records = await readTargetRecords();
    return Promise.all(
        records.map(async (record) => {
            const online = await checkTcpConnection(
                record.checkHost,
                record.checkPort,
            );
            return {
                ...record.payload,
                state: online ? "在线" : "离线",
            } satisfies TargetPayload;
        }),
    );
});

function createTargetConfig(
    request: CreateTargetRequest,
    currentTarget?: TargetConfigRecord,
) {
    const name = request.name.trim();
    const host = request.host.trim();
    const dest = request.dest?.trim();
    const username = request.username?.trim();
    const identityFile = request.identityFile?.trim();
    const hostKeyFingerprint = request.hostKeyFingerprint?.trim();
    const sshAlias = request.sshAlias?.trim();
    const port = request.port;

    if (!name) {
        return { ok: false as const, message: "设备名称不能为空" };
    }

    if (!host) {
        return { ok: false as const, message: "Host 不能为空" };
    }

    if (!isTargetType(request.type)) {
        return { ok: false as const, message: "设备类型无效" };
    }

    if (
        port !== undefined &&
        (!Number.isInteger(port) || port < 1 || port > 65535)
    ) {
        return {
            ok: false as const,
            message: "端口必须在 1 到 65535 之间",
        };
    }

    return {
        ok: true as const,
        target: {
            id: currentTarget?.id ?? crypto.randomUUID(),
            name,
            host,
            type: request.type,
            source:
                request.source ?? currentTarget?.source ?? "manual",
            ...(port === undefined ? {} : { port }),
            ...(username ? { username } : {}),
            ...(identityFile ? { identityFile } : {}),
            ...(hostKeyFingerprint ? { hostKeyFingerprint } : {}),
            ...(dest ? { destination: dest } : {}),
            ...(sshAlias
                ? { sshAlias }
                : currentTarget?.sshAlias
                  ? { sshAlias: currentTarget.sshAlias }
                  : {}),
        } satisfies TargetConfigRecord,
    };
}

function hasDuplicateTargetName(
    targets: TargetConfigRecord[],
    name: string,
    excludedId?: string,
) {
    const normalizedName = name.toLowerCase();
    return targets.some(
        (target) =>
            target.id !== excludedId &&
            target.name.toLowerCase() === normalizedName,
    );
}

ipcMain.handle(
    "targets:create",
    async (
        _event,
        request: CreateTargetRequest,
    ): Promise<CreateTargetResponse> => {
        if (isPreparingToExit) {
            return { ok: false, message: "应用正在退出" };
        }
        const result = createTargetConfig(request);
        if (!result.ok) {
            return result;
        }

        return mutateDeviceConfig((config): CreateTargetResponse => {
            if (hasDuplicateTargetName(config.targets, result.target.name)) {
                return { ok: false, message: "设备名称已存在" };
            }

            config.targets.push(result.target);
            return {
                ok: true,
                target: mapTargetToDevice(result.target, "离线"),
            };
        });
    },
);

ipcMain.handle(
    "targets:update",
    async (
        _event,
        request: UpdateTargetRequest,
    ): Promise<UpdateTargetResponse> => {
        if (isPreparingToExit) {
            return { ok: false, message: "应用正在退出" };
        }
        const targetId = request.id.trim();

        if (!targetId) {
            return { ok: false, message: "目标名称不能为空" };
        }

        return mutateDeviceConfig((config): UpdateTargetResponse => {
            const currentTarget = config.targets.find(
                (target) => target.id === targetId,
            );

            if (!currentTarget) {
                return { ok: false, message: "目标不存在" };
            }

            const result = createTargetConfig(request, currentTarget);
            if (!result.ok) {
                return result;
            }

            if (
                hasDuplicateTargetName(
                    config.targets,
                    result.target.name,
                    targetId,
                )
            ) {
                return { ok: false, message: "设备名称已存在" };
            }

            config.targets = config.targets.map((target) =>
                target.id === targetId ? result.target : target,
            );
            return {
                ok: true,
                target: mapTargetToDevice(result.target, "离线"),
            };
        });
    },
);

ipcMain.handle(
    "targets:delete",
    async (
        _event,
        request: DeleteTargetRequest,
    ): Promise<DeleteTargetResponse> => {
        if (isPreparingToExit) {
            return { ok: false, message: "应用正在退出" };
        }
        const targetId = request.id.trim();
        if (!targetId) {
            return { ok: false, message: "目标名称不能为空" };
        }

        return mutateDeviceConfig((config): DeleteTargetResponse => {
            if (!config.targets.some((target) => target.id === targetId)) {
                return { ok: false, message: "目标不存在" };
            }

            config.targets = config.targets.filter(
                (target) => target.id !== targetId,
            );
            if (config.defaultTargetId === targetId) {
                delete config.defaultTargetId;
            }

            return { ok: true };
        });
    },
);

ipcMain.handle("files:pick", async (): Promise<PickedFilePayload[]> => {
    const result = await dialog.showOpenDialog({
        properties: ["openFile", "multiSelections"],
    });

    if (result.canceled) {
        return [];
    }

    return Promise.all(
        result.filePaths.map(async (filePath): Promise<PickedFilePayload> => {
            const stat = await fs.stat(filePath);
            return {
                id: crypto.randomUUID(),
                name: path.basename(filePath),
                size: stat.size,
                path: filePath,
                modifiedAt: stat.mtime.toISOString(),
            };
        }),
    );
});

ipcMain.handle(
    "files:inspect-dropped",
    (
        _event,
        request: InspectDroppedPathsRequest,
    ): Promise<InspectDroppedPathsResponse> => inspectDroppedPaths(request),
);

ipcMain.handle(
    "ssh-auth:pick-identity",
    async (): Promise<PickSshIdentityResponse> => {
        const result = await dialog.showOpenDialog({
            title: "选择 SSH 私钥或公钥",
            defaultPath: path.join(os.homedir(), ".ssh"),
            properties: ["openFile", "showHiddenFiles"],
            filters: [{ name: "SSH 密钥", extensions: ["*"] }],
        });
        if (result.canceled || result.filePaths.length === 0) {
            return { ok: false };
        }

        try {
            const identity = await inspectSshIdentity(result.filePaths[0]);
            return { ok: true, identity: identity.summary };
        } catch (error) {
            return {
                ok: false,
                message:
                    error instanceof Error
                        ? error.message
                        : "无法读取 SSH 密钥",
            };
        }
    },
);

ipcMain.handle(
    "ssh-auth:test",
    (
        _event,
        request: SshAuthenticationRequest,
    ): Promise<SshAuthenticationResponse> => testSshAuthentication(request),
);

ipcMain.handle(
    "ssh-auth:authorize",
    (
        _event,
        request: AuthorizeSshKeyRequest,
    ): Promise<SshAuthenticationResponse> => authorizeSshKey(request),
);


function sendTransferUpdate(update: TransferProgressEvent) {
    BrowserWindow.getAllWindows().forEach((window) => {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
            window.webContents.send("transfer:update", update);
        }
    });
}

function reportDiagnostic(
    level: "info" | "warn" | "error",
    scope: string,
    event: string,
    details?: unknown,
) {
    void logDiagnostic(level, scope, event, details).catch(() => undefined);
}

function isTransferHistoryStatus(
    status: TransferProgressEvent["status"],
): status is TransferHistoryStatus {
    return (
        status === "complete" ||
        status === "failed" ||
        status === "canceled"
    );
}

type HistoryEmitterOptions = {
    batchId?: string;
    startedAt?: string;
    files: TransferFilePayload[];
    direction: TransferHistoryItem["direction"];
    targetId: string;
    targetName: string;
    targetHost: string;
    destination?: string;
};

function createHistoryEmitter(options: HistoryEmitterOptions) {
    const startedAt = options.startedAt ?? new Date().toISOString();
    let writeQueue: Promise<void> = Promise.resolve();
    let writeFailed = false;
    const filesById = new Map(
        options.files.map((file) => [file.id, file] as const),
    );
    const lastPersistedUpdates = new Map<
        string,
        { at: number; transferredBytes: number; status: TransferProgressEvent["status"] }
    >();

    const queueWrite = (operation: () => Promise<unknown>) => {
        writeQueue = writeQueue.then(async () => {
            try {
                await operation();
            } catch (error) {
                writeFailed = true;
                reportDiagnostic("error", "persistence", "transfer-update-failed", {
                    error,
                });
            }
        });
    };

    return {
        emit(update: TransferProgressEvent) {
            const terminal = isTransferHistoryStatus(update.status);
            if (!terminal) {
                sendTransferUpdate(update);
            }

            const file = filesById.get(update.id);
            if (!file) {
                if (terminal) {
                    sendTransferUpdate(update);
                }
                return;
            }

            const now = Date.now();
            const previous = lastPersistedUpdates.get(update.id);
            const statusChanged = previous?.status !== update.status;
            const progressAdvanced =
                !previous ||
                Math.abs(update.transferredBytes - previous.transferredBytes) >=
                    4 * 1024 * 1024;
            const intervalElapsed = !previous || now - previous.at >= 1_000;
            const shouldPersistJournal =
                options.batchId &&
                (statusChanged ||
                    progressAdvanced ||
                    intervalElapsed ||
                    terminal);
            if (
                shouldPersistJournal
            ) {
                lastPersistedUpdates.set(update.id, {
                    at: now,
                    transferredBytes: update.transferredBytes,
                    status: update.status,
                });
                if (!terminal) {
                    queueWrite(async () => {
                        const updated = await updateTransferJournalTask(
                            options.batchId!,
                            update.id,
                            {
                                status: update.status,
                                transferredBytes: update.transferredBytes,
                                ...(update.errorMessage
                                    ? { errorMessage: update.errorMessage }
                                    : {}),
                                ...(update.errorCode
                                    ? { errorCode: update.errorCode }
                                    : {}),
                                ...(update.retryable === undefined
                                    ? {}
                                    : { retryable: update.retryable }),
                            },
                        );
                        if (!updated) {
                            throw new Error(
                                "传输恢复记录中的任务不存在",
                            );
                        }
                    });
                }
            }

            if (statusChanged) {
                reportDiagnostic(
                    terminal ? "info" : update.status === "interrupted" ? "warn" : "info",
                    "transfer",
                    "status-changed",
                    {
                        transferId: update.id,
                        targetId: options.targetId,
                        direction: options.direction,
                        status: update.status,
                        errorCode: update.errorCode,
                    },
                );
            }

            if (terminal) {
                queueWrite(async () => {
                    const finishedAt = new Date().toISOString();
                    if (options.batchId) {
                        const updated = await updateTransferJournalTask(
                            options.batchId,
                            update.id,
                            {
                                status: update.status,
                                transferredBytes: update.transferredBytes,
                                ...(update.errorMessage
                                    ? { errorMessage: update.errorMessage }
                                    : {}),
                                ...(update.errorCode
                                    ? { errorCode: update.errorCode }
                                    : {}),
                                ...(update.retryable === undefined
                                    ? {}
                                    : { retryable: update.retryable }),
                            },
                        );
                        if (!updated) {
                            throw new Error(
                                "传输恢复记录中的任务不存在",
                            );
                        }
                    }
                    await recordTransferHistory({
                        id: crypto.randomUUID(),
                        taskId: update.id,
                        direction: options.direction,
                        fileName: file.relativePath ?? file.name,
                        totalBytes: update.totalBytes,
                        transferredBytes: update.transferredBytes,
                        targetId: options.targetId,
                        targetName: options.targetName,
                        targetHost: options.targetHost,
                        ...(options.destination
                            ? { destination: options.destination }
                            : {}),
                        status: update.status as TransferHistoryStatus,
                        ...(update.errorMessage
                            ? { errorMessage: update.errorMessage }
                            : {}),
                        startedAt,
                        finishedAt,
                    });
                    if (options.batchId) {
                        const updated = await updateTransferJournalTask(
                            options.batchId,
                            update.id,
                            { historyRecordedAt: finishedAt },
                        );
                        if (!updated) {
                            throw new Error("无法确认传输历史已写入");
                        }
                    }
                });
                queueWrite(async () => sendTransferUpdate(update));
            }
        },
        waitForWrites: () => writeQueue,
        hasWriteFailure: () => writeFailed,
    };
}

function getTransferCheckpoint(
    direction: TransferCheckpoint["direction"],
    task: PersistedTransferTask,
): TransferCheckpoint | undefined {
    if (!task.finalPath || !task.temporaryPath) {
        return undefined;
    }
    return {
        taskId: task.id,
        direction,
        finalPath: task.finalPath,
        temporaryPath: task.temporaryPath,
        transferredBytes: task.transferredBytes,
        totalBytes: task.totalBytes,
        sourceSize: task.sourceSize ?? task.totalBytes,
        ...(task.sourceModifiedAt
            ? { sourceModifiedAt: task.sourceModifiedAt }
            : {}),
    };
}

function createReliabilityOptions(
    batch: TransferJournalBatch,
    tasks: PersistedTransferTask[],
    onPersistenceFailure: () => void,
): TransferReliabilityOptions {
    return {
        checkpoints: tasks.flatMap((task) => {
            const checkpoint = getTransferCheckpoint(batch.direction, task);
            return checkpoint ? [checkpoint] : [];
        }),
        ...(batch.direction === "receive" && batch.downloadDirectoryLayout
            ? { downloadDirectoryLayout: batch.downloadDirectoryLayout }
            : {}),
        onCheckpoint: async (checkpoint) => {
            try {
                const updated = await reconcileTransferJournalTask(
                    batch.id,
                    checkpoint.taskId,
                    {
                        transferredBytes: checkpoint.transferredBytes,
                        finalPath: checkpoint.finalPath,
                        temporaryPath: checkpoint.temporaryPath,
                        sourceSize: checkpoint.sourceSize,
                        ...(checkpoint.sourceModifiedAt
                            ? {
                                  sourceModifiedAt:
                                      checkpoint.sourceModifiedAt,
                              }
                            : {}),
                    },
                );
                if (!updated) {
                    throw new Error("无法保存传输断点");
                }
            } catch (error) {
                if (!checkpoint.completed) {
                    throw error;
                }
                onPersistenceFailure();
                reportDiagnostic(
                    "error",
                    "persistence",
                    "completed-checkpoint-save-failed",
                    { transferId: checkpoint.taskId, error },
                );
            }
        },
        onCleanup: async ({ taskId, completed }) => {
            if (!completed) {
                reportDiagnostic("warn", "transfer", "part-cleanup-pending", {
                    transferId: taskId,
                    targetId: batch.request.targetId,
                });
                return;
            }
            try {
                const updated = await updateTransferJournalTask(
                    batch.id,
                    taskId,
                    { cleanupCompletedAt: new Date().toISOString() },
                );
                if (!updated) {
                    throw new Error("无法确认传输临时文件已清理");
                }
            } catch (error) {
                onPersistenceFailure();
                reportDiagnostic(
                    "error",
                    "persistence",
                    "cleanup-state-save-failed",
                    { transferId: taskId, error },
                );
                throw error;
            }
        },
        onDirectoryLayout: async (layout) => {
            const updated = await updateTransferJournalLayout(batch.id, layout);
            if (!updated) {
                throw new Error("无法保存下载目录布局");
            }
        },
    };
}

function isSettledTask(task: PersistedTransferTask) {
    return (
        task.status === "complete" ||
        task.status === "failed" ||
        task.status === "canceled"
    );
}

async function executeJournalBatch(
    batch: TransferJournalBatch,
    selectedIds = new Set(batch.tasks.map((task) => task.id)),
): Promise<SendFilesResponse> {
    const selectedTasks = batch.tasks.filter(
        (task) => selectedIds.has(task.id) && !isSettledTask(task),
    );
    const selectedTaskIds = new Set(selectedTasks.map((task) => task.id));
    const files = batch.request.files.filter((file) =>
        selectedTaskIds.has(file.id),
    );
    if (files.length === 0) {
        return { ok: false, taskIds: [], message: "没有可恢复的传输任务" };
    }

    const history = createHistoryEmitter({
        batchId: batch.id,
        startedAt: batch.startedAt,
        files,
        direction: batch.direction,
        targetId: batch.request.targetId,
        targetName: batch.request.targetName,
        targetHost: batch.request.host,
        destination:
            batch.direction === "send"
                ? batch.request.dest
                : batch.request.localDirectory,
    });
    let reliabilityWriteFailed = false;
    const reliability = createReliabilityOptions(
        batch,
        selectedTasks,
        () => {
            reliabilityWriteFailed = true;
        },
    );
    reportDiagnostic("info", "transfer", "batch-started", {
        batchId: batch.id,
        direction: batch.direction,
        targetId: batch.request.targetId,
        taskCount: files.length,
    });

    let response: SendFilesResponse;
    let transferOperationReturned = false;
    try {
        response =
            batch.direction === "send"
                ? await sendFilesWithSftp(
                      { ...batch.request, files },
                      history.emit,
                      reliability,
                  )
                : await downloadFilesWithSftp(
                      { ...batch.request, files },
                      history.emit,
                      reliability,
                  );
        transferOperationReturned = true;
    } catch (error) {
        const classified = classifyTransferError(error, {
            direction: batch.direction,
            phase: "prepare",
        });
        files.forEach((file) => {
            history.emit({
                id: file.id,
                transferredBytes:
                    selectedTasks.find((task) => task.id === file.id)
                        ?.transferredBytes ?? 0,
                totalBytes: file.size,
                speedBytesPerSecond: 0,
                status: classified.retryable ? "interrupted" : "failed",
                errorMessage: classified.message,
                errorCode: classified.code,
                retryable: classified.retryable,
            });
        });
        response = {
            ok: false,
            taskIds: files.map((file) => file.id),
            message: classified.message,
        };
    }

    await history.waitForWrites();
    let finalizationFailed =
        history.hasWriteFailure() || reliabilityWriteFailed;
    if (transferOperationReturned) {
        try {
            const latestBatch = await getTransferJournalBatch(batch.id);
            const cleanupCompletedAt = new Date().toISOString();
            for (const task of latestBatch?.tasks ?? []) {
                if (
                    !selectedTaskIds.has(task.id) ||
                    !isSettledTask(task) ||
                    task.cleanupCompletedAt ||
                    task.temporaryPath
                ) {
                    continue;
                }
                const updated = await updateTransferJournalTask(
                    batch.id,
                    task.id,
                    { cleanupCompletedAt },
                );
                if (!updated) {
                    throw new Error("无法确认传输清理已完成");
                }
            }
        } catch (error) {
            finalizationFailed = true;
            reportDiagnostic("error", "persistence", "journal-cleanup-failed", {
                error,
            });
        }
    }
    if (!finalizationFailed) {
        await removeTransferJournalBatchIfFinalized(batch.id).catch((error) => {
            finalizationFailed = true;
            reportDiagnostic("error", "persistence", "journal-finalize-failed", {
                error,
            });
        });
    }
    if (finalizationFailed && response.ok) {
        return {
            ...response,
            ok: false,
            message: "文件已传输，但状态记录保存失败；下次启动会尝试修复",
        };
    }
    return response;
}

async function reportJournalCreationFailure(
    direction: TransferHistoryItem["direction"],
    request: SendFilesRequest | DownloadFilesRequest,
    error: unknown,
) {
    const classified = classifyTransferError(error, {
        direction,
        phase: "prepare",
        location: "local",
    });
    const history = createHistoryEmitter({
        files: request.files,
        direction,
        targetId: request.targetId,
        targetName: request.targetName,
        targetHost: request.host,
        destination:
            direction === "send"
                ? (request as SendFilesRequest).dest
                : (request as DownloadFilesRequest).localDirectory,
    });
    request.files.forEach((file) => {
        history.emit({
            id: file.id,
            transferredBytes: 0,
            totalBytes: file.size,
            speedBytesPerSecond: 0,
            status: "failed",
            errorMessage: "无法保存传输恢复记录，任务未启动",
            errorCode: classified.code,
            retryable: false,
        });
    });
    await history.waitForWrites();
    reportDiagnostic("error", "persistence", "journal-create-failed", {
        error,
    });
    return {
        ok: false,
        taskIds: request.files.map((file) => file.id),
        message: "无法保存传输恢复记录，任务未启动",
    } satisfies SendFilesResponse;
}

ipcMain.handle("history:list", (): Promise<TransferHistoryItem[]> =>
    listTransferHistory(),
);

ipcMain.handle(
    "history:clear",
    async (): Promise<ClearTransferHistoryResponse> => {
        if (isPreparingToExit) {
            return { ok: false, message: "应用正在退出" };
        }
        await clearTransferHistory();
        return { ok: true };
    },
);

ipcMain.handle(
    "transfer:send",
    async (_event, payload: SendFilesRequest): Promise<SendFilesResponse> => {
        if (isPreparingToExit) {
            return { ok: false, taskIds: [], message: "应用正在退出" };
        }
        return trackActiveTransfer(async () => {
            if (isPreparingToExit) {
                return { ok: false, taskIds: [], message: "应用正在退出" };
            }
            if (payload.files.length === 0) {
                return sendFilesWithSftp(payload, sendTransferUpdate);
            }
            try {
                const batch = await createTransferJournalBatch("send", payload);
                if (isPreparingToExit) {
                    return {
                        ok: false,
                        taskIds: payload.files.map((file) => file.id),
                        message: "应用正在退出，任务将在下次启动后等待恢复",
                    };
                }
                return executeJournalBatch(batch);
            } catch (error) {
                const classified = classifyTransferError(error, {
                    direction: "send",
                    phase: "prepare",
                });
                if (classified.code === "TASK_CONFLICT") {
                    return {
                        ok: false,
                        taskIds: [],
                        message: classified.message,
                    };
                }
                return reportJournalCreationFailure("send", payload, error);
            }
        });
    },
);

ipcMain.handle(
    "remote:browse",
    (
        _event,
        request: BrowseRemoteDirectoryRequest,
    ): Promise<BrowseRemoteDirectoryResponse> => browseRemoteDirectory(request),
);

ipcMain.handle(
    "remote:prepare-download",
    (
        _event,
        request: PrepareRemoteDownloadRequest,
    ): Promise<PrepareRemoteDownloadResponse> =>
        prepareRemoteDownload(request),
);

ipcMain.handle(
    "downloads:pick-directory",
    async (): Promise<PickDownloadDirectoryResponse> => {
        const result = await dialog.showOpenDialog({
            title: "选择文件保存位置",
            defaultPath: app.getPath("downloads"),
            properties: ["openDirectory", "createDirectory"],
        });
        return result.canceled ? {} : { path: result.filePaths[0] };
    },
);

ipcMain.handle(
    "local-path:open",
    async (
        _event,
        request: OpenLocalPathRequest,
    ): Promise<OpenLocalPathResponse> => {
        const localPath = request.path.trim();
        if (!localPath || !path.isAbsolute(localPath)) {
            return { ok: false, message: "本机路径无效" };
        }
        const message = await shell.openPath(localPath);
        return message ? { ok: false, message } : { ok: true };
    },
);

ipcMain.handle(
    "diagnostics:open-log-directory",
    async (): Promise<OpenLocalPathResponse> => {
        const message = await shell.openPath(getDiagnosticLogDirectory());
        return message ? { ok: false, message } : { ok: true };
    },
);

ipcMain.handle(
    "transfer:download",
    async (
        _event,
        payload: DownloadFilesRequest,
    ): Promise<DownloadFilesResponse> => {
        if (isPreparingToExit) {
            return { ok: false, taskIds: [], message: "应用正在退出" };
        }
        return trackActiveTransfer(async () => {
            if (isPreparingToExit) {
                return { ok: false, taskIds: [], message: "应用正在退出" };
            }
            if (payload.files.length === 0) {
                return downloadFilesWithSftp(payload, sendTransferUpdate);
            }
            try {
                const batch = await createTransferJournalBatch(
                    "receive",
                    payload,
                );
                if (isPreparingToExit) {
                    return {
                        ok: false,
                        taskIds: payload.files.map((file) => file.id),
                        message: "应用正在退出，任务将在下次启动后等待恢复",
                    };
                }
                return executeJournalBatch(batch);
            } catch (error) {
                const classified = classifyTransferError(error, {
                    direction: "receive",
                    phase: "prepare",
                });
                if (classified.code === "TASK_CONFLICT") {
                    return {
                        ok: false,
                        taskIds: [],
                        message: classified.message,
                    };
                }
                return reportJournalCreationFailure(
                    "receive",
                    payload,
                    error,
                );
            }
        });
    },
);

function normalizeTransferIds(ids: string[]) {
    return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
}

ipcMain.handle(
    "transfer:list-recoverable",
    async (): Promise<ListRecoverableTransfersResponse> => ({
        items: await listRecoverableTransfers(),
    }),
);

ipcMain.handle(
    "transfer:recover",
    async (
        _event,
        request: RecoverTransfersRequest,
    ): Promise<TransferControlResponse> => {
        if (isPreparingToExit) {
            return { ok: false, message: "应用正在退出" };
        }
        const transferIds = normalizeTransferIds(
            Array.isArray(request?.ids) ? request.ids : [],
        );
        if (transferIds.length === 0) {
            return { ok: false, message: "请选择要恢复的传输任务" };
        }
        if (
            transferIds.some(
                (id) => claimedTransferTaskIds.has(id) || isTransferActive(id),
            )
        ) {
            return { ok: false, message: "所选任务仍在传输或收尾中" };
        }

        transferIds.forEach((id) => claimedTransferTaskIds.add(id));
        return enqueueRecoveryOperation(async () => {
            try {
                if (isPreparingToExit) {
                    return { ok: false, message: "应用正在退出" };
                }
                return await trackActiveTransfer(async () => {
                    const requestedIds = new Set(transferIds);
                    const batches =
                        await findTransferJournalBatches(transferIds);
                    if (isPreparingToExit) {
                        return { ok: false, message: "应用正在退出" };
                    }
                    const recoverableIds = new Set(
                        batches.flatMap((batch) =>
                            batch.tasks
                                .filter(
                                    (task) =>
                                        requestedIds.has(task.id) &&
                                        task.status === "interrupted" &&
                                        task.retryable !== false &&
                                        !task.discardRequestedAt,
                                )
                                .map((task) => task.id),
                        ),
                    );
                    if (recoverableIds.size !== requestedIds.size) {
                        return {
                            ok: false,
                            message: "部分任务仍在运行、已结束或无法恢复",
                        };
                    }

                    const failures: string[] = [];
                    for (const batch of batches) {
                        if (isPreparingToExit) {
                            failures.push("应用正在退出");
                            break;
                        }
                        const batchIds = new Set(
                            batch.tasks
                                .filter((task) => recoverableIds.has(task.id))
                                .map((task) => task.id),
                        );
                        if (batchIds.size === 0) {
                            continue;
                        }
                        const response = await executeJournalBatch(
                            batch,
                            batchIds,
                        );
                        if (!response.ok) {
                            failures.push(
                                response.message ?? "恢复传输失败",
                            );
                        }
                    }
                    return failures.length === 0
                        ? { ok: true }
                        : { ok: false, message: failures[0] };
                });
            } finally {
                transferIds.forEach((id) =>
                    claimedTransferTaskIds.delete(id),
                );
            }
        });
    },
);

function normalizePathForComparison(filePath: string) {
    const resolved = path.resolve(filePath);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isPathStrictlyWithin(basePath: string, candidatePath: string) {
    if (!path.isAbsolute(basePath) || !path.isAbsolute(candidatePath)) {
        return false;
    }
    const relative = path.relative(
        normalizePathForComparison(basePath),
        normalizePathForComparison(candidatePath),
    );
    return (
        relative.length > 0 &&
        relative !== ".." &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative)
    );
}

async function cleanupLocalTransferPart(
    batch: TransferJournalBatch,
    task: PersistedTransferTask,
) {
    if (batch.direction !== "receive" || !task.temporaryPath) {
        return !task.temporaryPath;
    }
    if (
        !task.finalPath ||
        !isPathStrictlyWithin(
            batch.request.localDirectory,
            task.finalPath,
        ) ||
        !isPathStrictlyWithin(
            batch.request.localDirectory,
            task.temporaryPath,
        ) ||
        normalizePathForComparison(path.dirname(task.finalPath)) !==
            normalizePathForComparison(path.dirname(task.temporaryPath))
    ) {
        reportDiagnostic("error", "transfer", "unsafe-cleanup-path", {
            transferId: task.id,
        });
        return false;
    }

    const safeTaskId = task.id.replaceAll(/[^a-zA-Z0-9-]/g, "");
    const expectedName = `.${path.basename(task.finalPath)}.transmit-${safeTaskId}.part`;
    if (path.basename(task.temporaryPath) !== expectedName) {
        reportDiagnostic("error", "transfer", "unexpected-part-name", {
            transferId: task.id,
        });
        return false;
    }

    try {
        const attributes = await fs.lstat(task.temporaryPath);
        if (!attributes.isFile() || attributes.isSymbolicLink()) {
            reportDiagnostic("error", "transfer", "unsafe-part-type", {
                transferId: task.id,
            });
            return false;
        }
        await fs.rm(task.temporaryPath);
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return true;
        }
        reportDiagnostic("warn", "transfer", "part-cleanup-failed", {
            transferId: task.id,
            error,
        });
        return false;
    }
}

async function recordJournalTaskHistory(
    batch: TransferJournalBatch,
    task: PersistedTransferTask,
) {
    if (!isTransferHistoryStatus(task.status)) {
        return false;
    }
    const file = batch.request.files.find(
        (candidate) => candidate.id === task.id,
    );
    if (!file) {
        return false;
    }
    const finishedAt = new Date().toISOString();
    await recordTransferHistory({
        id: crypto.randomUUID(),
        taskId: task.id,
        direction: batch.direction,
        fileName: file.relativePath ?? file.name,
        totalBytes: task.totalBytes,
        transferredBytes: task.transferredBytes,
        targetId: batch.request.targetId,
        targetName: batch.request.targetName,
        targetHost: batch.request.host,
        ...((batch.direction === "send"
            ? batch.request.dest
            : batch.request.localDirectory)
            ? {
                  destination:
                      batch.direction === "send"
                          ? batch.request.dest
                          : batch.request.localDirectory,
              }
            : {}),
        status: task.status,
        ...(task.errorMessage
            ? { errorMessage: task.errorMessage }
            : {}),
        startedAt: batch.startedAt,
        finishedAt,
    });
    return updateTransferJournalTask(batch.id, task.id, {
        historyRecordedAt: finishedAt,
    });
}

ipcMain.handle(
    "transfer:discard-recoverable",
    async (
        _event,
        request: DiscardRecoverableTransfersRequest,
    ): Promise<TransferControlResponse> => {
        if (isPreparingToExit) {
            return { ok: false, message: "应用正在退出" };
        }
        const transferIds = normalizeTransferIds(
            Array.isArray(request?.ids) ? request.ids : [],
        );
        if (transferIds.length === 0) {
            return { ok: false, message: "请选择要移除的恢复任务" };
        }
        if (
            transferIds.some(
                (id) => claimedTransferTaskIds.has(id) || isTransferActive(id),
            )
        ) {
            return { ok: false, message: "传输或恢复中的任务不能移除" };
        }

        transferIds.forEach((id) => claimedTransferTaskIds.add(id));
        return enqueueRecoveryOperation(async () => {
            try {
                if (isPreparingToExit) {
                    return { ok: false, message: "应用正在退出" };
                }
                return await trackActiveTransfer(async () => {
                    const discarded =
                        await discardRecoverableTransferTasks(transferIds);
                    if (discarded.length !== transferIds.length) {
                        return {
                            ok: false,
                            message: "部分任务仍在运行、已结束或无法移除",
                        };
                    }

                    const affectedBatchIds = new Set<string>();
                    let finalizationDeferred = false;
                    for (const { batch, task } of discarded) {
                        affectedBatchIds.add(batch.id);
                        const cleanupCompleted =
                            batch.direction === "receive"
                                ? await cleanupLocalTransferPart(batch, task)
                                : true;
                        if (!cleanupCompleted) {
                            finalizationDeferred = true;
                        }
                        if (
                            batch.direction === "send" &&
                            task.temporaryPath
                        ) {
                            reportDiagnostic(
                                "info",
                                "transfer",
                                "remote-part-retained-by-user",
                                {
                                    transferId: task.id,
                                    targetId: batch.request.targetId,
                                },
                            );
                        }

                        const canceledTask: PersistedTransferTask = {
                            ...task,
                            status: "canceled",
                            retryable: false,
                            errorMessage: "用户放弃了恢复任务",
                            ...(cleanupCompleted
                                ? {
                                      cleanupCompletedAt:
                                          new Date().toISOString(),
                                  }
                                : {}),
                        };
                        const statusUpdated = await updateTransferJournalTask(
                            batch.id,
                            task.id,
                            {
                                status: canceledTask.status,
                                retryable: canceledTask.retryable,
                                errorMessage: canceledTask.errorMessage,
                                ...(canceledTask.cleanupCompletedAt
                                    ? {
                                          cleanupCompletedAt:
                                              canceledTask.cleanupCompletedAt,
                                      }
                                    : {}),
                            },
                        ).catch((error) => {
                            reportDiagnostic(
                                "error",
                                "persistence",
                                "discard-status-save-failed",
                                { transferId: task.id, error },
                            );
                            return false;
                        });
                        if (!statusUpdated) {
                            finalizationDeferred = true;
                        }

                        const historyRecorded = await recordJournalTaskHistory(
                            batch,
                            canceledTask,
                        ).catch((error) => {
                            reportDiagnostic(
                                "error",
                                "history",
                                "discard-write-failed",
                                { transferId: task.id, error },
                            );
                            return false;
                        });
                        if (!historyRecorded) {
                            finalizationDeferred = true;
                        }
                        sendTransferUpdate({
                            id: task.id,
                            transferredBytes: task.transferredBytes,
                            totalBytes: task.totalBytes,
                            speedBytesPerSecond: 0,
                            status: "canceled",
                            errorMessage: "用户放弃了恢复任务",
                            retryable: false,
                        });
                    }
                    for (const batchId of affectedBatchIds) {
                        await removeTransferJournalBatchIfFinalized(
                            batchId,
                        ).catch((error) => {
                            reportDiagnostic(
                                "error",
                                "persistence",
                                "discard-finalize-failed",
                                { batchId, error },
                            );
                        });
                    }
                    return {
                        ok: true,
                        ...(finalizationDeferred
                            ? { message: "任务已移除，后台收尾将在下次启动时继续" }
                            : {}),
                    };
                });
            } finally {
                transferIds.forEach((id) =>
                    claimedTransferTaskIds.delete(id),
                );
            }
        });
    },
);

async function reconcilePendingJournalFinalization() {
    const batches = await listTransferJournalBatches();
    for (const batch of batches) {
        for (const originalTask of batch.tasks) {
            let task = originalTask;
            try {
                if (
                    task.discardRequestedAt &&
                    !isTransferHistoryStatus(task.status)
                ) {
                    const updated = await updateTransferJournalTask(
                        batch.id,
                        task.id,
                        {
                            status: "canceled",
                            retryable: false,
                            errorMessage: "用户放弃了恢复任务",
                        },
                    );
                    if (!updated) {
                        throw new Error("待丢弃任务不存在");
                    }
                    task = {
                        ...task,
                        status: "canceled",
                        retryable: false,
                        errorMessage: "用户放弃了恢复任务",
                    };
                }
                if (!isTransferHistoryStatus(task.status)) {
                    continue;
                }

                if (!task.historyRecordedAt) {
                    const recorded = await recordJournalTaskHistory(
                        batch,
                        task,
                    );
                    if (!recorded) {
                        throw new Error("无法补写传输历史");
                    }
                }

                if (!task.cleanupCompletedAt) {
                    const cleanupCompleted =
                        !task.temporaryPath ||
                        (batch.direction === "receive"
                            ? await cleanupLocalTransferPart(batch, task)
                            : task.status === "complete" ||
                              Boolean(task.discardRequestedAt));
                    if (cleanupCompleted) {
                        if (
                            batch.direction === "send" &&
                            task.temporaryPath &&
                            task.discardRequestedAt
                        ) {
                            reportDiagnostic(
                                "info",
                                "transfer",
                                "remote-part-retained-by-user",
                                {
                                    transferId: task.id,
                                    targetId: batch.request.targetId,
                                },
                            );
                        }
                        const updated = await updateTransferJournalTask(
                            batch.id,
                            task.id,
                            {
                                cleanupCompletedAt: new Date().toISOString(),
                            },
                        );
                        if (!updated) {
                            throw new Error("无法确认临时文件清理状态");
                        }
                    } else if (batch.direction === "send") {
                        reportDiagnostic(
                            "info",
                            "transfer",
                            "remote-part-cleanup-pending",
                            {
                                transferId: task.id,
                                targetId: batch.request.targetId,
                            },
                        );
                    }
                }
            } catch (error) {
                reportDiagnostic(
                    "error",
                    "persistence",
                    "journal-reconciliation-failed",
                    { batchId: batch.id, transferId: task.id, error },
                );
            }
        }
        await removeTransferJournalBatchIfFinalized(batch.id).catch(
            (error) => {
                reportDiagnostic(
                    "error",
                    "persistence",
                    "journal-finalize-failed",
                    { batchId: batch.id, error },
                );
            },
        );
    }
}

function controlTransfers(
    request: TransferControlRequest,
    action: (transferId: string) => TransferControlResponse,
): TransferControlResponse {
    const requestedIds = Array.isArray(request.ids)
        ? request.ids
        : request.id
          ? [request.id]
          : [];
    const transferIds = [...new Set(requestedIds)];
    if (transferIds.length === 0) {
        return { ok: false, message: "请选择要控制的传输任务" };
    }

    const failures = transferIds
        .map((transferId) => action(transferId))
        .filter((response) => !response.ok);
    return failures.length === 0
        ? { ok: true }
        : {
              ok: false,
              message:
                  failures.length === 1
                      ? failures[0].message
                      : `${failures.length} 个任务未能完成操作`,
          };
}

ipcMain.handle(
    "transfer:pause",
    (_event, request: TransferControlRequest): TransferControlResponse =>
        controlTransfers(request, pauseTransfer),
);

ipcMain.handle(
    "transfer:resume",
    (_event, request: TransferControlRequest): TransferControlResponse =>
        controlTransfers(request, resumeTransfer),
);

ipcMain.handle(
    "transfer:cancel",
    (_event, request: TransferControlRequest): TransferControlResponse =>
        controlTransfers(request, cancelTransfer),
);

ipcMain.handle("window:minimize", (event): void => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
});

ipcMain.handle("window:toggle-maximize", (event): boolean => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) {
        return false;
    }

    if (window.isMaximized()) {
        window.unmaximize();
    } else {
        window.maximize();
    }

    return window.isMaximized();
});

ipcMain.handle("window:is-maximized", (event): boolean =>
    BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false,
);

ipcMain.handle("window:close", (event): void => {
    BrowserWindow.fromWebContents(event.sender)?.close();
});

function createWindow() {
    const window = new BrowserWindow({
        width: 1120,
        height: 820,
        minWidth: 980,
        minHeight: 700,
        title: "Transmit",
        backgroundColor: "#f7f3e9",
        autoHideMenuBar: process.platform === "win32",
        ...(process.platform === "darwin"
            ? {
                  titleBarStyle: "hiddenInset" as const,
                  trafficLightPosition: { x: 24, y: 22 },
              }
            : process.platform === "win32"
              ? {
                    titleBarStyle: "hidden" as const,
                }
              : {}),
        webPreferences: {
            preload: path.join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
        },
    });

    if (process.platform === "win32") {
        window.removeMenu();

        const sendMaximizedState = () => {
            if (!window.webContents.isDestroyed()) {
                window.webContents.send(
                    "window:maximized-change",
                    window.isMaximized(),
                );
            }
        };
        window.on("maximize", sendMaximizedState);
        window.on("unmaximize", sendMaximizedState);
    }

    window.on("close", (event) => {
        if (allowExitWithActiveTransfers) {
            return;
        }
        if (isPreparingToExit) {
            event.preventDefault();
            return;
        }
        if (!hasActiveTransfers()) {
            return;
        }

        event.preventDefault();
        requestApplicationExit(window);
    });

    window.webContents.setWindowOpenHandler(({ url }) => {
        shell.openExternal(url);
        return { action: "deny" };
    });
    window.webContents.on("render-process-gone", (_event, details) => {
        reportDiagnostic("error", "renderer", "process-gone", details);
    });
    window.webContents.on("unresponsive", () => {
        reportDiagnostic("warn", "renderer", "unresponsive");
    });
    window.webContents.on(
        "did-fail-load",
        (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
            if (isMainFrame) {
                reportDiagnostic("error", "renderer", "load-failed", {
                    errorCode,
                    errorDescription,
                    validatedURL,
                });
            }
        },
    );

    if (app.isPackaged) {
        window.loadFile(path.join(__dirname, "../dist/index.html"));
    } else {
        window.loadURL(devServerUrl);
    }
}

if (!hasSingleInstanceLock) {
    app.quit();
} else {
    app.on("before-quit", (event) => {
        if (allowExitWithActiveTransfers) {
            return;
        }

        event.preventDefault();
        if (isPreparingToExit) {
            return;
        }
        if (hasActiveTransfers()) {
            requestApplicationExit(BrowserWindow.getAllWindows()[0]);
            return;
        }
        void finishApplicationExit();
    });

    app.on("second-instance", () => {
        const [window] = BrowserWindow.getAllWindows();
        if (!window) {
            if (app.isReady()) {
                createWindow();
            }
            return;
        }

        if (window.isMinimized()) {
            window.restore();
        }
        window.show();
        window.focus();
    });

    app.whenReady().then(async () => {
        await initializeDiagnosticLogging().catch(() => undefined);
        setDurableJsonEventListener((event) =>
            logDiagnostic(
                event.kind === "reset-after-corruption" ? "error" : "warn",
                "persistence",
                event.kind,
                { label: event.label, time: event.time },
            ),
        );
        process.on("uncaughtExceptionMonitor", (error) => {
            reportDiagnostic("error", "process", "uncaught-exception", {
                error,
            });
        });
        process.on("unhandledRejection", (reason) => {
            reportDiagnostic("error", "process", "unhandled-rejection", {
                reason,
            });
        });
        reportDiagnostic("info", "application", "started", {
            version: app.getVersion(),
            platform: process.platform,
        });
        try {
            await reconcilePendingJournalFinalization();
            const interrupted = await markUnfinishedTransfersInterrupted();
            if (interrupted) {
                reportDiagnostic(
                    "warn",
                    "transfer",
                    "unfinished-tasks-restored",
                );
            }
        } catch (error) {
            reportDiagnostic(
                "error",
                "persistence",
                "journal-startup-recovery-failed",
                { error },
            );
        }
        createWindow();

        app.on("activate", () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                createWindow();
            }
        });
    });

    app.on("window-all-closed", () => {
        if (process.platform !== "darwin") {
            app.quit();
        }
    });
}
