import {
    constants as fsConstants,
    createReadStream,
    createWriteStream,
} from "node:fs";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
    Readable,
    Transform,
    type TransformCallback,
    type Writable,
} from "node:stream";
import { pipeline } from "node:stream/promises";
import { Client, type ConnectConfig, type SFTPWrapper } from "ssh2";
import type {
    BrowseRemoteDirectoryRequest,
    BrowseRemoteDirectoryResponse,
    RemotePreviewResponse,
    DownloadDirectoryPayload,
    DownloadFilesRequest,
    DownloadFilesResponse,
    PrepareRemoteDestinationRequest,
    PrepareRemoteDestinationResponse,
    PrepareRemoteDownloadRequest,
    PrepareRemoteDownloadResponse,
    RemoteDirectoryEntry,
    SendFilesRequest,
    SendFilesResponse,
    TransferControlResponse,
    TransferFilePayload,
    TransferProgressEvent,
    TransferStatus,
    TransferVerification,
} from "./ipc.js";
import {
    expandRemoteDownloadRoots,
    RemoteDownloadLimitError,
    RemoteDownloadRootError,
} from "./remote-tree.js";
import {
    fingerprintHostKey,
    loadSshIdentityForConnection,
    SshPassphraseRequiredError,
} from "./ssh-auth.js";
import {
    classifyTransferError,
    TransferIntegrityError,
    TransferSourceChangedError,
    type TransferErrorContext,
    type TransferErrorInfo,
} from "./transfer-errors.js";
import {
    assertPathWithinBase,
    parseTransferRelativePath,
    sanitizeLocalPathSegment,
} from "./transfer-paths.js";
import {
    AsyncMutex,
    processTransferScheduler,
    type TransferSchedulerPermit,
} from "./transfer-scheduler.js";

type EmitTransferUpdate = (update: TransferProgressEvent) => void;

export type TransferCheckpoint = {
    taskId: string;
    direction: "send" | "receive";
    finalPath: string;
    temporaryPath: string;
    transferredBytes: number;
    totalBytes: number;
    sourceSize: number;
    sourceModifiedAt?: string;
    completed?: boolean;
};

export type SerializedDownloadDirectoryLayout = Record<
    string,
    Record<string, string>
>;

export type TransferCleanupResult = {
    taskId: string;
    completed: boolean;
};

export type TransferReliabilityOptions = {
    checkpoints?: TransferCheckpoint[];
    downloadDirectoryLayout?: SerializedDownloadDirectoryLayout;
    onUploadsFinished?: (sftp: SFTPWrapper, directory: string) => Promise<void>;
    onCheckpoint?: (checkpoint: TransferCheckpoint) => void | Promise<void>;
    onCleanup?: (result: TransferCleanupResult) => void | Promise<void>;
    onDirectoryLayout?: (
        layout: SerializedDownloadDirectoryLayout,
    ) => void | Promise<void>;
};

type TransferBatch = {
    id: string;
    controls: TransferControl[];
    client?: Client;
    pathMutex: AsyncMutex;
    finalPathOwners: Map<string, string>;
    temporaryPathOwners: Map<string, string>;
    pathReservationErrors: Map<string, Error>;
    ensuredRemoteDirectories: Set<string>;
};

type PausedChunk = {
    chunk: Buffer;
    callback: TransformCallback;
};

class TransferPauseGate extends Transform {
    private flowPaused = false;
    private pausedChunk?: PausedChunk;

    constructor(private readonly onChunk: (chunk: Buffer) => void) {
        super();
    }

    pauseFlow() {
        this.flowPaused = true;
    }

    resumeFlow() {
        this.flowPaused = false;
        const pausedChunk = this.pausedChunk;
        this.pausedChunk = undefined;
        if (pausedChunk) {
            this.forwardChunk(pausedChunk);
        }
    }

    abortFlow(error: Error) {
        const pausedChunk = this.pausedChunk;
        this.pausedChunk = undefined;
        if (pausedChunk) {
            pausedChunk.callback(error);
            return;
        }
        this.once("error", () => undefined);
        this.destroy(error);
    }

    override _transform(
        chunk: Buffer,
        _encoding: BufferEncoding,
        callback: TransformCallback,
    ) {
        if (this.flowPaused) {
            this.pausedChunk = { chunk, callback };
            return;
        }
        this.forwardChunk({ chunk, callback });
    }

    private forwardChunk(pausedChunk: PausedChunk) {
        this.onChunk(pausedChunk.chunk);
        pausedChunk.callback(null, pausedChunk.chunk);
    }
}

type TransferControl = {
    file: TransferFilePayload;
    status: TransferStatus;
    transferredBytes: number;
    speedBytesPerSecond: number;
    lastSampleAt: number;
    lastSampleBytes: number;
    emitUpdate: EmitTransferUpdate;
    batch: TransferBatch;
    started: boolean;
    readStream?: Readable;
    pauseGate?: TransferPauseGate;
    remoteStream?: Writable;
    resumeWaiting?: () => void;
    cleanupReported?: boolean;
};

const transferControls = new Map<string, TransferControl>();
const defaultIdentityFiles = ["id_ed25519", "id_ecdsa", "id_rsa"];

function createTransferBatch(): TransferBatch {
    return {
        id: crypto.randomUUID(),
        controls: [],
        pathMutex: new AsyncMutex(),
        finalPathOwners: new Map(),
        temporaryPathOwners: new Map(),
        pathReservationErrors: new Map(),
        ensuredRemoteDirectories: new Set(),
    };
}

type SshConnectionRequest = {
    host: string;
    port?: number;
    username?: string;
    identityFile?: string;
    hostKeyFingerprint?: string;
};

type SshConnectCandidates = {
    configs: ConnectConfig[];
    deferredPassphraseError?: SshPassphraseRequiredError;
};

function emitControlUpdate(
    control: TransferControl,
    status: TransferStatus = control.status,
    error?: TransferErrorInfo,
) {
    control.status = status;
    control.emitUpdate({
        id: control.file.id,
        transferredBytes: Math.min(
            control.file.size,
            Math.max(0, control.transferredBytes),
        ),
        totalBytes: control.file.size,
        speedBytesPerSecond:
            status === "running" ? control.speedBytesPerSecond : 0,
        status,
        ...(error
            ? {
                  errorMessage: error.message,
                  errorCode: error.code,
                  retryable: error.retryable,
              }
            : {}),
    });
}

function classifyAndEmitTransferError(
    control: TransferControl,
    error: unknown,
    context: TransferErrorContext,
) {
    const classified = classifyTransferError(error, context);
    control.speedBytesPerSecond = 0;
    emitControlUpdate(
        control,
        classified.retryable ? "interrupted" : "failed",
        classified,
    );
    return classified;
}

function isCanceled(control: TransferControl) {
    return control.status === "canceled";
}

function isInterrupted(control: TransferControl) {
    return control.status === "interrupted";
}

function isStopped(control: TransferControl) {
    return isCanceled(control) || isInterrupted(control);
}

function getInterruptionError() {
    const error = Object.assign(new Error("SSH 连接已关闭"), {
        code: "ECONNRESET",
    });
    return {
        error,
        classified: classifyTransferError(error, {
            phase: "transfer",
        }),
    };
}

// 取消或断线时流可能已经被 pipeline 释放，没有监听者的 error 会被 Node 当成
// 未捕获异常抛出。这里挂一个一次性监听，错误仍会通过 pipeline 正常传播。
function destroyTransferStream(
    stream: Readable | Writable | undefined,
    error: Error,
) {
    if (!stream || stream.destroyed) return;
    stream.once("error", () => undefined);
    stream.destroy(error);
}

function interruptBatchTransfers(batch: TransferBatch) {
    const { error, classified } = getInterruptionError();
    batch.controls.forEach((control) => {
        if (
            control.status !== "waiting" &&
            control.status !== "running" &&
            control.status !== "paused" &&
            control.status !== "verifying"
        ) {
            return;
        }
        const wasWaiting = control.status === "waiting";
        control.speedBytesPerSecond = 0;
        emitControlUpdate(control, "interrupted", classified);
        if (wasWaiting) {
            processTransferScheduler.revoke(control.file.id);
        } else {
            processTransferScheduler.cancel(control.file.id);
        }
        control.resumeWaiting?.();
        control.pauseGate?.abortFlow(error);
        destroyTransferStream(control.readStream, error);
        destroyTransferStream(control.remoteStream, error);
    });
}

export function isTransferActive(transferId: string) {
    return transferControls.has(transferId);
}

async function readDefaultIdentities() {
    const identities: Awaited<
        ReturnType<typeof loadSshIdentityForConnection>
    >[] = [];
    let passphraseError: SshPassphraseRequiredError | undefined;

    for (const fileName of defaultIdentityFiles) {
        const identityPath = path.join(os.homedir(), ".ssh", fileName);
        try {
            await fs.access(identityPath);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === "ENOENT") {
                continue;
            }
            throw error;
        }

        try {
            identities.push(await loadSshIdentityForConnection(identityPath));
        } catch (error) {
            if (
                error instanceof SshPassphraseRequiredError &&
                !passphraseError
            ) {
                passphraseError = error;
            }
            // A different default identity or the SSH agent may still work.
        }
    }

    return { identities, passphraseError };
}

async function createConnectConfigs(
    request: SshConnectionRequest,
): Promise<SshConnectCandidates> {
    const baseConfig: ConnectConfig = {
        host: request.host,
        port: request.port ?? 22,
        username: request.username?.trim() || os.userInfo().username,
        readyTimeout: 10_000,
        keepaliveInterval: 5_000,
        keepaliveCountMax: 3,
        ...(request.hostKeyFingerprint?.trim()
            ? {
                  hostVerifier: (key: Buffer) =>
                      fingerprintHostKey(key) ===
                      request.hostKeyFingerprint?.trim(),
              }
            : {}),
    };

    if (request.identityFile?.trim()) {
        const agentConfigs: ConnectConfig[] = process.env.SSH_AUTH_SOCK
            ? [{ ...baseConfig, agent: process.env.SSH_AUTH_SOCK }]
            : [];
        try {
            const identity = await loadSshIdentityForConnection(
                request.identityFile.trim(),
            );
            return {
                configs: [
                    ...agentConfigs,
                    {
                        ...baseConfig,
                        privateKey: identity.privateKey,
                        ...(identity.passphrase
                            ? { passphrase: identity.passphrase }
                            : {}),
                    },
                ],
            };
        } catch (error) {
            if (
                error instanceof SshPassphraseRequiredError &&
                agentConfigs.length > 0
            ) {
                return {
                    configs: agentConfigs,
                    deferredPassphraseError: error,
                };
            }
            throw error;
        }
    }

    const { identities, passphraseError } = await readDefaultIdentities();
    const configs: ConnectConfig[] = [];
    if (process.env.SSH_AUTH_SOCK) {
        configs.push({ ...baseConfig, agent: process.env.SSH_AUTH_SOCK });
    }
    identities.forEach((identity) => {
        configs.push({
            ...baseConfig,
            privateKey: identity.privateKey,
            ...(identity.passphrase
                ? { passphrase: identity.passphrase }
                : {}),
        });
    });

    return {
        configs: configs.length > 0 ? configs : [baseConfig],
        ...(passphraseError
            ? { deferredPassphraseError: passphraseError }
            : {}),
    };
}

function connectSsh(config: ConnectConfig, batch: TransferBatch) {
    return new Promise<Client>((resolve, reject) => {
        const client = new Client();
        let ready = false;
        batch.client = client;
        client.once("ready", () => {
            ready = true;
            resolve(client);
        });
        // ssh2 may emit both a protocol error and a later socket reset.
        // After ready, close handles interruption of the whole batch.
        client.on("error", (error) => {
            if (!ready) reject(error);
        });
        client.once("close", () => {
            if (ready) {
                interruptBatchTransfers(batch);
                return;
            }
            reject(new Error("SSH 连接已关闭"));
        });
        client.connect(config);
    });
}

async function connectSshWithFallback(
    candidates: SshConnectCandidates,
    batch: TransferBatch,
    signal?: AbortSignal,
) {
    let lastError: unknown;

    for (const config of candidates.configs) {
        signal?.throwIfAborted();
        if (batch.controls.length > 0 && batch.controls.every(isStopped)) {
            throw new Error("用户取消了传输");
        }

        try {
            return await connectSsh(config, batch);
        } catch (error) {
            lastError = error;
            batch.client?.destroy();
        }
    }

    throw (
        candidates.deferredPassphraseError ??
        lastError ??
        new Error("无法建立 SSH 连接")
    );
}

function openSftp(client: Client) {
    return new Promise<SFTPWrapper>((resolve, reject) => {
        client.sftp((error, sftp) => {
            if (error) {
                reject(error);
                return;
            }
            resolve(sftp);
        });
    });
}

function getRemoteHome(sftp: SFTPWrapper) {
    return new Promise<string>((resolve, reject) => {
        sftp.realpath(".", (error, absolutePath) => {
            if (error) {
                reject(error);
                return;
            }
            resolve(absolutePath);
        });
    });
}

function readRemoteDirectory(
    sftp: SFTPWrapper,
    remotePath: string,
    onSkippedEntry?: () => void,
) {
    return new Promise<BrowseRemoteDirectoryResponse["entries"]>(
        (resolve, reject) => {
            sftp.readdir(remotePath, (error, entries) => {
                if (error) {
                    reject(error);
                    return;
                }

                resolve(
                    entries
                        .filter((entry) => {
                            if (
                                entry.filename === "." ||
                                entry.filename === ".."
                            ) {
                                return false;
                            }
                            if (
                                entry.attrs.isDirectory() ||
                                entry.attrs.isFile()
                            ) {
                                return true;
                            }
                            onSkippedEntry?.();
                            return false;
                        })
                        .map((entry) => ({
                            name: entry.filename,
                            path: path.posix.join(remotePath, entry.filename),
                            type: entry.attrs.isDirectory()
                                ? ("directory" as const)
                                : ("file" as const),
                            size: entry.attrs.size,
                            ...(entry.attrs.mtime
                                ? {
                                      modifiedAt: new Date(
                                          entry.attrs.mtime * 1000,
                                      ).toISOString(),
                                  }
                                : {}),
                        }))
                        .sort((left, right) => {
                            if (left.type !== right.type) {
                                return left.type === "directory" ? -1 : 1;
                            }
                            return left.name.localeCompare(right.name, "zh-CN");
                        }),
                );
            });
        },
    );
}

function removeRemoteFile(sftp: SFTPWrapper, remotePath: string) {
    return new Promise<boolean>((resolve) => {
        try {
            sftp.unlink(remotePath, (error) => {
                resolve(!error || isMissingRemotePath(error));
            });
        } catch (error) {
            resolve(isMissingRemotePath(error));
        }
    });
}

function getRemoteAttributes(sftp: SFTPWrapper, remotePath: string) {
    return new Promise<Parameters<Parameters<SFTPWrapper["stat"]>[1]>[1]>(
        (resolve, reject) => {
            sftp.stat(remotePath, (error, attributes) => {
                if (error) {
                    reject(error);
                    return;
                }
                resolve(attributes);
            });
        },
    );
}

function getRemoteLinkAttributes(sftp: SFTPWrapper, remotePath: string) {
    return new Promise<Parameters<Parameters<SFTPWrapper["lstat"]>[1]>[1]>(
        (resolve, reject) => {
            sftp.lstat(remotePath, (error, attributes) => {
                if (error) {
                    reject(error);
                    return;
                }
                resolve(attributes);
            });
        },
    );
}

function createRemoteDirectory(sftp: SFTPWrapper, remotePath: string) {
    return new Promise<void>((resolve, reject) => {
        sftp.mkdir(remotePath, { mode: 0o755 }, (error) => {
            if (error) {
                reject(error);
                return;
            }
            resolve();
        });
    });
}

function isMissingRemotePath(error: unknown) {
    const remoteError = error as NodeJS.ErrnoException & { code?: number };
    return (
        remoteError.code === 2 ||
        remoteError.code === "ENOENT" ||
        remoteError.message === "No such file"
    );
}

function createRemoteNotDirectoryError(remotePath: string) {
    return Object.assign(new Error(`远端路径不是目录：${remotePath}`), {
        code: "INVALID_PATH",
        remoteNotDirectory: true as const,
    });
}

function isRemoteNotDirectoryError(error: unknown) {
    return (
        typeof error === "object" &&
        error !== null &&
        "remoteNotDirectory" in error &&
        error.remoteNotDirectory === true
    );
}

async function ensureRemoteDirectory(
    sftp: SFTPWrapper,
    remoteDirectory: string,
) {
    const segments = remoteDirectory.split("/").filter(Boolean);
    let currentPath = remoteDirectory.startsWith("/") ? "/" : "";

    for (const segment of segments) {
        currentPath = path.posix.join(currentPath, segment);
        try {
            const attributes = await getRemoteAttributes(sftp, currentPath);
            if (!attributes.isDirectory()) {
                throw createRemoteNotDirectoryError(currentPath);
            }
        } catch (error) {
            if (!isMissingRemotePath(error)) {
                throw error;
            }
            try {
                await createRemoteDirectory(sftp, currentPath);
            } catch (createError) {
                let attributes: Awaited<
                    ReturnType<typeof getRemoteAttributes>
                >;
                try {
                    attributes = await getRemoteAttributes(
                        sftp,
                        currentPath,
                    );
                } catch {
                    // Preserve the mkdir failure when the follow-up stat fails.
                    throw createError;
                }
                if (attributes.isDirectory()) {
                    continue;
                }
                throw createRemoteNotDirectoryError(currentPath);
            }
        }
    }
}

async function remotePathExists(sftp: SFTPWrapper, remotePath: string) {
    try {
        await getRemoteAttributes(sftp, remotePath);
        return true;
    } catch (error) {
        if (isMissingRemotePath(error)) {
            return false;
        }
        throw error;
    }
}

async function createAvailableRemotePath(
    sftp: SFTPWrapper,
    remoteDirectory: string,
    fileName: string,
    isReserved: (candidate: string) => boolean = () => false,
) {
    const safeName = path.posix.basename(fileName);
    const extension = path.posix.extname(safeName);
    const baseName = path.posix.basename(safeName, extension);
    let candidate = path.posix.join(remoteDirectory, safeName);
    let copyIndex = 1;

    while (
        isReserved(candidate) ||
        (await remotePathExists(sftp, candidate))
    ) {
        candidate = path.posix.join(
            remoteDirectory,
            `${baseName} (${copyIndex})${extension}`,
        );
        copyIndex += 1;
    }
    return candidate;
}

function normalizeRemoteReservationPath(remotePath: string) {
    return path.posix.normalize(remotePath);
}

function normalizeLocalReservationPath(localPath: string) {
    const normalized = path.resolve(localPath);
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function createPathReservationConflictError() {
    return Object.assign(
        new Error("批次内多个任务使用了同一个目标或临时路径"),
        { code: "EEXIST", skipTransferCleanup: true as const },
    );
}

function skipsTransferCleanup(error: unknown) {
    return (
        typeof error === "object" &&
        error !== null &&
        "skipTransferCleanup" in error &&
        error.skipTransferCleanup === true
    );
}

function reserveBatchPath(
    batch: TransferBatch,
    kind: "final" | "temporary",
    reservationPath: string,
    taskId: string,
) {
    const targetOwners =
        kind === "final"
            ? batch.finalPathOwners
            : batch.temporaryPathOwners;
    const otherOwners =
        kind === "final"
            ? batch.temporaryPathOwners
            : batch.finalPathOwners;
    const targetOwner = targetOwners.get(reservationPath);
    const otherOwner = otherOwners.get(reservationPath);
    if (
        (targetOwner !== undefined && targetOwner !== taskId) ||
        otherOwner !== undefined
    ) {
        throw createPathReservationConflictError();
    }
    targetOwners.set(reservationPath, taskId);
}

function reserveInitialCheckpointPaths(
    batch: TransferBatch,
    controls: TransferControl[],
    reliability: TransferReliabilityOptions | undefined,
    direction: TransferCheckpoint["direction"],
) {
    const normalizePath =
        direction === "send"
            ? normalizeRemoteReservationPath
            : normalizeLocalReservationPath;
    controls.forEach((control) => {
        const checkpoint = reliability?.checkpoints?.find(
            (item) => item.taskId === control.file.id,
        );
        if (!checkpoint || checkpoint.direction !== direction) {
            return;
        }
        try {
            reserveBatchPath(
                batch,
                "final",
                normalizePath(checkpoint.finalPath),
                control.file.id,
            );
            reserveBatchPath(
                batch,
                "temporary",
                normalizePath(checkpoint.temporaryPath),
                control.file.id,
            );
        } catch (error) {
            batch.pathReservationErrors.set(
                control.file.id,
                error instanceof Error
                    ? error
                    : createPathReservationConflictError(),
            );
        }
    });
}

function renameRemoteFile(
    sftp: SFTPWrapper,
    sourcePath: string,
    destinationPath: string,
) {
    return new Promise<void>((resolve, reject) => {
        sftp.rename(sourcePath, destinationPath, (error) => {
            if (error) {
                reject(error);
                return;
            }
            resolve();
        });
    });
}

function resolveRemoteDirectory(remoteHome: string, destination?: string) {
    const normalized = (destination?.trim() || "~/").replaceAll("\\", "/");

    if (normalized === "~") {
        return remoteHome;
    }

    if (normalized.startsWith("~/")) {
        return path.posix.join(remoteHome, normalized.slice(2));
    }

    if (path.posix.isAbsolute(normalized)) {
        return path.posix.normalize(normalized);
    }

    return path.posix.join(remoteHome, normalized);
}

function resolveRelativeUploadPath(file: TransferFilePayload) {
    const rawPath = file.relativePath?.trim() || file.name;
    const normalizedPath =
        process.platform === "win32"
            ? rawPath.replaceAll("\\", "/")
            : rawPath;

    if (
        !normalizedPath ||
        normalizedPath.includes("\0") ||
        path.posix.isAbsolute(normalizedPath) ||
        /^[a-zA-Z]:\//.test(normalizedPath)
    ) {
        throw new Error("文件相对路径无效");
    }

    const segments = normalizedPath.split("/");
    if (
        segments.some(
            (segment) =>
                segment.length === 0 || segment === "." || segment === "..",
        )
    ) {
        throw new Error("文件相对路径无效");
    }

    return segments.join("/");
}

type SourceSnapshot = {
    size: number;
    modifiedAt?: string;
};

function createCheckpoint(
    control: TransferControl,
    direction: TransferCheckpoint["direction"],
    finalPath: string,
    temporaryPath: string,
    source: SourceSnapshot,
    completed = false,
): TransferCheckpoint {
    return {
        taskId: control.file.id,
        direction,
        finalPath,
        temporaryPath,
        transferredBytes: Math.min(
            source.size,
            Math.max(0, control.transferredBytes),
        ),
        totalBytes: source.size,
        sourceSize: source.size,
        ...(source.modifiedAt ? { sourceModifiedAt: source.modifiedAt } : {}),
        ...(completed ? { completed: true } : {}),
    };
}

function getInitialCheckpoint(
    reliability: TransferReliabilityOptions | undefined,
    control: TransferControl,
    direction: TransferCheckpoint["direction"],
) {
    const checkpoint = reliability?.checkpoints?.find(
        (item) => item.taskId === control.file.id,
    );
    if (checkpoint && checkpoint.direction !== direction) {
        throw new Error("断点状态无效：传输方向不一致");
    }
    return checkpoint;
}

async function persistCheckpoint(
    reliability: TransferReliabilityOptions | undefined,
    checkpoint: TransferCheckpoint,
) {
    await reliability?.onCheckpoint?.(checkpoint);
}

async function reportCleanup(
    reliability: TransferReliabilityOptions | undefined,
    control: TransferControl,
    completed: boolean,
) {
    if (control.cleanupReported) {
        return;
    }
    control.cleanupReported = true;
    try {
        await reliability?.onCleanup?.({
            taskId: control.file.id,
            completed,
        });
    } catch {
        // Persistence failures must not rewrite the already established result.
    }
}

function assertRemotePathWithinBase(basePath: string, candidatePath: string) {
    const relative = path.posix.relative(
        path.posix.resolve(basePath),
        path.posix.resolve(candidatePath),
    );
    if (
        relative === ".." ||
        relative.startsWith("../") ||
        path.posix.isAbsolute(relative)
    ) {
        throw new Error("远端传输路径超出目标目录");
    }
}

function normalizeModifiedAt(value: string | undefined) {
    if (!value) {
        return undefined;
    }
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? timestamp : undefined;
}

function assertSourceMatches(
    expected: SourceSnapshot,
    actual: SourceSnapshot,
) {
    const expectedModifiedAt = normalizeModifiedAt(expected.modifiedAt);
    const actualModifiedAt = normalizeModifiedAt(actual.modifiedAt);
    if (
        expected.size !== actual.size ||
        (expectedModifiedAt !== undefined &&
            actualModifiedAt !== expectedModifiedAt)
    ) {
        throw new TransferSourceChangedError();
    }
}

async function getLocalSourceSnapshot(filePath: string): Promise<SourceSnapshot> {
    const attributes = await fs.stat(filePath);
    if (!attributes.isFile()) {
        throw new Error("本机源文件不存在");
    }
    return {
        size: attributes.size,
        modifiedAt: attributes.mtime.toISOString(),
    };
}

function getRemoteSourceSnapshot(
    attributes: Awaited<ReturnType<typeof getRemoteAttributes>>,
): SourceSnapshot {
    if (!attributes.isFile()) {
        throw new Error("远端源文件不存在");
    }
    return {
        size: attributes.size,
        ...(attributes.mtime
            ? { modifiedAt: new Date(attributes.mtime * 1000).toISOString() }
            : {}),
    };
}

async function getLocalFileSize(filePath: string) {
    const attributes = await fs.stat(filePath);
    if (!attributes.isFile()) {
        throw new Error("临时路径不是文件");
    }
    return attributes.size;
}

async function hashReadable(stream: Readable) {
    const hash = crypto.createHash("sha256");
    for await (const chunk of stream) {
        hash.update(chunk as Buffer);
    }
    return hash.digest("hex");
}

function hashLocalFile(filePath: string) {
    return hashReadable(createReadStream(filePath));
}

function hashRemoteFile(sftp: SFTPWrapper, remotePath: string) {
    return hashReadable(sftp.createReadStream(remotePath));
}

function assertMatchingSize(actualSize: number, expectedSize: number) {
    if (actualSize !== expectedSize) {
        throw new TransferIntegrityError("SIZE_MISMATCH", {
            expected: expectedSize,
            actual: actualSize,
        });
    }
}

async function verifySha256(
    sourceHash: Promise<string>,
    destinationHash: Promise<string>,
) {
    const [expected, actual] = await Promise.all([
        sourceHash,
        destinationHash,
    ]);
    if (expected !== actual) {
        throw new TransferIntegrityError("CHECKSUM_MISMATCH", {
            expected,
            actual,
        });
    }
}

function waitUntilTransferCanStart(control: TransferControl) {
    if (control.status !== "paused") {
        return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
        control.resumeWaiting = resolve;
    });
}

function isTerminal(control: TransferControl) {
    return (
        control.status === "complete" ||
        control.status === "failed" ||
        control.status === "canceled" ||
        control.status === "interrupted"
    );
}

class TransferRescheduleError extends Error {}

async function waitForScheduledTransfer(
    control: TransferControl,
    permit: TransferSchedulerPermit,
) {
    if (permit.released) {
        throw new TransferRescheduleError();
    }
    await waitUntilTransferCanStart(control);
    control.resumeWaiting = undefined;
    if (permit.released) {
        throw new TransferRescheduleError();
    }
    if (isCanceled(control)) {
        throw new Error("用户取消了传输");
    }
    if (isInterrupted(control)) {
        throw getInterruptionError().error;
    }
}

async function runScheduledTransfer(
    control: TransferControl,
    operation: (permit: TransferSchedulerPermit) => Promise<void>,
) {
    while (!isTerminal(control)) {
        await waitUntilTransferCanStart(control);
        control.resumeWaiting = undefined;
        if (isTerminal(control)) {
            return;
        }

        const permit = await processTransferScheduler.acquire(
            control.batch.id,
            control.file.id,
        );
        if (!permit) {
            continue;
        }

        if (control.status === "paused" || isTerminal(control)) {
            permit.release();
            continue;
        }

        control.lastSampleAt = Date.now();
        control.lastSampleBytes = control.transferredBytes;
        try {
            await operation(permit);
        } catch (error) {
            if (error instanceof TransferRescheduleError) {
                continue;
            }
            throw error;
        } finally {
            permit.release();
        }
        return;
    }
}

async function runTransferWorkers(
    controls: TransferControl[],
    operation: (control: TransferControl) => Promise<void>,
) {
    let nextIndex = 0;
    const workerCount = Math.min(2, controls.length);
    await Promise.all(
        Array.from({ length: workerCount }, async () => {
            while (nextIndex < controls.length) {
                const control = controls[nextIndex];
                nextIndex += 1;
                await operation(control);
            }
        }),
    );
}

function isBatchPathReserved(batch: TransferBatch, reservationPath: string) {
    return (
        batch.finalPathOwners.has(reservationPath) ||
        batch.temporaryPathOwners.has(reservationPath)
    );
}

async function resolveUploadTransferPaths(
    sftp: SFTPWrapper,
    remoteDirectory: string,
    control: TransferControl,
    initialCheckpoint: TransferCheckpoint | undefined,
) {
    return control.batch.pathMutex.runExclusive(async () => {
        const reservationError = control.batch.pathReservationErrors.get(
            control.file.id,
        );
        if (reservationError) {
            throw reservationError;
        }

        const relativeUploadPath = resolveRelativeUploadPath(control.file);
        const relativeDirectory = path.posix.dirname(relativeUploadPath);
        const requestedDirectory =
            relativeDirectory === "."
                ? remoteDirectory
                : path.posix.join(remoteDirectory, relativeDirectory);
        const remotePath =
            initialCheckpoint?.finalPath ??
            (await createAvailableRemotePath(
                sftp,
                requestedDirectory,
                path.posix.basename(relativeUploadPath),
                (candidate) =>
                    isBatchPathReserved(
                        control.batch,
                        normalizeRemoteReservationPath(candidate),
                    ),
            ));
        const remoteName = path.posix.basename(remotePath);
        const remoteTemporaryPath =
            initialCheckpoint?.temporaryPath ??
            path.posix.join(
                path.posix.dirname(remotePath),
                `.${remoteName}.transmit-${control.file.id.replaceAll(/[^a-zA-Z0-9-]/g, "")}.part`,
            );

        assertRemotePathWithinBase(remoteDirectory, remotePath);
        assertRemotePathWithinBase(remoteDirectory, remoteTemporaryPath);
        reserveBatchPath(
            control.batch,
            "final",
            normalizeRemoteReservationPath(remotePath),
            control.file.id,
        );
        reserveBatchPath(
            control.batch,
            "temporary",
            normalizeRemoteReservationPath(remoteTemporaryPath),
            control.file.id,
        );

        const targetDirectory = path.posix.dirname(remotePath);
        if (!control.batch.ensuredRemoteDirectories.has(targetDirectory)) {
            await ensureRemoteDirectory(sftp, targetDirectory);
            control.batch.ensuredRemoteDirectories.add(targetDirectory);
        }
        return { remotePath, remoteTemporaryPath };
    });
}

async function sendOneFile(
    sftp: SFTPWrapper,
    remoteDirectory: string,
    control: TransferControl,
    verification: TransferVerification,
    reliability?: TransferReliabilityOptions,
) {
    await waitUntilTransferCanStart(control);
    control.resumeWaiting = undefined;

    if (isCanceled(control)) {
        await cleanupUnreportedSendControl(
            sftp,
            remoteDirectory,
            control,
            reliability,
        );
        return;
    }
    if (isInterrupted(control)) {
        return;
    }

    const initialCheckpoint = getInitialCheckpoint(
        reliability,
        control,
        "send",
    );
    if (
        initialCheckpoint &&
        (initialCheckpoint.sourceSize !== control.file.size ||
            initialCheckpoint.totalBytes !== control.file.size)
    ) {
        throw new Error("断点状态无效：源文件大小不一致");
    }

    const currentSource = await getLocalSourceSnapshot(control.file.path);
    const expectedSource: SourceSnapshot = {
        size: initialCheckpoint?.sourceSize ?? control.file.size,
        modifiedAt:
            initialCheckpoint?.sourceModifiedAt ??
            control.file.modifiedAt ??
            currentSource.modifiedAt,
    };
    assertSourceMatches(expectedSource, currentSource);

    const { remotePath, remoteTemporaryPath } =
        await resolveUploadTransferPaths(
            sftp,
            remoteDirectory,
            control,
            initialCheckpoint,
        );
    control.transferredBytes = Math.min(
        expectedSource.size,
        Math.max(0, initialCheckpoint?.transferredBytes ?? 0),
    );
    await persistCheckpoint(
        reliability,
        createCheckpoint(
            control,
            "send",
            remotePath,
            remoteTemporaryPath,
            expectedSource,
        ),
    );

    if (isCanceled(control)) {
        const cleanupCompleted = await removeRemoteFile(
            sftp,
            remoteTemporaryPath,
        );
        await reportCleanup(reliability, control, cleanupCompleted);
        return;
    }
    if (isInterrupted(control)) {
        return;
    }

    await runScheduledTransfer(control, async (permit) => {
        try {
            await waitForScheduledTransfer(control, permit);

            const temporaryExists = await remotePathExists(
                sftp,
                remoteTemporaryPath,
            );
            if (initialCheckpoint) {
                const finalExists = await remotePathExists(sftp, remotePath);
                if (finalExists) {
                    if (temporaryExists) {
                        throw createDestinationConflictError();
                    }
                    const finalAttributes = await getRemoteAttributes(
                        sftp,
                        remotePath,
                    );
                    if (
                        finalAttributes.isFile() &&
                        finalAttributes.size === expectedSource.size
                    ) {
                        await waitForScheduledTransfer(control, permit);
                        if (verification === "sha256") {
                            emitControlUpdate(control, "verifying");
                            await verifySha256(
                                hashLocalFile(control.file.path),
                                hashRemoteFile(sftp, remotePath),
                            );
                        }
                        if (isCanceled(control)) {
                            await reportCleanup(reliability, control, true);
                            return;
                        }
                        if (isInterrupted(control)) {
                            return;
                        }
                        assertSourceMatches(
                            expectedSource,
                            await getLocalSourceSnapshot(control.file.path),
                        );
                        control.transferredBytes = expectedSource.size;
                        await persistCheckpoint(
                            reliability,
                            createCheckpoint(
                                control,
                                "send",
                                remotePath,
                                remoteTemporaryPath,
                                expectedSource,
                                true,
                            ),
                        );
                        await reportCleanup(reliability, control, true);
                        emitControlUpdate(control, "complete");
                        return;
                    }
                    throw createDestinationConflictError();
                }
            }

            let resumeOffset = 0;
            if (temporaryExists) {
                const temporaryAttributes = await getRemoteAttributes(
                    sftp,
                    remoteTemporaryPath,
                );
                if (!temporaryAttributes.isFile()) {
                    throw new Error("断点状态无效：远端临时路径不是文件");
                }
                resumeOffset = temporaryAttributes.size;
            }
            if (resumeOffset > expectedSource.size) {
                throw new Error("临时文件大于源文件，断点状态无效");
            }

            control.transferredBytes = resumeOffset;
            await persistCheckpoint(
                reliability,
                createCheckpoint(
                    control,
                    "send",
                    remotePath,
                    remoteTemporaryPath,
                    expectedSource,
                ),
            );
            await waitForScheduledTransfer(control, permit);

            if (resumeOffset < expectedSource.size || !temporaryExists) {
                const readStream = createReadStream(control.file.path, {
                    start: resumeOffset,
                });
                const remoteStream = sftp.createWriteStream(
                    remoteTemporaryPath,
                    {
                        flags: temporaryExists ? "r+" : "w",
                        mode: 0o644,
                        ...(temporaryExists ? { start: resumeOffset } : {}),
                    },
                );
                control.started = true;
                control.readStream = readStream;
                control.remoteStream = remoteStream;
                control.speedBytesPerSecond = 0;
                control.lastSampleAt = Date.now();
                control.lastSampleBytes = control.transferredBytes;
                const pauseGate = new TransferPauseGate((chunk) => {
                    control.transferredBytes += chunk.length;
                    const now = Date.now();
                    const elapsed = now - control.lastSampleAt;

                    if (elapsed >= 200) {
                        const currentSpeed =
                            ((control.transferredBytes -
                                control.lastSampleBytes) *
                                1000) /
                            elapsed;
                        control.speedBytesPerSecond =
                            control.speedBytesPerSecond === 0
                                ? currentSpeed
                                : control.speedBytesPerSecond * 0.6 +
                                  currentSpeed * 0.4;
                        control.lastSampleAt = now;
                        control.lastSampleBytes = control.transferredBytes;
                        emitControlUpdate(control);
                    }
                });
                control.pauseGate = pauseGate;
                emitControlUpdate(control, "running");
                await pipeline(readStream, pauseGate, remoteStream);
            }

            await waitForScheduledTransfer(control, permit);

            if (isCanceled(control)) {
                const cleanupCompleted = await removeRemoteFile(
                    sftp,
                    remoteTemporaryPath,
                );
                await reportCleanup(reliability, control, cleanupCompleted);
                return;
            }
            if (isInterrupted(control)) {
                return;
            }

            assertSourceMatches(
                expectedSource,
                await getLocalSourceSnapshot(control.file.path),
            );
            const temporaryAttributes = await getRemoteAttributes(
                sftp,
                remoteTemporaryPath,
            );
            assertMatchingSize(temporaryAttributes.size, expectedSource.size);
            control.transferredBytes = expectedSource.size;

            await waitForScheduledTransfer(control, permit);
            if (verification === "sha256") {
                emitControlUpdate(control, "verifying");
                await verifySha256(
                    hashLocalFile(control.file.path),
                    hashRemoteFile(sftp, remoteTemporaryPath),
                );
                assertSourceMatches(
                    expectedSource,
                    await getLocalSourceSnapshot(control.file.path),
                );
            }

            if (isCanceled(control)) {
                const cleanupCompleted = await removeRemoteFile(
                    sftp,
                    remoteTemporaryPath,
                );
                await reportCleanup(reliability, control, cleanupCompleted);
                return;
            }
            if (isInterrupted(control)) {
                return;
            }

            await waitForScheduledTransfer(control, permit);
            if (await remotePathExists(sftp, remotePath)) {
                throw createDestinationConflictError();
            }

            await renameRemoteFile(sftp, remoteTemporaryPath, remotePath);
            control.speedBytesPerSecond = 0;
            await persistCheckpoint(
                reliability,
                createCheckpoint(
                    control,
                    "send",
                    remotePath,
                    remoteTemporaryPath,
                    expectedSource,
                    true,
                ),
            );
            await reportCleanup(reliability, control, true);
            emitControlUpdate(control, "complete");
        } catch (error) {
            if (error instanceof TransferRescheduleError) {
                throw error;
            }
            if (isCanceled(control)) {
                const cleanupCompleted = await removeRemoteFile(
                    sftp,
                    remoteTemporaryPath,
                );
                await reportCleanup(reliability, control, cleanupCompleted);
                return;
            }

            const wasAlreadyInterrupted = isInterrupted(control);
            const classified = wasAlreadyInterrupted
                ? getInterruptionError().classified
                : classifyTransferError(error, {
                      direction: "send",
                      phase: "transfer",
                  });
            control.speedBytesPerSecond = 0;
            if (classified.retryable) {
                try {
                    if (await remotePathExists(sftp, remoteTemporaryPath)) {
                        control.transferredBytes = (
                            await getRemoteAttributes(sftp, remoteTemporaryPath)
                        ).size;
                    }
                    await persistCheckpoint(
                        reliability,
                        createCheckpoint(
                            control,
                            "send",
                            remotePath,
                            remoteTemporaryPath,
                            expectedSource,
                        ),
                    );
                } catch {
                    // The next attempt reconciles the checkpoint with remote stat.
                }
            } else {
                const cleanupCompleted = await removeRemoteFile(
                    sftp,
                    remoteTemporaryPath,
                );
                await reportCleanup(reliability, control, cleanupCompleted);
            }
            if (!wasAlreadyInterrupted) {
                emitControlUpdate(
                    control,
                    classified.retryable ? "interrupted" : "failed",
                    classified,
                );
            }
            throw error;
        } finally {
            control.readStream = undefined;
            control.pauseGate = undefined;
            control.remoteStream = undefined;
        }
    });
}

async function pathExists(filePath: string) {
    try {
        await fs.access(filePath);
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return false;
        }
        throw error;
    }
}

function createDestinationConflictError() {
    return Object.assign(
        new Error("恢复目标已存在，但与断点记录不一致"),
        { code: "EEXIST" },
    );
}

async function removeLocalTemporaryFile(filePath: string) {
    try {
        await fs.rm(filePath, { force: true });
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
}

async function commitLocalFileWithoutOverwrite(
    temporaryPath: string,
    finalPath: string,
) {
    try {
        await fs.link(temporaryPath, finalPath);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EEXIST") {
            throw createDestinationConflictError();
        }
        if (code !== "EPERM" && code !== "EXDEV" && code !== "ENOTSUP") {
            throw error;
        }

        try {
            await fs.copyFile(
                temporaryPath,
                finalPath,
                fsConstants.COPYFILE_EXCL,
            );
        } catch (copyError) {
            if ((copyError as NodeJS.ErrnoException).code === "EEXIST") {
                throw createDestinationConflictError();
            }
            throw copyError;
        }
    }

    return removeLocalTemporaryFile(temporaryPath);
}

function findPersistedCheckpoint(
    reliability: TransferReliabilityOptions | undefined,
    control: TransferControl,
) {
    return reliability?.checkpoints?.find(
        (checkpoint) => checkpoint.taskId === control.file.id,
    );
}

async function cleanupUnreportedSendControl(
    sftp: SFTPWrapper | undefined,
    remoteDirectory: string | undefined,
    control: TransferControl,
    reliability: TransferReliabilityOptions | undefined,
) {
    if (control.cleanupReported) {
        return;
    }
    const checkpoint = findPersistedCheckpoint(reliability, control);
    if (!checkpoint) {
        await reportCleanup(reliability, control, true);
        return;
    }
    if (
        !sftp ||
        !remoteDirectory ||
        checkpoint.direction !== "send"
    ) {
        await reportCleanup(reliability, control, false);
        return;
    }

    let completed = false;
    try {
        assertRemotePathWithinBase(remoteDirectory, checkpoint.finalPath);
        assertRemotePathWithinBase(remoteDirectory, checkpoint.temporaryPath);
        completed = await removeRemoteFile(
            sftp,
            checkpoint.temporaryPath,
        );
    } catch {
        completed = false;
    }
    await reportCleanup(reliability, control, completed);
}

async function cleanupUnreportedDownloadControl(
    localDirectory: string,
    control: TransferControl,
    reliability: TransferReliabilityOptions | undefined,
) {
    if (control.cleanupReported) {
        return;
    }
    const checkpoint = findPersistedCheckpoint(reliability, control);
    if (!checkpoint) {
        await reportCleanup(reliability, control, true);
        return;
    }
    if (
        checkpoint.direction !== "receive" ||
        !path.isAbsolute(checkpoint.finalPath) ||
        !path.isAbsolute(checkpoint.temporaryPath)
    ) {
        await reportCleanup(reliability, control, false);
        return;
    }

    let completed = false;
    try {
        assertPathWithinBase(localDirectory, checkpoint.finalPath);
        assertPathWithinBase(localDirectory, checkpoint.temporaryPath);
        const safeTaskId = control.file.id.replaceAll(
            /[^a-zA-Z0-9-]/g,
            "",
        );
        const expectedName = `.${path.basename(checkpoint.finalPath)}.transmit-${safeTaskId}.part`;
        if (
            path.dirname(checkpoint.finalPath) !==
                path.dirname(checkpoint.temporaryPath) ||
            path.basename(checkpoint.temporaryPath) !== expectedName
        ) {
            throw new Error("断点状态无效：临时文件路径不匹配");
        }
        completed = await removeLocalTemporaryFile(
            checkpoint.temporaryPath,
        );
    } catch {
        completed = false;
    }
    await reportCleanup(reliability, control, completed);
}

async function createAvailableLocalPath(
    localDirectory: string,
    fileName: string,
    isReserved: (candidate: string) => boolean = () => false,
) {
    const safeName = sanitizeLocalPathSegment(path.basename(fileName));
    const extension = path.extname(safeName);
    const baseName = path.basename(safeName, extension);
    let candidate = path.join(localDirectory, safeName);
    let copyIndex = 1;

    while (isReserved(candidate) || (await pathExists(candidate))) {
        candidate = path.join(
            localDirectory,
            `${baseName} (${copyIndex})${extension}`,
        );
        copyIndex += 1;
    }

    assertPathWithinBase(localDirectory, candidate);
    return candidate;
}

async function createAvailableLocalDirectory(
    parentDirectory: string,
    directoryName: string,
) {
    const safeName = sanitizeLocalPathSegment(directoryName);
    let candidate = path.join(parentDirectory, safeName);
    let copyIndex = 1;

    while (true) {
        assertPathWithinBase(parentDirectory, candidate);
        try {
            await fs.mkdir(candidate, { recursive: false });
            return candidate;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
                throw error;
            }
        }

        candidate = path.join(
            parentDirectory,
            `${safeName} (${copyIndex})`,
        );
        copyIndex += 1;
    }
}

type DownloadDirectoryLayout = Map<string, Map<string, string>>;

function serializeDownloadDirectoryLayout(
    layout: DownloadDirectoryLayout,
): SerializedDownloadDirectoryLayout {
    const serialized: SerializedDownloadDirectoryLayout = Object.create(null);
    layout.forEach((directories, folderGroupId) => {
        const group: Record<string, string> = Object.create(null);
        directories.forEach((localPath, relativePath) => {
            group[relativePath] = localPath;
        });
        serialized[folderGroupId] = group;
    });
    return serialized;
}

async function createDownloadDirectoryLayout(
    localDirectory: string,
    directories: DownloadDirectoryPayload[],
    restoredLayout?: SerializedDownloadDirectoryLayout,
    onDirectoryLayout?: TransferReliabilityOptions["onDirectoryLayout"],
): Promise<DownloadDirectoryLayout> {
    if (!path.isAbsolute(localDirectory)) {
        throw new Error("本机保存位置无效");
    }

    const groupedDirectories = new Map<string, DownloadDirectoryPayload[]>();
    directories.forEach((directory) => {
        parseTransferRelativePath(directory.relativePath);
        const current = groupedDirectories.get(directory.folderGroupId) ?? [];
        if (
            !current.some(
                (item) => item.relativePath === directory.relativePath,
            )
        ) {
            current.push(directory);
            groupedDirectories.set(directory.folderGroupId, current);
        }
    });

    const layout: DownloadDirectoryLayout = new Map();
    for (const [folderGroupId, groupDirectories] of groupedDirectories) {
        groupDirectories.sort(
            (left, right) =>
                parseTransferRelativePath(left.relativePath).length -
                parseTransferRelativePath(right.relativePath).length,
        );
        const rootDirectory = groupDirectories.find(
            (directory) =>
                parseTransferRelativePath(directory.relativePath).length === 1,
        );
        if (!rootDirectory) {
            throw new Error("下载文件夹缺少根目录信息");
        }

        const restoredGroup = restoredLayout?.[folderGroupId];
        if (restoredGroup) {
            const expectedRelativePaths = new Set(
                groupDirectories.map((directory) => directory.relativePath),
            );
            const restoredEntries = Object.entries(restoredGroup).filter(
                ([relativePath]) => expectedRelativePaths.has(relativePath),
            );
            if (restoredEntries.length !== expectedRelativePaths.size) {
                throw new Error("断点状态无效：下载文件夹布局不完整");
            }

            const groupLayout = new Map<string, string>();
            for (const [relativePath, localPath] of restoredEntries) {
                if (!path.isAbsolute(localPath)) {
                    throw new Error("断点状态无效：下载文件夹路径无效");
                }
                assertPathWithinBase(localDirectory, localPath);
                await fs.mkdir(localPath, { recursive: true });
                groupLayout.set(relativePath, localPath);
            }
            layout.set(folderGroupId, groupLayout);
            continue;
        }

        const rootSegments = parseTransferRelativePath(
            rootDirectory.relativePath,
        );
        const rootLocalPath = await createAvailableLocalDirectory(
            localDirectory,
            rootSegments[0],
        );
        const groupLayout = new Map<string, string>([
            [rootDirectory.relativePath, rootLocalPath],
        ]);

        for (const directory of groupDirectories) {
            if (directory.relativePath === rootDirectory.relativePath) {
                continue;
            }
            const segments = parseTransferRelativePath(
                directory.relativePath,
            );
            const parentRelativePath = segments.slice(0, -1).join("/");
            const parentLocalPath = groupLayout.get(parentRelativePath);
            if (!parentLocalPath) {
                throw new Error(
                    `下载文件夹结构不完整：${directory.relativePath}`,
                );
            }
            const localPath = await createAvailableLocalDirectory(
                parentLocalPath,
                segments[segments.length - 1],
            );
            assertPathWithinBase(rootLocalPath, localPath);
            groupLayout.set(directory.relativePath, localPath);
        }

        layout.set(folderGroupId, groupLayout);
    }

    await onDirectoryLayout?.(serializeDownloadDirectoryLayout(layout));
    return layout;
}

async function resolveDownloadLocalPath(
    localDirectory: string,
    control: TransferControl,
    directoryLayout: DownloadDirectoryLayout,
    isReserved: (candidate: string) => boolean = () => false,
) {
    if (!control.file.folderGroupId) {
        return createAvailableLocalPath(
            localDirectory,
            control.file.name,
            isReserved,
        );
    }
    if (!control.file.relativePath) {
        throw new Error("下载文件缺少相对路径");
    }

    const segments = parseTransferRelativePath(control.file.relativePath);
    const parentRelativePath = segments.slice(0, -1).join("/");
    const groupLayout = directoryLayout.get(control.file.folderGroupId);
    const parentLocalPath = groupLayout?.get(parentRelativePath);
    if (!parentLocalPath) {
        throw new Error(
            `下载文件夹结构不完整：${control.file.relativePath}`,
        );
    }

    const localPath = await createAvailableLocalPath(
        parentLocalPath,
        segments[segments.length - 1],
        isReserved,
    );
    assertPathWithinBase(localDirectory, localPath);
    return localPath;
}

async function resolveDownloadTransferPaths(
    localDirectory: string,
    control: TransferControl,
    directoryLayout: DownloadDirectoryLayout,
    initialCheckpoint: TransferCheckpoint | undefined,
) {
    return control.batch.pathMutex.runExclusive(async () => {
        const reservationError = control.batch.pathReservationErrors.get(
            control.file.id,
        );
        if (reservationError) {
            throw reservationError;
        }

        const localPath =
            initialCheckpoint?.finalPath ??
            (await resolveDownloadLocalPath(
                localDirectory,
                control,
                directoryLayout,
                (candidate) =>
                    isBatchPathReserved(
                        control.batch,
                        normalizeLocalReservationPath(candidate),
                    ),
            ));
        const temporaryName = path.basename(localPath);
        const temporaryPath =
            initialCheckpoint?.temporaryPath ??
            path.join(
                path.dirname(localPath),
                `.${temporaryName}.transmit-${control.file.id.replaceAll(/[^a-zA-Z0-9-]/g, "")}.part`,
            );

        if (!path.isAbsolute(localPath) || !path.isAbsolute(temporaryPath)) {
            throw new Error("断点状态无效：本机下载路径无效");
        }
        assertPathWithinBase(localDirectory, localPath);
        assertPathWithinBase(localDirectory, temporaryPath);
        reserveBatchPath(
            control.batch,
            "final",
            normalizeLocalReservationPath(localPath),
            control.file.id,
        );
        reserveBatchPath(
            control.batch,
            "temporary",
            normalizeLocalReservationPath(temporaryPath),
            control.file.id,
        );
        return { localPath, temporaryPath };
    });
}

async function downloadOneFile(
    sftp: SFTPWrapper,
    localDirectory: string,
    control: TransferControl,
    directoryLayout: DownloadDirectoryLayout,
    verification: TransferVerification,
    reliability?: TransferReliabilityOptions,
) {
    await waitUntilTransferCanStart(control);
    control.resumeWaiting = undefined;

    if (isCanceled(control)) {
        await cleanupUnreportedDownloadControl(
            localDirectory,
            control,
            reliability,
        );
        return;
    }
    if (isInterrupted(control)) {
        return;
    }

    const initialCheckpoint = getInitialCheckpoint(
        reliability,
        control,
        "receive",
    );
    if (
        initialCheckpoint &&
        (initialCheckpoint.sourceSize !== control.file.size ||
            initialCheckpoint.totalBytes !== control.file.size)
    ) {
        throw new Error("断点状态无效：源文件大小不一致");
    }

    const currentSource = getRemoteSourceSnapshot(
        await getRemoteAttributes(sftp, control.file.path),
    );
    const expectedSource: SourceSnapshot = {
        size: initialCheckpoint?.sourceSize ?? control.file.size,
        modifiedAt:
            initialCheckpoint?.sourceModifiedAt ??
            control.file.modifiedAt ??
            currentSource.modifiedAt,
    };
    assertSourceMatches(expectedSource, currentSource);

    const { localPath, temporaryPath } = await resolveDownloadTransferPaths(
        localDirectory,
        control,
        directoryLayout,
        initialCheckpoint,
    );
    control.transferredBytes = Math.min(
        expectedSource.size,
        Math.max(0, initialCheckpoint?.transferredBytes ?? 0),
    );
    await persistCheckpoint(
        reliability,
        createCheckpoint(
            control,
            "receive",
            localPath,
            temporaryPath,
            expectedSource,
        ),
    );

    if (isCanceled(control)) {
        const cleanupCompleted = await removeLocalTemporaryFile(temporaryPath);
        await reportCleanup(reliability, control, cleanupCompleted);
        return;
    }
    if (isInterrupted(control)) {
        return;
    }

    await runScheduledTransfer(control, async (permit) => {
        try {
            await waitForScheduledTransfer(control, permit);

            const temporaryExists = await pathExists(temporaryPath);
            if (initialCheckpoint && (await pathExists(localPath))) {
                if (temporaryExists) {
                    throw createDestinationConflictError();
                }
                let finalSize: number;
                try {
                    finalSize = await getLocalFileSize(localPath);
                } catch {
                    throw createDestinationConflictError();
                }
                if (finalSize === expectedSource.size) {
                    await waitForScheduledTransfer(control, permit);
                    if (verification === "sha256") {
                        emitControlUpdate(control, "verifying");
                        await verifySha256(
                            hashRemoteFile(sftp, control.file.path),
                            hashLocalFile(localPath),
                        );
                    }
                    if (isCanceled(control)) {
                        await reportCleanup(reliability, control, true);
                        return;
                    }
                    if (isInterrupted(control)) {
                        return;
                    }
                    assertSourceMatches(
                        expectedSource,
                        getRemoteSourceSnapshot(
                            await getRemoteAttributes(sftp, control.file.path),
                        ),
                    );
                    control.transferredBytes = expectedSource.size;
                    await persistCheckpoint(
                        reliability,
                        createCheckpoint(
                            control,
                            "receive",
                            localPath,
                            temporaryPath,
                            expectedSource,
                            true,
                        ),
                    );
                    await reportCleanup(reliability, control, true);
                    emitControlUpdate(control, "complete");
                    return;
                }
                throw createDestinationConflictError();
            }

            const resumeOffset = temporaryExists
                ? await getLocalFileSize(temporaryPath)
                : 0;
            if (resumeOffset > expectedSource.size) {
                throw new Error("临时文件大于源文件，断点状态无效");
            }

            control.transferredBytes = resumeOffset;
            await persistCheckpoint(
                reliability,
                createCheckpoint(
                    control,
                    "receive",
                    localPath,
                    temporaryPath,
                    expectedSource,
                ),
            );
            await waitForScheduledTransfer(control, permit);

            if (resumeOffset < expectedSource.size || !temporaryExists) {
                const remoteStream = sftp.createReadStream(control.file.path, {
                    start: resumeOffset,
                });
                const localStream = createWriteStream(temporaryPath, {
                    flags: temporaryExists ? "r+" : "wx",
                    mode: 0o644,
                    ...(temporaryExists ? { start: resumeOffset } : {}),
                });
                control.started = true;
                control.readStream = remoteStream;
                control.remoteStream = localStream;
                control.speedBytesPerSecond = 0;
                control.lastSampleAt = Date.now();
                control.lastSampleBytes = control.transferredBytes;
                const pauseGate = new TransferPauseGate((chunk) => {
                    control.transferredBytes += chunk.length;
                    const now = Date.now();
                    const elapsed = now - control.lastSampleAt;

                    if (elapsed >= 200) {
                        const currentSpeed =
                            ((control.transferredBytes -
                                control.lastSampleBytes) *
                                1000) /
                            elapsed;
                        control.speedBytesPerSecond =
                            control.speedBytesPerSecond === 0
                                ? currentSpeed
                                : control.speedBytesPerSecond * 0.6 +
                                  currentSpeed * 0.4;
                        control.lastSampleAt = now;
                        control.lastSampleBytes = control.transferredBytes;
                        emitControlUpdate(control);
                    }
                });
                control.pauseGate = pauseGate;
                emitControlUpdate(control, "running");
                await pipeline(remoteStream, pauseGate, localStream);
            }

            await waitForScheduledTransfer(control, permit);

            if (isCanceled(control)) {
                const cleanupCompleted =
                    await removeLocalTemporaryFile(temporaryPath);
                await reportCleanup(reliability, control, cleanupCompleted);
                return;
            }
            if (isInterrupted(control)) {
                return;
            }

            assertSourceMatches(
                expectedSource,
                getRemoteSourceSnapshot(
                    await getRemoteAttributes(sftp, control.file.path),
                ),
            );
            assertMatchingSize(
                await getLocalFileSize(temporaryPath),
                expectedSource.size,
            );
            control.transferredBytes = expectedSource.size;

            await waitForScheduledTransfer(control, permit);
            if (verification === "sha256") {
                emitControlUpdate(control, "verifying");
                await verifySha256(
                    hashRemoteFile(sftp, control.file.path),
                    hashLocalFile(temporaryPath),
                );
                assertSourceMatches(
                    expectedSource,
                    getRemoteSourceSnapshot(
                        await getRemoteAttributes(sftp, control.file.path),
                    ),
                );
            }

            if (isCanceled(control)) {
                const cleanupCompleted =
                    await removeLocalTemporaryFile(temporaryPath);
                await reportCleanup(reliability, control, cleanupCompleted);
                return;
            }
            if (isInterrupted(control)) {
                return;
            }

            await waitForScheduledTransfer(control, permit);
            if (await pathExists(localPath)) {
                throw createDestinationConflictError();
            }

            const cleanupCompleted = await commitLocalFileWithoutOverwrite(
                temporaryPath,
                localPath,
            );
            control.speedBytesPerSecond = 0;
            await persistCheckpoint(
                reliability,
                createCheckpoint(
                    control,
                    "receive",
                    localPath,
                    temporaryPath,
                    expectedSource,
                    true,
                ),
            );
            await reportCleanup(reliability, control, cleanupCompleted);
            emitControlUpdate(control, "complete");
        } catch (error) {
            if (error instanceof TransferRescheduleError) {
                throw error;
            }
            if (isCanceled(control)) {
                const cleanupCompleted =
                    await removeLocalTemporaryFile(temporaryPath);
                await reportCleanup(reliability, control, cleanupCompleted);
                return;
            }

            const wasAlreadyInterrupted = isInterrupted(control);
            const classified = wasAlreadyInterrupted
                ? getInterruptionError().classified
                : classifyTransferError(error, {
                      direction: "receive",
                      phase: "transfer",
                  });
            control.speedBytesPerSecond = 0;
            if (classified.retryable) {
                try {
                    control.transferredBytes = (await pathExists(temporaryPath))
                        ? await getLocalFileSize(temporaryPath)
                        : 0;
                    await persistCheckpoint(
                        reliability,
                        createCheckpoint(
                            control,
                            "receive",
                            localPath,
                            temporaryPath,
                            expectedSource,
                        ),
                    );
                } catch {
                    // The next attempt reconciles the checkpoint with local stat.
                }
            } else {
                const cleanupCompleted =
                    await removeLocalTemporaryFile(temporaryPath);
                await reportCleanup(reliability, control, cleanupCompleted);
            }
            if (!wasAlreadyInterrupted) {
                emitControlUpdate(
                    control,
                    classified.retryable ? "interrupted" : "failed",
                    classified,
                );
            }
            throw error;
        } finally {
            control.readStream = undefined;
            control.pauseGate = undefined;
            control.remoteStream = undefined;
        }
    });
}

function controlTransfer(
    transferId: string,
    action: "pause" | "resume" | "cancel",
): TransferControlResponse {
    const control = transferControls.get(transferId);
    if (!control) {
        return { ok: false, message: "传输任务不存在或已经结束" };
    }

    if (
        control.status === "complete" ||
        control.status === "failed" ||
        control.status === "canceled"
    ) {
        return { ok: false, message: "传输任务已经结束" };
    }

    if (action === "pause") {
        if (control.status !== "waiting" && control.status !== "running") {
            return {
                ok: false,
                message: "传输任务当前状态无法暂停",
            };
        }

        const wasWaiting = control.status === "waiting";
        control.pauseGate?.pauseFlow();
        control.readStream?.pause();
        control.speedBytesPerSecond = 0;
        emitControlUpdate(control, "paused");
        if (wasWaiting) {
            processTransferScheduler.revoke(control.file.id);
        }
        return { ok: true };
    }

    if (action === "resume") {
        if (control.status !== "paused") {
            return { ok: false, message: "传输任务当前没有暂停" };
        }

        const nextStatus = control.started ? "running" : "waiting";
        control.lastSampleAt = Date.now();
        control.lastSampleBytes = control.transferredBytes;
        emitControlUpdate(control, nextStatus);
        control.pauseGate?.resumeFlow();
        control.readStream?.resume();
        control.resumeWaiting?.();
        return { ok: true };
    }

    const wasWaiting = control.status === "waiting";
    control.speedBytesPerSecond = 0;
    emitControlUpdate(control, "canceled");
    if (wasWaiting) {
        processTransferScheduler.revoke(control.file.id);
    } else {
        processTransferScheduler.cancel(control.file.id);
    }
    control.resumeWaiting?.();
    const cancelError = new Error("用户取消了传输");
    control.pauseGate?.abortFlow(cancelError);
    destroyTransferStream(control.readStream, cancelError);
    destroyTransferStream(control.remoteStream, cancelError);
    if (
        control.batch.controls.every(
            (batchControl) =>
                batchControl.status === "complete" ||
                batchControl.status === "failed" ||
                batchControl.status === "interrupted" ||
                batchControl.status === "canceled",
        ) &&
        !control.batch.controls.some(
            (batchControl) =>
                batchControl.readStream || batchControl.remoteStream,
        )
    ) {
        control.batch.client?.destroy();
    }
    return { ok: true };
}

export function pauseTransfer(transferId: string) {
    return controlTransfer(transferId, "pause");
}

export function resumeTransfer(transferId: string) {
    return controlTransfer(transferId, "resume");
}

export function cancelTransfer(transferId: string) {
    return controlTransfer(transferId, "cancel");
}

export function interruptActiveTransfers() {
    const interruptedIds: string[] = [];
    const batches = new Set<TransferBatch>();
    const { error, classified } = getInterruptionError();

    transferControls.forEach((control, transferId) => {
        if (
            control.status !== "waiting" &&
            control.status !== "running" &&
            control.status !== "paused" &&
            control.status !== "verifying"
        ) {
            return;
        }

        const wasWaiting = control.status === "waiting";
        control.speedBytesPerSecond = 0;
        emitControlUpdate(control, "interrupted", classified);
        interruptedIds.push(transferId);
        batches.add(control.batch);
        if (wasWaiting) {
            processTransferScheduler.revoke(control.file.id);
        } else {
            processTransferScheduler.cancel(control.file.id);
        }
        control.resumeWaiting?.();
        control.pauseGate?.abortFlow(error);
        destroyTransferStream(control.readStream, error);
        destroyTransferStream(control.remoteStream, error);
    });

    batches.forEach((batch) => batch.client?.destroy());
    return interruptedIds;
}

export async function withRelaySftp<T>(
    endpoint: SshConnectionRequest,
    operation: (sftp: SFTPWrapper, home: string) => Promise<T>,
): Promise<T> {
    if (!endpoint.hostKeyFingerprint) {
        throw new Error("请先在设备设置中确认 SSH 主机指纹");
    }
    const batch = createTransferBatch();
    try {
        const client = await connectSshWithFallback(await createConnectConfigs(endpoint), batch);
        const sftp = await openSftp(client);
        return await operation(sftp, await getRemoteHome(sftp));
    } finally {
        batch.client?.end();
    }
}

const previewMime = new Map([
    [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".png", "image/png"], [".gif", "image/gif"],
    [".bmp", "image/bmp"], [".webp", "image/webp"], [".svg", "image/svg+xml"], [".pdf", "application/pdf"],
]);

export async function previewRemoteFile(
    request: BrowseRemoteDirectoryRequest,
    signal: AbortSignal = AbortSignal.timeout(60_000),
): Promise<RemotePreviewResponse> {
    const pathName = request.path;
    if (!pathName?.startsWith("/") || pathName.includes("\0") || !request.hostKeyFingerprint) {
        return { ok: false, message: "请确认设备指纹和文件路径" };
    }
    const ext = path.posix.extname(pathName).toLowerCase();
    const text = /^\.(txt|log|md|tex|csv|json|xml|toml|ya?ml|py|m|ipynb|cpp|c|h|js|ts|tsx|css|rs|go|sh|ini|conf|html)$/.test(ext);
    const mime = text ? "text/plain" : previewMime.get(ext);
    if (!mime) return { ok: false, message: "暂不支持此格式，请下载后查看" };
    const batch = createTransferBatch();
    const stop = () => batch.client?.destroy();
    signal.addEventListener("abort", stop, { once: true });
    try {
        const configs = await createConnectConfigs(request);
        signal.throwIfAborted();
        const client = await connectSshWithFallback(configs, batch, signal);
        signal.throwIfAborted();
        const sftp = await openSftp(client);
        const info = await getRemoteLinkAttributes(sftp, pathName);
        if (!info.isFile() || !Number.isSafeInteger(info.size) || info.size < 0) {
            return { ok: false, message: "只能预览普通文件" };
        }
        const limit = text ? 256 * 1024 : 12 * 1024 * 1024;
        if (!text && info.size > limit) return { ok: false, message: "超过 12 MB，请下载后查看" };
        const length = Math.min(limit, info.size);
        const bytes = new Uint8Array(length);
        if (length) {
            // ssh2 closes the handle asynchronously after EOF. Wait for its
            // acknowledgement before ending the temporary SSH connection.
            const stream = sftp.createReadStream(pathName, { start: 0, end: length - 1 });
            let offset = 0;
            await new Promise<void>((resolve, reject) => {
                stream.once("error", reject);
                stream.once("close", () => resolve());
                stream.on("data", (part: Buffer) => {
                    if (offset + part.length > length) {
                        stream.destroy(new Error("文件已变化"));
                        return;
                    }
                    bytes.set(part, offset);
                    offset += part.length;
                });
            });
            if (offset !== length) return { ok: false, message: "文件已变化，请刷新目录" };
        }
        if (text && bytes.includes(0)) return { ok: false, message: "无法预览二进制内容" };
        return { ok: true, mime, bytes, truncated: info.size > limit };
    } catch {
        return { ok: false, message: signal.aborted ? "预览已取消或超时" : "无法读取文件，请检查连接或刷新目录" };
    } finally {
        signal.removeEventListener("abort", stop);
        batch.client?.end();
    }
}

export async function browseRemoteDirectory(
    request: BrowseRemoteDirectoryRequest,
): Promise<BrowseRemoteDirectoryResponse> {
    const batch = createTransferBatch();
    let client: Client | undefined;

    try {
        const connectConfigs = await createConnectConfigs(request);
        client = await connectSshWithFallback(connectConfigs, batch);
        const sftp = await openSftp(client);
        const remoteHome = await getRemoteHome(sftp);
        const resolved = resolveRemoteDirectory(remoteHome, request.path);
        const currentPath = resolved.replace(/\/+$/, "") || "/";
        const entries = await readRemoteDirectory(sftp, currentPath);
        const parentPath = path.posix.dirname(currentPath);
        return {
            ok: true,
            currentPath,
            homePath: remoteHome,
            ...(parentPath !== currentPath ? { parentPath } : {}),
            entries,
        };
    } catch (error) {
        const failure = classifyTransferError(error, {
            phase: "connect", location: "remote", operation: "read",
        });
        return {
            ok: false,
            entries: [],
            errorCode: failure.code,
            message: failure.code === "SOURCE_NOT_FOUND" ? "远端目录不存在" :
                failure.code === "REMOTE_PERMISSION_DENIED" ? "没有权限读取该目录" : failure.message,
        };
    } finally {
        client?.end();
    }
}

export async function prepareRemoteUploadDestination(
    request: PrepareRemoteDestinationRequest,
): Promise<PrepareRemoteDestinationResponse> {
    const batch = createTransferBatch();
    let client: Client | undefined;
    let resolvedPath: string | undefined;

    try {
        const connectConfigs = await createConnectConfigs(request);
        client = await connectSshWithFallback(connectConfigs, batch);
        const sftp = await openSftp(client);
        const remoteHome = await getRemoteHome(sftp);
        resolvedPath = resolveRemoteDirectory(
            remoteHome,
            request.destination,
        );

        try {
            const attributes = await getRemoteAttributes(sftp, resolvedPath);
            if (!attributes.isDirectory()) {
                return {
                    ok: false,
                    state: "not-directory",
                    resolvedPath,
                    errorCode: "INVALID_PATH",
                    message: "远端目标路径已存在，但不是目录",
                };
            }
            return { ok: true, state: "exists", resolvedPath };
        } catch (error) {
            if (!isMissingRemotePath(error)) {
                throw error;
            }
        }

        if (!request.createIfMissing) {
            return { ok: true, state: "missing", resolvedPath };
        }

        await ensureRemoteDirectory(sftp, resolvedPath);
        const createdAttributes = await getRemoteAttributes(
            sftp,
            resolvedPath,
        );
        if (!createdAttributes.isDirectory()) {
            return {
                ok: false,
                state: "not-directory",
                resolvedPath,
                errorCode: "INVALID_PATH",
                message: "远端目标路径已存在，但不是目录",
            };
        }
        return { ok: true, state: "created", resolvedPath };
    } catch (error) {
        if (isRemoteNotDirectoryError(error)) {
            return {
                ok: false,
                state: "not-directory",
                ...(resolvedPath ? { resolvedPath } : {}),
                errorCode: "INVALID_PATH",
                message: "远端目标路径已存在，但不是目录",
            };
        }
        const classified = classifyTransferError(error, {
            direction: "send",
            phase: "prepare",
            location: "remote",
            resource: "destination",
        });
        return {
            ok: false,
            errorCode: classified.code,
            message: classified.message,
        };
    } finally {
        client?.end();
    }
}

export async function prepareRemoteDownload(
    request: PrepareRemoteDownloadRequest,
): Promise<PrepareRemoteDownloadResponse> {
    if (request.paths.length === 0) {
        return {
            ok: false,
            files: [],
            directories: [],
            folders: [],
            skippedCount: 0,
            message: "请选择要下载的远端项目",
        };
    }

    const batch = createTransferBatch();
    let client: Client | undefined;

    try {
        const connectConfigs = await createConnectConfigs(request);
        client = await connectSshWithFallback(connectConfigs, batch);
        const sftp = await openSftp(client);
        const roots: RemoteDirectoryEntry[] = [];
        const seenPaths = new Set<string>();
        let skippedCount = 0;

        for (const requestedPath of request.paths) {
            if (
                !requestedPath ||
                !path.posix.isAbsolute(requestedPath) ||
                requestedPath.includes("\0")
            ) {
                throw new RemoteDownloadRootError("远端路径无效");
            }

            const remotePath = path.posix.normalize(requestedPath);
            if (seenPaths.has(remotePath)) {
                continue;
            }
            seenPaths.add(remotePath);

            const attributes = await getRemoteLinkAttributes(sftp, remotePath);
            if (attributes.isSymbolicLink()) {
                skippedCount += 1;
                continue;
            }
            if (!attributes.isFile() && !attributes.isDirectory()) {
                skippedCount += 1;
                continue;
            }

            roots.push({
                name: path.posix.basename(remotePath) || "未命名项目",
                path: remotePath,
                type: attributes.isDirectory() ? "directory" : "file",
                size: attributes.size,
                ...(attributes.mtime
                    ? {
                          modifiedAt: new Date(
                              attributes.mtime * 1000,
                          ).toISOString(),
                      }
                    : {}),
            });
        }

        const expanded = await expandRemoteDownloadRoots({
            roots,
            readDirectory: (remotePath) =>
                readRemoteDirectory(sftp, remotePath, () => {
                    skippedCount += 1;
                }),
            createId: () => crypto.randomUUID(),
        });

        if (
            expanded.files.length === 0 &&
            expanded.directories.length === 0
        ) {
            return {
                ok: false,
                files: [],
                directories: [],
                folders: [],
                skippedCount:
                    skippedCount + expanded.skippedPaths.length,
                message: "所选项目中没有可下载的文件或文件夹",
            };
        }

        return {
            ok: true,
            files: expanded.files,
            directories: expanded.directories,
            folders: expanded.folders,
            skippedCount: skippedCount + expanded.skippedPaths.length,
        };
    } catch (error) {
        const message =
            error instanceof RemoteDownloadLimitError ||
            error instanceof RemoteDownloadRootError
                ? error.message
                : classifyTransferError(error, {
                      phase: "prepare",
                      location: "remote",
                  }).message;
        return {
            ok: false,
            files: [],
            directories: [],
            folders: [],
            skippedCount: 0,
            message,
        };
    } finally {
        client?.end();
    }
}

export async function downloadFilesWithSftp(
    request: DownloadFilesRequest,
    emitUpdate: EmitTransferUpdate,
    reliability?: TransferReliabilityOptions,
): Promise<DownloadFilesResponse> {
    if (request.files.length === 0 && !request.directories?.length) {
        return {
            ok: false,
            taskIds: [],
            message: "没有可下载的文件或文件夹",
        };
    }
    if (!request.localDirectory.trim()) {
        return { ok: false, taskIds: [], message: "请选择本机保存位置" };
    }

    const duplicateTask = request.files.find((file) =>
        transferControls.has(file.id),
    );
    if (duplicateTask) {
        return {
            ok: false,
            taskIds: request.files.map((file) => file.id),
            message: `任务 ${duplicateTask.name} 已经在传输队列中`,
        };
    }

    const batch = createTransferBatch();
    const checkpointsById = new Map(
        reliability?.checkpoints?.map((checkpoint) => [
            checkpoint.taskId,
            checkpoint,
        ]) ?? [],
    );
    const controls = request.files.map((file): TransferControl => ({
        file,
        status: "waiting",
        transferredBytes: checkpointsById.get(file.id)?.transferredBytes ?? 0,
        speedBytesPerSecond: 0,
        lastSampleAt: Date.now(),
        lastSampleBytes: 0,
        emitUpdate,
        batch,
        started: false,
    }));
    batch.controls = controls;
    reserveInitialCheckpointPaths(batch, controls, reliability, "receive");
    controls.forEach((control) => {
        transferControls.set(control.file.id, control);
        emitControlUpdate(control, "waiting");
    });

    let client: Client | undefined;
    let sftp: SFTPWrapper | undefined;
    const failedTaskIds = new Set<string>();
    const interruptedTaskIds = new Set<string>();
    let operationError: string | undefined;
    let operationPhase: TransferErrorContext["phase"] = "prepare";

    try {
        await fs.mkdir(request.localDirectory, { recursive: true });
        const directoryLayout = await createDownloadDirectoryLayout(
            request.localDirectory,
            request.directories ?? [],
            reliability?.downloadDirectoryLayout,
            reliability?.onDirectoryLayout,
        );
        operationPhase = "connect";
        if (controls.length > 0 && !controls.every(isStopped)) {
            const connectConfigs = await createConnectConfigs(request);
            client = await connectSshWithFallback(connectConfigs, batch);
            sftp = await openSftp(client);
            const transferSftp = sftp;
            operationPhase = "transfer";

            await runTransferWorkers(
                controls,
                async (control) => {
                        if (isInterrupted(control)) {
                            return;
                        }
                        try {
                            await downloadOneFile(
                                transferSftp,
                                request.localDirectory,
                                control,
                                directoryLayout,
                                request.verification ?? "size",
                                reliability,
                            );
                        } catch (error) {
                            const displayName =
                                control.file.relativePath ?? control.file.name;
                            console.log(
                                "[download failed]",
                                displayName,
                                error,
                            );
                            const classified = classifyTransferError(error, {
                                direction: "receive",
                                phase: "transfer",
                            });
                            if (!classified.retryable) {
                                if (skipsTransferCleanup(error)) {
                                    await reportCleanup(
                                        reliability,
                                        control,
                                        false,
                                    );
                                } else {
                                    await cleanupUnreportedDownloadControl(
                                        request.localDirectory,
                                        control,
                                        reliability,
                                    );
                                }
                            }
                            if (
                                control.status !== "failed" &&
                                control.status !== "interrupted" &&
                                control.status !== "canceled"
                            ) {
                                classifyAndEmitTransferError(control, error, {
                                    direction: "receive",
                                    phase: "transfer",
                                });
                            }
                            if (control.status === "interrupted") {
                                interruptedTaskIds.add(control.file.id);
                            } else if (control.status === "failed") {
                                failedTaskIds.add(control.file.id);
                            }
                        }
                },
            );
        }
    } catch (error) {
        const classified = classifyTransferError(error, {
            direction: "receive",
            phase: operationPhase,
        });
        operationError = classified.message;
        console.log("[download connection failed]", error);
        for (const control of controls) {
            if (
                control.status !== "canceled" &&
                control.status !== "complete" &&
                control.status !== "failed" &&
                control.status !== "interrupted"
            ) {
                if (!classified.retryable) {
                    await cleanupUnreportedDownloadControl(
                        request.localDirectory,
                        control,
                        reliability,
                    );
                }
                (classified.retryable
                    ? interruptedTaskIds
                    : failedTaskIds
                ).add(control.file.id);
                emitControlUpdate(
                    control,
                    classified.retryable ? "interrupted" : "failed",
                    classified,
                );
            }
        }
    } finally {
        for (const control of controls) {
            if (isCanceled(control)) {
                await cleanupUnreportedDownloadControl(
                    request.localDirectory,
                    control,
                    reliability,
                );
            }
        }
        client?.end();
        controls.forEach((control) => transferControls.delete(control.file.id));
    }

    const failedFiles = controls
        .filter(
            (control) =>
                failedTaskIds.has(control.file.id) ||
                control.status === "failed",
        )
        .map((control) => control.file.relativePath ?? control.file.name);
    const interruptedFiles = controls
        .filter(
            (control) =>
                interruptedTaskIds.has(control.file.id) ||
                control.status === "interrupted",
        )
        .map((control) => control.file.relativePath ?? control.file.name);

    return {
        ok:
            failedFiles.length === 0 &&
            interruptedFiles.length === 0 &&
            !operationError,
        taskIds: request.files.map((file) => file.id),
        ...(failedFiles.length > 0
            ? { message: `下载失败：${failedFiles.join("、")}` }
            : interruptedFiles.length > 0
              ? {
                    message: `下载已中断，可继续：${interruptedFiles.join("、")}`,
                }
              : operationError
                ? { message: operationError }
              : {}),
    };
}

export async function sendFilesWithSftp(
    request: SendFilesRequest,
    emitUpdate: EmitTransferUpdate,
    reliability?: TransferReliabilityOptions,
): Promise<SendFilesResponse> {
    if (request.files.length === 0) {
        return { ok: false, taskIds: [], message: "没有可传输的文件" };
    }

    const duplicateTask = request.files.find((file) =>
        transferControls.has(file.id),
    );
    if (duplicateTask) {
        return {
            ok: false,
            taskIds: request.files.map((file) => file.id),
            message: `任务 ${duplicateTask.name} 已经在传输队列中`,
        };
    }

    const batch = createTransferBatch();
    const checkpointsById = new Map(
        reliability?.checkpoints?.map((checkpoint) => [
            checkpoint.taskId,
            checkpoint,
        ]) ?? [],
    );
    const controls = request.files.map((file): TransferControl => ({
        file,
        status: "waiting",
        transferredBytes: checkpointsById.get(file.id)?.transferredBytes ?? 0,
        speedBytesPerSecond: 0,
        lastSampleAt: Date.now(),
        lastSampleBytes: 0,
        emitUpdate,
        batch,
        started: false,
    }));
    batch.controls = controls;
    reserveInitialCheckpointPaths(batch, controls, reliability, "send");
    controls.forEach((control) => {
        transferControls.set(control.file.id, control);
        emitControlUpdate(control, "waiting");
    });

    let client: Client | undefined;
    let sftp: SFTPWrapper | undefined;
    let remoteDirectory: string | undefined;
    let receiptWarning = false;
    const failedTaskIds = new Set<string>();
    const interruptedTaskIds = new Set<string>();
    let operationPhase: TransferErrorContext["phase"] = "connect";

    try {
        if (!controls.every(isStopped)) {
            const connectConfigs = await createConnectConfigs(request);
            client = await connectSshWithFallback(connectConfigs, batch);
            sftp = await openSftp(client);
            const transferSftp = sftp;
            operationPhase = "transfer";
            const remoteHome = await getRemoteHome(sftp);
            remoteDirectory = resolveRemoteDirectory(
                remoteHome,
                request.dest,
            );
            const transferRemoteDirectory = remoteDirectory;
            await ensureRemoteDirectory(sftp, transferRemoteDirectory);
            batch.ensuredRemoteDirectories.add(transferRemoteDirectory);

            await runTransferWorkers(
                controls,
                async (control) => {
                        if (isInterrupted(control)) {
                            return;
                        }
                        try {
                            await sendOneFile(
                                transferSftp,
                                transferRemoteDirectory,
                                control,
                                request.verification ?? "size",
                                reliability,
                            );
                        } catch (error) {
                            const displayName =
                                control.file.relativePath ?? control.file.name;
                            console.log(
                                "[transfer failed]",
                                displayName,
                                error,
                            );
                            const classified = classifyTransferError(error, {
                                direction: "send",
                                phase: "transfer",
                            });
                            if (!classified.retryable) {
                                if (skipsTransferCleanup(error)) {
                                    await reportCleanup(
                                        reliability,
                                        control,
                                        false,
                                    );
                                } else {
                                    await cleanupUnreportedSendControl(
                                        sftp,
                                        remoteDirectory,
                                        control,
                                        reliability,
                                    );
                                }
                            }
                            if (
                                control.status !== "failed" &&
                                !isInterrupted(control) &&
                                !isCanceled(control)
                            ) {
                                classifyAndEmitTransferError(control, error, {
                                    direction: "send",
                                    phase: "transfer",
                                });
                            }
                            if (control.status === "interrupted") {
                                interruptedTaskIds.add(control.file.id);
                            } else if (control.status === "failed") {
                                failedTaskIds.add(control.file.id);
                            }
                        }
                },
            );
            try {
                await reliability?.onUploadsFinished?.(transferSftp, transferRemoteDirectory);
            } catch {
                // 文件已经提交，回执写入失败不能触发重新上传。
                receiptWarning = true;
            }
        }
    } catch (error) {
        const classified = classifyTransferError(error, {
            direction: "send",
            phase: operationPhase,
        });
        console.log("[transfer connection failed]", error);
        for (const control of controls) {
            if (
                control.status !== "canceled" &&
                control.status !== "complete" &&
                control.status !== "failed" &&
                control.status !== "interrupted"
            ) {
                if (!classified.retryable) {
                    await cleanupUnreportedSendControl(
                        sftp,
                        remoteDirectory,
                        control,
                        reliability,
                    );
                }
                (classified.retryable
                    ? interruptedTaskIds
                    : failedTaskIds
                ).add(control.file.id);
                emitControlUpdate(
                    control,
                    classified.retryable ? "interrupted" : "failed",
                    classified,
                );
            }
        }
    } finally {
        for (const control of controls) {
            if (isCanceled(control)) {
                await cleanupUnreportedSendControl(
                    sftp,
                    remoteDirectory,
                    control,
                    reliability,
                );
            }
        }
        client?.end();
        controls.forEach((control) => transferControls.delete(control.file.id));
    }

    const failedFiles = controls
        .filter(
            (control) =>
                failedTaskIds.has(control.file.id) ||
                control.status === "failed",
        )
        .map((control) => control.file.relativePath ?? control.file.name);
    const interruptedFiles = controls
        .filter(
            (control) =>
                interruptedTaskIds.has(control.file.id) ||
                control.status === "interrupted",
        )
        .map((control) => control.file.relativePath ?? control.file.name);

    return {
        ...(receiptWarning ? { receiptWarning } : {}),
        ok: failedFiles.length === 0 && interruptedFiles.length === 0,
        taskIds: request.files.map((file) => file.id),
        ...(failedFiles.length > 0
            ? { message: `传输失败：${failedFiles.join("、")}` }
            : interruptedFiles.length > 0
              ? {
                    message: `传输已中断，可继续：${interruptedFiles.join("、")}`,
                }
              : {}),
    };
}
