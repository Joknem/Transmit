import {
    app,
    BrowserWindow,
    Notification,
    nativeImage,
    clipboard,
    dialog,
    ipcMain,
    shell,
    type MessageBoxOptions,
} from "electron";
import { accessDownload, isPathStrictlyWithin } from "./download-access.js";
import { collectPhoneNotices, receiptActivation, receiptToast, receiveNotice, type ReceiveTarget } from "./receive-notice.js";
import { attachQuickWindow, restoreWindow } from "./quick-window.js";
import { registerUpdates } from "./desktop-update.js";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import net from "node:net";
import { publishDirectReceipt } from "./direct-inbox.js";
import { registerCloud } from "./cloud-service.js";
import { registerPhoneTransfer } from "./phone-service.js";
import { registerInbox } from "./inbox-service.js";
import { normalizeLocation as normalizePathForComparison, observe } from "./inbox-files.js";
import { registerDirectInbox } from "./direct-service.js";
import { registerPeerHandlers } from "./peer-service.js";
import { finishRelayDelivery } from "./peer-relay.js";
import { AsyncMutex, processTransferScheduler } from "./transfer-scheduler.js";
import os from "node:os";
import {
    captureClipboardImage,
    captureClipboardText,
    cleanupClipboardImageCache,
} from "./clipboard-image-cache.js";
import {
    flushDeviceConfig,
    mutateDeviceConfig,
    readDeviceConfig,
    type TargetConfigRecord,
} from "./device-config.js";
import { inspectDroppedPaths } from "./dropped-files.js";
import { validatePickFilesRequest } from "./file-picker.js";
import { setDurableJsonEventListener } from "./durable-json.js";
import {
    flushDiagnosticLogs,
    getDiagnosticLogDirectory,
    initializeDiagnosticLogging,
    logDiagnostic,
} from "./diagnostic-log.js";
import type {
    BrowseRemoteDirectoryRequest,
    BrowseRemoteDirectoryResponse,
    RemotePreviewResponse,
    CaptureClipboardResponse,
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
    PickFilesRequest,
    PickedFilePayload,
    PickDownloadDirectoryResponse,
    PickSshIdentityResponse,
    PrepareRemoteDestinationRequest,
    PrepareRemoteDestinationResponse,
    PrepareRemoteDownloadRequest,
    PrepareRemoteDownloadResponse,
    RecoverTransfersRequest,
    SendFilesRequest,
    SendFilesResponse,
    SshAuthenticationResponse,
    SshIdentityAccessResponse,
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
    UnlockSshIdentityResponse,
} from "./ipc.js";
import {
    authorizeSshKey,
    beginSshCredentialShutdown,
    clearSshSessionCredentials,
    getSshIdentityStatus,
    resolveSshIdentityPathForPreflight,
    testSshAuthentication,
    unlockSshIdentity,
} from "./ssh-auth.js";
import {
    validateAuthorizeSshKeyRequest,
    validateBrowseRemoteDirectoryRequest,
    validateIdentityStatusRequest,
    validatePrepareRemoteDestinationRequest,
    validatePrepareRemoteDownloadRequest,
    validateSshAuthenticationRequest,
    validateTransferConnectionEnvelope,
    validateUnlockSshIdentityRequest,
} from "./ssh-ipc-validation.js";
import { preflightSshIdentity } from "./ssh-preflight.js";
import { classifyTransferError } from "./transfer-errors.js";
import {
    readUserSshTargets,
    type SshConfigTarget,
} from "./ssh-config.js";
import {
    browseRemoteDirectory,
    previewRemoteFile,
    cancelTransfer,
    downloadFilesWithSftp,
    interruptActiveTransfers,
    isTransferActive,
    pauseTransfer,
    prepareRemoteDownload,
    prepareRemoteUploadDestination,
    resumeTransfer,
    sendFilesWithSftp,
    type TransferCheckpoint,
    type TransferReliabilityOptions,
} from "./transfer.js";
import {
    historyItem, historyWithAvailability, relinkDownload,
    flushTransferHistory,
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
    updateTransferJournalTasks,
    type PersistedTransferTask,
    type TransferJournalBatch,
} from "./transfer-journal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const devServerUrl = "http://127.0.0.1:5173";

const windowsId = "dev.joknem.transmit";
const toastClass = "5004b047-46c8-431e-a9e4-31b5e476d0c0";

app.setName("Transmit");
if (process.platform === "win32") {
    app.setAppUserModelId(windowsId);
    app.setToastActivatorCLSID(toastClass);
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
let activeTransferOperations = 0;
const activeTransferPromises = new Set<Promise<unknown>>();
const activeSshOperationPromises = new Set<Promise<unknown>>();
const activeClipboardOperationPromises = new Set<Promise<unknown>>();
let isCapturingClipboard = false;
let allowExitWithActiveTransfers = false;
let isPreparingToExit = false;
let exitPreparationPromise: Promise<void> | undefined;
let closeConfirmationPromise: Promise<void> | undefined;
const claimedTransferTaskIds = new Set<string>();
let recoveryOperationQueue: Promise<void> = Promise.resolve();

process.once("exit", clearSshSessionCredentials);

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

async function trackSshOperation<T>(operation: () => Promise<T>) {
    const operationPromise = Promise.resolve().then(operation);
    activeSshOperationPromises.add(operationPromise);
    try {
        return await operationPromise;
    } finally {
        activeSshOperationPromises.delete(operationPromise);
    }
}

async function trackClipboardOperation<T>(operation: () => Promise<T>) {
    const operationPromise = Promise.resolve().then(operation);
    activeClipboardOperationPromises.add(operationPromise);
    try {
        return await operationPromise;
    } finally {
        activeClipboardOperationPromises.delete(operationPromise);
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
    while (true) {
        const recoverySnapshot = recoveryOperationQueue;
        const pendingOperations = [
            ...activeTransferPromises,
            ...activeSshOperationPromises,
            ...activeClipboardOperationPromises,
            recoverySnapshot,
        ];
        await Promise.allSettled(pendingOperations);
        if (
            activeTransferPromises.size === 0 &&
            activeSshOperationPromises.size === 0 &&
            activeClipboardOperationPromises.size === 0 &&
            recoveryOperationQueue === recoverySnapshot
        ) {
            return;
        }
    }
}

function prepareForExit() {
    if (exitPreparationPromise) {
        return exitPreparationPromise;
    }

    isPreparingToExit = true;
    cloud.stop();
    beginSshCredentialShutdown();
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

        await stopPhoneTransfer();
        await waitForTransferOperations();
        clearSshSessionCredentials();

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

    if (window) restoreWindow(window);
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

function getTargetAccent(type: TargetType): TargetPayload["accent"] {
    if (type === "nas") {
        return "teal";
    }
    if (type === "smartphone") {
        return "green";
    }
    return "blue";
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
        accent: getTargetAccent(target.type),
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
        accent: getTargetAccent("pc"),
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
        let settled = false;
        const finish = (online: boolean) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve(online);
        };
        socket.setTimeout(timeoutMs);
        socket.once("connect", () => finish(true));
        socket.once("timeout", () => finish(false));
        socket.on("error", () => finish(false));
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

ipcMain.handle("files:pick-folders", async (): Promise<string[]> => {
    if (isPreparingToExit) return [];
    const result = await dialog.showOpenDialog({
        title: "选择要发送的文件夹",
        properties: ["openDirectory", "multiSelections"],
    });
    return result.canceled ? [] : result.filePaths;
});

ipcMain.handle("files:pick", async (
    _event,
    request?: PickFilesRequest,
): Promise<PickedFilePayload[]> => {
    if (isPreparingToExit) {
        return [];
    }

    const validation = validatePickFilesRequest(request);
    if (!validation.ok) {
        reportDiagnostic("warn", "files", "invalid-file-picker-request");
        return [];
    }

    const result = await dialog.showOpenDialog({
        defaultPath: validation.location
            ? app.getPath(validation.location)
            : undefined,
        properties: ["openFile", "multiSelections"],
    });

    if (result.canceled) {
        return [];
    }

    return cloud.uploads.remember(await Promise.all(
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
    ));
});

ipcMain.handle("clipboard:copy-text", (event, value: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender) || typeof value !== "string" || value.length > 32768) return false;
    clipboard.writeText(value);
    return true;
});

ipcMain.handle(
    "clipboard:capture",
    async (): Promise<CaptureClipboardResponse> => {
        if (isPreparingToExit) {
            return { ok: false, message: "应用正在退出" };
        }
        if (isCapturingClipboard) {
            return { ok: false, message: "正在处理上一份剪贴板内容" };
        }

        isCapturingClipboard = true;
        try {
            return await trackClipboardOperation(async () => {
                if (isPreparingToExit) {
                    return { ok: false, message: "应用正在退出" };
                }
                try {
                    const image = clipboard.readImage();
                    if (image.isEmpty()) {
                        const file = await captureClipboardText(clipboard.readText(), app.getPath("userData"));
                        cloud.uploads.remember([file]);
                        return { ok: true, file };
                    }
                    const file = await captureClipboardImage(image, app.getPath("userData"));
                    cloud.uploads.remember([file]);
                    const { width, height } = image.getSize();
                    const preview = image.resize(width >= height ? { width: 80 } : { height: 80 });
                    return { ok: true, file, preview: preview.toDataURL() };
                } catch (error) {
                    reportDiagnostic(
                        "warn",
                        "clipboard",
                        "capture-failed",
                        { error },
                    );
                    const safeMessage =
                        error instanceof Error &&
                        /^(剪贴板|无法读取剪贴板|无法为剪贴板)/.test(
                            error.message,
                        )
                            ? error.message
                            : "无法保存剪贴板内容";
                    return { ok: false, message: safeMessage };
                }
            });
        } finally {
            isCapturingClipboard = false;
        }
    },
);

ipcMain.handle(
    "files:inspect-dropped",
    async (
        _event,
        request: InspectDroppedPathsRequest,
    ): Promise<InspectDroppedPathsResponse> => {
        const response = await inspectDroppedPaths(request);
        if (response.ok) cloud.uploads.remember([...response.directFiles, ...response.folderFiles]);
        return response;
    },
);

ipcMain.handle(
    "ssh-auth:pick-identity",
    async (): Promise<PickSshIdentityResponse> => {
        if (isPreparingToExit) {
            return {
                ok: false,
                status: "error",
                message: "应用正在退出",
            };
        }
        const result = await dialog.showOpenDialog({
            title: "选择 SSH 私钥或公钥",
            defaultPath: path.join(os.homedir(), ".ssh"),
            properties: ["openFile", "showHiddenFiles"],
            filters: [{ name: "SSH 密钥", extensions: ["*"] }],
        });
        if (result.canceled || result.filePaths.length === 0) {
            return { ok: false, status: "error" };
        }
        if (isPreparingToExit) {
            return {
                ok: false,
                status: "error",
                message: "应用正在退出",
            };
        }

        return trackSshOperation(() => {
            if (isPreparingToExit) {
                return Promise.resolve({
                    ok: false as const,
                    status: "error" as const,
                    message: "应用正在退出",
                });
            }
            return getSshIdentityStatus(result.filePaths[0]);
        });
    },
);

ipcMain.handle(
    "ssh-auth:identity-status",
    async (
        _event,
        request: unknown,
    ): Promise<SshIdentityAccessResponse> => {
        if (isPreparingToExit) {
            return {
                ok: false,
                status: "error",
                message: "应用正在退出",
            };
        }
        const validation = validateIdentityStatusRequest(request);
        if (!validation.ok) {
            return {
                ok: false,
                status: "error",
                message: validation.message,
            };
        }
        return trackSshOperation(() => {
            if (isPreparingToExit) {
                return Promise.resolve({
                    ok: false as const,
                    status: "error" as const,
                    message: "应用正在退出",
                });
            }
            return (async (): Promise<SshIdentityAccessResponse> => {
                if (
                    !validation.value.identityFile &&
                    process.env.SSH_AUTH_SOCK
                ) {
                    return {
                        ok: true,
                        status: "ready",
                        message: "将使用 SSH Agent",
                    };
                }
                const identityFile =
                    await resolveSshIdentityPathForPreflight(
                        validation.value.identityFile,
                    );
                if (!identityFile) {
                    return {
                        ok: false,
                        status: "error",
                        message: "未找到可用的 SSH 私钥",
                    };
                }
                if (isPreparingToExit) {
                    return {
                        ok: false,
                        status: "error",
                        message: "应用正在退出",
                    };
                }
                return getSshIdentityStatus(identityFile);
            })();
        });
    },
);

ipcMain.handle(
    "ssh-auth:unlock-identity",
    async (
        _event,
        request: unknown,
    ): Promise<UnlockSshIdentityResponse> => {
        if (isPreparingToExit) {
            return {
                ok: false,
                status: "error",
                message: "应用正在退出",
            };
        }
        const validation = validateUnlockSshIdentityRequest(request);
        if (!validation.ok) {
            return {
                ok: false,
                status:
                    validation.field === "passphrase"
                        ? "passphrase-required"
                        : "error",
                identityFile: validation.identityFile,
                message: validation.message,
            };
        }
        return trackSshOperation(() => {
            if (isPreparingToExit) {
                return Promise.resolve({
                    ok: false as const,
                    status: "error" as const,
                    message: "应用正在退出",
                });
            }
            return unlockSshIdentity(
                validation.value.identityFile,
                validation.value.passphrase,
            );
        });
    },
);

ipcMain.handle(
    "ssh-auth:test",
    async (
        _event,
        request: unknown,
    ): Promise<SshAuthenticationResponse> => {
        if (isPreparingToExit) {
            return { ok: false, status: "error", message: "应用正在退出" };
        }
        const validation = validateSshAuthenticationRequest(request);
        if (!validation.ok) {
            return {
                ok: false,
                status: "error",
                message: validation.message,
            };
        }
        return trackSshOperation(() => {
            if (isPreparingToExit) {
                return Promise.resolve({
                    ok: false as const,
                    status: "error" as const,
                    message: "应用正在退出",
                });
            }
            return testSshAuthentication(validation.value);
        });
    },
);

ipcMain.handle(
    "ssh-auth:authorize",
    async (
        event,
        request: unknown,
    ): Promise<SshAuthenticationResponse> => {
        if (isPreparingToExit) {
            return { ok: false, status: "error", message: "应用正在退出" };
        }
        const validation = validateAuthorizeSshKeyRequest(request);
        if (!validation.ok) {
            return {
                ok: false,
                status: "error",
                message: validation.message,
            };
        }
        return trackSshOperation(() => {
            if (isPreparingToExit) {
                return Promise.resolve({
                    ok: false as const,
                    status: "error" as const,
                    message: "应用正在退出",
                });
            }
            const owner = BrowserWindow.fromWebContents(event.sender);
            const { host, port = 22, username } = validation.value;
            return authorizeSshKey(validation.value, async (identity) => {
                if (!owner || owner.isDestroyed() || isPreparingToExit) return false;
                const { response } = await dialog.showMessageBox(owner, {
                    type: "warning",
                    title: "Windows 管理员公钥授权",
                    message: "允许这把密钥用于远端的管理员账户吗？",
                    detail: [
                        `目标：${username || os.userInfo().username}@${host}:${port}`,
                        `本机公钥：${identity.fingerprint}`,
                        "",
                        "远端使用共享文件 administrators_authorized_keys。授权后，这把密钥可能用于登录该电脑的其他管理员账户。",
                    ].join("\n"),
                    buttons: ["取消", "授权管理员公钥"],
                    defaultId: 0,
                    cancelId: 0,
                    noLink: true,
                });
                return response === 1 && !owner.isDestroyed() && !isPreparingToExit;
            });
        });
    },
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
    initialTasks?: PersistedTransferTask[];
    downloadPaths?: Map<string, string>;
};

function createHistoryEmitter(options: HistoryEmitterOptions) {
    const startedAt = options.startedAt ?? new Date().toISOString();
    let writeQueue: Promise<void> = Promise.resolve();
    let writeFailed = false;
    const received: TransferHistoryItem[] = [];
    const filesById = new Map(
        options.files.map((file) => [file.id, file] as const),
    );
    const initializedAt = Date.now();
    const lastPersistedUpdates = new Map<
        string,
        { at: number; transferredBytes: number; status: TransferProgressEvent["status"] }
    >(
        options.initialTasks?.map((task) => [
            task.id,
            {
                at: initializedAt,
                transferredBytes: task.transferredBytes,
                status: task.status,
            },
        ]) ?? [],
    );
    const pendingJournalUpdates = new Map<
        string,
        Parameters<typeof updateTransferJournalTask>[2]
    >();
    let journalFlushTimer: NodeJS.Timeout | undefined;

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

    const flushPendingJournalUpdates = () => {
        if (journalFlushTimer) {
            clearTimeout(journalFlushTimer);
            journalFlushTimer = undefined;
        }
        if (!options.batchId || pendingJournalUpdates.size === 0) {
            return;
        }
        const updates = [...pendingJournalUpdates].map(
            ([taskId, patch]) => ({ taskId, patch }),
        );
        pendingJournalUpdates.clear();
        queueWrite(async () => {
            const updated = await updateTransferJournalTasks(
                options.batchId!,
                updates,
            );
            if (!updated) {
                throw new Error("传输恢复记录中的任务不存在");
            }
        });
    };

    const scheduleJournalUpdate = (
        taskId: string,
        patch: Parameters<typeof updateTransferJournalTask>[2],
    ) => {
        pendingJournalUpdates.set(taskId, {
            ...pendingJournalUpdates.get(taskId),
            ...patch,
        });
        if (pendingJournalUpdates.size >= 64) {
            flushPendingJournalUpdates();
            return;
        }
        journalFlushTimer ??= setTimeout(flushPendingJournalUpdates, 120);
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
                    scheduleJournalUpdate(update.id, {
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
                pendingJournalUpdates.delete(update.id);
                if (pendingJournalUpdates.size === 0 && journalFlushTimer) {
                    clearTimeout(journalFlushTimer);
                    journalFlushTimer = undefined;
                }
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
                    const item: TransferHistoryItem = {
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
                        ...(update.status === "complete" && options.downloadPaths?.has(update.id)
                            ? { localFile: options.downloadPaths.get(update.id) }
                            : {}),
                        status: update.status as TransferHistoryStatus,
                        ...(update.errorMessage
                            ? { errorMessage: update.errorMessage }
                            : {}),
                        startedAt,
                        finishedAt,
                    };
                    await recordTransferHistory(item);
                    if (item.direction === "receive" && item.status === "complete") received.push(item);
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
        waitForWrites: async () => {
            flushPendingJournalUpdates();
            await writeQueue;
        },
        received,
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
    downloadPaths: Map<string, string>,
    onPersistenceFailure: () => void,
): TransferReliabilityOptions {
    const completedUploads: TransferCheckpoint[] = [];
    return {
        ...(!batch.delivery && batch.direction === "send" ? {
            onUploadsFinished: (sftp, directory) =>
                publishDirectReceipt(sftp, directory, batch.id, completedUploads),
        } : {}),
        checkpoints: tasks.flatMap((task) => {
            const checkpoint = getTransferCheckpoint(batch.direction, task);
            return checkpoint ? [checkpoint] : [];
        }),
        ...(batch.direction === "receive" && batch.downloadDirectoryLayout
            ? { downloadDirectoryLayout: batch.downloadDirectoryLayout }
            : {}),
        onCheckpoint: async (checkpoint) => {
            if (batch.direction === "receive") {
                downloadPaths.set(checkpoint.taskId, checkpoint.finalPath);
            } else if (checkpoint.completed && !batch.delivery) {
                completedUploads.push(checkpoint);
            }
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

const relayFinalization = new AsyncMutex();

async function finalizeRelayBatch(id: string) {
    return relayFinalization.runExclusive(async () => {
        const batch = await getTransferJournalBatch(id);
        if (!batch?.delivery || !batch.tasks.every((task) => isSettledTask(task) && task.historyRecordedAt && task.cleanupCompletedAt)) return;
        await finishRelayDelivery(batch);
        await removeTransferJournalBatchIfFinalized(id, true);
    });
}

const notifyPhone = collectPhoneNotices(notifyReceived);
const cloud = registerCloud({
    progress: sendTransferUpdate,
    stopping: () => isPreparingToExit,
    track: trackActiveTransfer,
    notify: notifyPhone,
});

const stopPhoneTransfer = registerPhoneTransfer({
    stopping: () => isPreparingToExit,
    track: trackActiveTransfer,
    notify: notifyPhone,
});

const inbox = registerInbox(() => isPreparingToExit);
const startDirectInbox = registerDirectInbox({
    stopping: () => isPreparingToExit,
    track: trackSshOperation,
    notify: notifyReceived,
});

registerPeerHandlers({
    stopping: () => isPreparingToExit,
    probe: checkTcpConnection,
    execute: executeJournalBatch,
    finalize: finalizeRelayBatch,
    track: trackActiveTransfer,
    trackSsh: trackSshOperation,
});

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

    const downloadPaths = new Map<string, string>();
    const history = createHistoryEmitter({
        batchId: batch.id,
        downloadPaths,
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
        initialTasks: selectedTasks,
    });
    let reliabilityWriteFailed = false;
    const reliability = createReliabilityOptions(
        batch,
        selectedTasks,
        downloadPaths,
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
        const finalize = batch.delivery ? finalizeRelayBatch : removeTransferJournalBatchIfFinalized;
        await finalize(batch.id).catch((error) => {
            finalizationFailed = true;
            reportDiagnostic("error", "persistence", "journal-finalize-failed", {
                error,
            });
        });
    }
    if (batch.direction === "receive" && response.ok && !finalizationFailed) {
        notifyReceived(history.received);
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

const activeNotices = new Set<Notification>();
const openingNotices = new Set<string>();

async function openReceipt(target: ReceiveTarget) {
    // A Windows click can arrive through both the toast instance and COM.
    if (openingNotices.has(target.id) || isPreparingToExit) return;
    openingNotices.add(target.id);
    try {
        const record = await historyItem(target.id);
        if ((await accessDownload(record, target.view, shell)).ok) return;
    } catch {
        reportDiagnostic("warn", "notification", "receive-lookup-failed");
    } finally {
        setTimeout(() => openingNotices.delete(target.id), 1500).unref();
    }
    const [window] = BrowserWindow.getAllWindows();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
    restoreWindow(window);
    const show = () => {
        if (!window.isDestroyed() && !window.webContents.isDestroyed())
            window.webContents.send("history:show", { id: target.id });
    };
    if (window.webContents.isLoadingMainFrame()) window.webContents.once("did-finish-load", show);
    else show();
}

function registerWindowsReceipts() {
    Notification.handleActivation(details => {
        const target = receiptActivation(details.arguments);
        if (details.type === "click" && target) void openReceipt(target);
    });
    // NSIS owns a stable shortcut. A portable build uses its versioned launcher.
    if (!app.isPackaged) return;
    const launcher = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
    const link = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs",
        process.env.PORTABLE_EXECUTABLE_FILE ? "Transmit " + app.getVersion() + ".lnk" : "Transmit.lnk");
    try {
        const shortcut = shell.readShortcutLink(link);
        if (normalizePathForComparison(shortcut.target) !== normalizePathForComparison(launcher)) return;
        if (shortcut.appUserModelId === windowsId &&
            shortcut.toastActivatorClsid?.replace(/[{}]/g, "").toLowerCase() === toastClass) return;
        if (!shell.writeShortcutLink(link, "update", {
            target: launcher, appUserModelId: windowsId, toastActivatorClsid: "{" + toastClass + "}",
        })) reportDiagnostic("warn", "notification", "shortcut-update-failed");
    } catch {
        // Installer or custom builds may not have a versioned portable shortcut.
    }
}

function notifyReceived(items: TransferHistoryItem[]) {
    try {
        const [window] = BrowserWindow.getAllWindows();
        if (!window || isPreparingToExit || window.isFocused() || !Notification.isSupported()) return;
        const notice = receiveNotice(items);
        if (!notice) return;
        const notification = new Notification({
            title: notice.title,
            body: notice.body,
            ...(process.platform === "win32" ? { toastXml: receiptToast(notice) } : {}),
        });
        // A timed-out Windows banner may still be clicked in Notification Center.
        // Bound strong references even on platforms that never emit close.
        if (activeNotices.size >= 64) activeNotices.delete(activeNotices.values().next().value!);
        activeNotices.add(notification);
        const release = () => { activeNotices.delete(notification); };
        notification.once("click", () => {
            release();
            void openReceipt(notice.target);
        });
        notification.once("close", event => {
            if (process.platform !== "win32" || event.reason !== "timedOut") release();
        });
        notification.once("failed", () => {
            release();
            reportDiagnostic("warn", "notification", "receive-notification-failed");
        });
        try { notification.show(); } catch (error) { release(); throw error; }
    } catch {
        reportDiagnostic("warn", "notification", "receive-notification-failed");
    }
}

ipcMain.handle("history:access-download", async (
    _event, id: unknown, open: unknown,
): Promise<OpenLocalPathResponse> => {
    if (typeof id !== "string" || typeof open !== "boolean") return { ok: false };
    return accessDownload(await historyItem(id), open ? "open" : "reveal", shell);
});

ipcMain.on("app:version", event => { event.returnValue = app.getVersion(); });
ipcMain.handle("history:list", () => historyWithAvailability());

ipcMain.handle("history:relink", async (_event, id: unknown) => {
    if (typeof id !== "string" || isPreparingToExit) return false;
    const entry = (await historyItem(id))?.item;
    if (!entry?.localFile || entry.direction !== "receive" || entry.status !== "complete" || entry.folderCount)
        return false;
    const result = await dialog.showOpenDialog({
        title: "重新关联「" + entry.fileName + "」", properties: ["openFile"],
        defaultPath: entry.destination,
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const file = await observe(result.filePaths[0]);
    return !!file && relinkDownload(id, file);
});

ipcMain.handle("history:thumbnail", async (_event, id: unknown) => {
    if (typeof id !== "string" || isPreparingToExit) return;
    const record = await historyItem(id);
    const entry = record?.item;
    if (!entry?.localFile || !entry.destination || entry.direction !== "receive" || entry.status !== "complete" ||
        !/\.(png|jpe?g|webp|gif|cr3|heic|avif)$/i.test(entry.localFile)) return;
    const file = await observe(entry.localFile);
    if (!file || !record?.key || file.key !== record.key ||
        !isPathStrictlyWithin(await fs.realpath(entry.destination), await fs.realpath(file.path))) return;
    const image = await nativeImage.createThumbnailFromPath(file.path, { width: 80, height: 80 });
    if (!image.isEmpty()) return image.toDataURL();
});

function includeResolvedIdentity<T extends object>(
    response: T,
    identityFile: string | undefined,
): T & { identityFile?: string } {
    return identityFile ? { ...response, identityFile } : response;
}

ipcMain.handle(
    "history:clear",
    async (): Promise<ClearTransferHistoryResponse> => {
        if (isPreparingToExit) {
            return { ok: false, message: "应用正在退出" };
        }
        await inbox.clear();
        return { ok: true };
    },
);

ipcMain.handle(
    "transfer:send",
    async (_event, payload: unknown): Promise<SendFilesResponse> => {
        if (isPreparingToExit) {
            return { ok: false, taskIds: [], message: "应用正在退出" };
        }
        const validation = validateTransferConnectionEnvelope<SendFilesRequest>(
            payload,
            "send",
        );
        if (!validation.ok) {
            return { ok: false, taskIds: [], message: validation.message };
        }
        const validatedPayload = validation.value;
        return trackActiveTransfer(async () => {
            if (isPreparingToExit) {
                return { ok: false, taskIds: [], message: "应用正在退出" };
            }
            const identityCheck = await preflightSshIdentity(
                validatedPayload.identityFile,
            );
            if (!identityCheck.ok) {
                return {
                    ok: false,
                    taskIds: [],
                    errorCode: identityCheck.errorCode,
                    identityFile: identityCheck.identityFile,
                    message: identityCheck.message,
                };
            }
            const preparedPayload: SendFilesRequest =
                identityCheck.identityFile
                    ? {
                          ...validatedPayload,
                          identityFile: identityCheck.identityFile,
                      }
                    : validatedPayload;
            if (isPreparingToExit) {
                return { ok: false, taskIds: [], message: "应用正在退出" };
            }
            if (preparedPayload.files.length === 0) {
                const response = await sendFilesWithSftp(
                    preparedPayload,
                    sendTransferUpdate,
                );
                return includeResolvedIdentity(
                    response,
                    preparedPayload.identityFile,
                );
            }
            try {
                const batch = await createTransferJournalBatch(
                    "send",
                    preparedPayload,
                );
                if (isPreparingToExit) {
                    return {
                        ok: false,
                        taskIds: preparedPayload.files.map((file) => file.id),
                        message: "应用正在退出，任务将在下次启动后等待恢复",
                    };
                }
                const response = await executeJournalBatch(batch);
                return includeResolvedIdentity(
                    response,
                    preparedPayload.identityFile,
                );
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
                const response = await reportJournalCreationFailure(
                    "send",
                    preparedPayload,
                    error,
                );
                return includeResolvedIdentity(
                    response,
                    preparedPayload.identityFile,
                );
            }
        });
    },
);

ipcMain.handle(
    "remote:browse",
    async (
        _event,
        request: unknown,
    ): Promise<BrowseRemoteDirectoryResponse> => {
        if (isPreparingToExit) {
            return { ok: false, entries: [], message: "应用正在退出" };
        }
        const validation = validateBrowseRemoteDirectoryRequest(request);
        if (!validation.ok) {
            return { ok: false, entries: [], message: validation.message };
        }
        return trackSshOperation(async () => {
            if (isPreparingToExit) {
                return { ok: false, entries: [], message: "应用正在退出" };
            }
            const identityCheck = await preflightSshIdentity(
                validation.value.identityFile,
            );
            if (!identityCheck.ok) {
                return {
                    ok: false,
                    entries: [],
                    errorCode: identityCheck.errorCode,
                    identityFile: identityCheck.identityFile,
                    message: identityCheck.message,
                };
            }
            const preparedRequest: BrowseRemoteDirectoryRequest =
                identityCheck.identityFile
                    ? {
                          ...validation.value,
                          identityFile: identityCheck.identityFile,
                      }
                    : validation.value;
            if (isPreparingToExit) {
                return { ok: false, entries: [], message: "应用正在退出" };
            }
            const response = await browseRemoteDirectory(preparedRequest);
            return includeResolvedIdentity(
                response,
                preparedRequest.identityFile,
            );
        });
    },
);

let previewController: AbortController | undefined;
ipcMain.handle("remote:cancel-preview", () => previewController?.abort());
ipcMain.handle("remote:preview", async (_event, request: unknown): Promise<RemotePreviewResponse> => {
    const validation = validateBrowseRemoteDirectoryRequest(request);
    if (!validation.ok) return { ok: false, message: validation.message };
    if (isPreparingToExit) return { ok: false, message: "应用正在退出" };
    previewController?.abort();
    const controller = new AbortController();
    previewController = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
    try {
        return await trackSshOperation(() => previewRemoteFile(validation.value, signal));
    } finally {
        if (previewController === controller) previewController = undefined;
    }
});

ipcMain.handle(
    "remote:prepare-upload-destination",
    async (
        _event,
        request: unknown,
    ): Promise<PrepareRemoteDestinationResponse> => {
        if (isPreparingToExit) {
            return { ok: false, message: "应用正在退出" };
        }
        const validation = validatePrepareRemoteDestinationRequest(request);
        if (!validation.ok) {
            return { ok: false, message: validation.message };
        }
        if (!validation.value.hostKeyFingerprint) {
            return {
                ok: false,
                errorCode: "HOST_KEY_MISMATCH",
                message: "请先确认远端设备的主机指纹",
            };
        }
        return trackSshOperation(async () => {
            if (isPreparingToExit) {
                return { ok: false, message: "应用正在退出" };
            }
            const identityCheck = await preflightSshIdentity(
                validation.value.identityFile,
            );
            if (!identityCheck.ok) {
                return {
                    ok: false,
                    errorCode: identityCheck.errorCode,
                    identityFile: identityCheck.identityFile,
                    message: identityCheck.message,
                };
            }
            const preparedRequest: PrepareRemoteDestinationRequest =
                identityCheck.identityFile
                    ? {
                          ...validation.value,
                          identityFile: identityCheck.identityFile,
                      }
                    : validation.value;
            if (isPreparingToExit) {
                return { ok: false, message: "应用正在退出" };
            }
            const response = await prepareRemoteUploadDestination(
                preparedRequest,
            );
            return includeResolvedIdentity(
                response,
                preparedRequest.identityFile,
            );
        });
    },
);

ipcMain.handle(
    "remote:prepare-download",
    async (
        _event,
        request: unknown,
    ): Promise<PrepareRemoteDownloadResponse> => {
        if (isPreparingToExit) {
            return {
                ok: false,
                files: [],
                directories: [],
                folders: [],
                skippedCount: 0,
                message: "应用正在退出",
            };
        }
        const validation = validatePrepareRemoteDownloadRequest(request);
        if (!validation.ok) {
            return {
                ok: false,
                files: [],
                directories: [],
                folders: [],
                skippedCount: 0,
                message: validation.message,
            };
        }
        return trackSshOperation(async () => {
            if (isPreparingToExit) {
                return {
                    ok: false,
                    files: [],
                    directories: [],
                    folders: [],
                    skippedCount: 0,
                    message: "应用正在退出",
                };
            }
            const identityCheck = await preflightSshIdentity(
                validation.value.identityFile,
            );
            if (!identityCheck.ok) {
                return {
                    ok: false,
                    files: [],
                    directories: [],
                    folders: [],
                    skippedCount: 0,
                    errorCode: identityCheck.errorCode,
                    identityFile: identityCheck.identityFile,
                    message: identityCheck.message,
                };
            }
            const preparedRequest: PrepareRemoteDownloadRequest =
                identityCheck.identityFile
                    ? {
                          ...validation.value,
                          identityFile: identityCheck.identityFile,
                      }
                    : validation.value;
            if (isPreparingToExit) {
                return {
                    ok: false,
                    files: [],
                    directories: [],
                    folders: [],
                    skippedCount: 0,
                    message: "应用正在退出",
                };
            }
            const response = await prepareRemoteDownload(preparedRequest);
            return includeResolvedIdentity(
                response,
                preparedRequest.identityFile,
            );
        });
    },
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
        payload: unknown,
    ): Promise<DownloadFilesResponse> => {
        if (isPreparingToExit) {
            return { ok: false, taskIds: [], message: "应用正在退出" };
        }
        const validation =
            validateTransferConnectionEnvelope<DownloadFilesRequest>(
                payload,
                "receive",
            );
        if (!validation.ok) {
            return { ok: false, taskIds: [], message: validation.message };
        }
        const validatedPayload = validation.value;
        return trackActiveTransfer(async () => {
            if (isPreparingToExit) {
                return { ok: false, taskIds: [], message: "应用正在退出" };
            }
            const identityCheck = await preflightSshIdentity(
                validatedPayload.identityFile,
            );
            if (!identityCheck.ok) {
                return {
                    ok: false,
                    taskIds: [],
                    errorCode: identityCheck.errorCode,
                    identityFile: identityCheck.identityFile,
                    message: identityCheck.message,
                };
            }
            const preparedPayload: DownloadFilesRequest =
                identityCheck.identityFile
                    ? {
                          ...validatedPayload,
                          identityFile: identityCheck.identityFile,
                      }
                    : validatedPayload;
            if (isPreparingToExit) {
                return { ok: false, taskIds: [], message: "应用正在退出" };
            }
            if (preparedPayload.files.length === 0) {
                const response = await downloadFilesWithSftp(
                    preparedPayload,
                    sendTransferUpdate,
                );
                return includeResolvedIdentity(
                    response,
                    preparedPayload.identityFile,
                );
            }
            try {
                const batch = await createTransferJournalBatch(
                    "receive",
                    preparedPayload,
                );
                if (isPreparingToExit) {
                    return {
                        ok: false,
                        taskIds: preparedPayload.files.map((file) => file.id),
                        message: "应用正在退出，任务将在下次启动后等待恢复",
                    };
                }
                const response = await executeJournalBatch(batch);
                return includeResolvedIdentity(
                    response,
                    preparedPayload.identityFile,
                );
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
                const response = await reportJournalCreationFailure(
                    "receive",
                    preparedPayload,
                    error,
                );
                return includeResolvedIdentity(
                    response,
                    preparedPayload.identityFile,
                );
            }
        });
    },
);

function normalizeTransferIds(ids: string[]) {
    return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
}

function withResolvedJournalIdentity(
    batch: TransferJournalBatch,
    identityFile: string | undefined,
): TransferJournalBatch {
    if (!identityFile) {
        return batch;
    }
    return batch.direction === "send"
        ? {
              ...batch,
              request: { ...batch.request, identityFile },
          }
        : {
              ...batch,
              request: { ...batch.request, identityFile },
          };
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
                        const identityCheck = await preflightSshIdentity(
                            batch.request.identityFile,
                        );
                        if (!identityCheck.ok) {
                            return {
                                ok: false,
                                errorCode: identityCheck.errorCode,
                                identityFile: identityCheck.identityFile,
                                message: identityCheck.message,
                            };
                        }
                        if (isPreparingToExit) {
                            return { ok: false, message: "应用正在退出" };
                        }
                        const response = await executeJournalBatch(
                            withResolvedJournalIdentity(
                                batch,
                                identityCheck.identityFile,
                            ),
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
        ...(batch.direction === "receive" && task.status === "complete" && task.finalPath
            ? { localFile: task.finalPath }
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

async function cleanupStaleClipboardImages(shouldAbort = () => false) {
    const batches = await listTransferJournalBatches();
    if (shouldAbort()) {
        return 0;
    }
    const referencedPaths = new Set<string>();
    batches.forEach((batch) => {
        if (batch.direction !== "send") {
            return;
        }
        batch.request.files.forEach((file) => {
            if (file.path) {
                referencedPaths.add(file.path);
            }
        });
    });
    return cleanupClipboardImageCache(
        app.getPath("userData"),
        referencedPaths,
    );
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

ipcMain.handle("transfer:prioritize", (_event, request: TransferControlRequest): TransferControlResponse => {
    const ids = request?.ids ?? [request?.id];
    if (!Array.isArray(ids) || !ids.length || ids.length > 100000 ||
        !ids.every(id => typeof id === "string" && id.length > 0 && id.length <= 512)) {
        return { ok: false, message: "传输任务无效" };
    }
    return processTransferScheduler.prioritize(new Set(ids))
        ? { ok: true }
        : { ok: false, message: "任务未在排队，可能正在准备或已开始传输" };
});

ipcMain.handle(
    "transfer:pause",
    (_event, request: TransferControlRequest): TransferControlResponse =>
        controlTransfers(request, id => cloud.uploads.control(id, "pause") ?? pauseTransfer(id)),
);

ipcMain.handle(
    "transfer:resume",
    (_event, request: TransferControlRequest): TransferControlResponse =>
        controlTransfers(request, id => cloud.uploads.control(id, "resume") ?? resumeTransfer(id)),
);

ipcMain.handle(
    "transfer:cancel",
    (_event, request: TransferControlRequest): TransferControlResponse =>
        controlTransfers(request, id => cloud.uploads.control(id, "cancel") ?? cancelTransfer(id)),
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

ipcMain.handle("window:quit", (event): void => {
    if (BrowserWindow.fromWebContents(event.sender)) app.quit();
});

function createWindow() {
    const window = new BrowserWindow({
        width: 960,
        height: 740,
        minWidth: 820,
        minHeight: 620,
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

    window.webContents.setWindowOpenHandler(({ url }) => {
        shell.openExternal(url);
        return { action: "deny" };
    });
    window.once("closed", () => {
        previewController?.abort();
        void stopPhoneTransfer();
    });
    window.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) void stopPhoneTransfer();
    });
    window.webContents.on("render-process-gone", (_event, details) => {
        void stopPhoneTransfer();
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

    cloud.start();
    startDirectInbox(window);
    inbox.start(window);
    try {
        attachQuickWindow(window, () => allowExitWithActiveTransfers, path.join(app.getPath("userData"), "window-layout.json"));
    } catch {
        reportDiagnostic("warn", "window", "tray-unavailable");
    }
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

    const reopenWindow = () => {
        const [window] = BrowserWindow.getAllWindows();
        if (window) restoreWindow(window);
        else if (app.isReady()) createWindow();
    };
    app.on("second-instance", reopenWindow);

    app.whenReady().then(async () => {
        await initializeDiagnosticLogging().catch(() => undefined);
        let startupPersistenceWasReset = false;
        setDurableJsonEventListener((event) => {
            if (event.kind === "reset-after-corruption") {
                startupPersistenceWasReset = true;
            }
            return logDiagnostic(
                event.kind === "reset-after-corruption" ? "error" : "warn",
                "persistence",
                event.kind,
                { label: event.label, time: event.time },
            );
        });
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
        let journalRecoverySucceeded = false;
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
            journalRecoverySucceeded = true;
        } catch (error) {
            reportDiagnostic(
                "error",
                "persistence",
                "journal-startup-recovery-failed",
                { error },
            );
        }
        if (journalRecoverySucceeded && !startupPersistenceWasReset) {
            try {
                const deletedCount = await cleanupStaleClipboardImages(
                    () => startupPersistenceWasReset,
                );
                if (deletedCount > 0) {
                    reportDiagnostic(
                        "info",
                        "clipboard",
                        "image-cache-cleaned",
                        { deletedCount },
                    );
                }
            } catch (error) {
                // Fail closed: if the journal cannot be read, no cached source
                // image is removed and interrupted uploads remain recoverable.
                reportDiagnostic(
                    "warn",
                    "clipboard",
                    "image-cache-cleanup-failed",
                    { error },
                );
            }
        }
        registerUpdates(
            () => isPreparingToExit || !!closeConfirmationPromise || hasActiveTransfers(),
            async () => {
                await prepareForExit();
                allowExitWithActiveTransfers = true;
            },
        );
        createWindow();
        if (process.platform === "win32") registerWindowsReceipts();

        app.on("activate", reopenWindow);
    });

    app.on("window-all-closed", () => {
        if (process.platform !== "darwin") {
            app.quit();
        }
    });
}
