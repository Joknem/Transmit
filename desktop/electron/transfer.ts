import { createReadStream, createWriteStream } from "node:fs";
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
    DownloadDirectoryPayload,
    DownloadFilesRequest,
    DownloadFilesResponse,
    PrepareRemoteDownloadRequest,
    PrepareRemoteDownloadResponse,
    RemoteDirectoryEntry,
    SendFilesRequest,
    SendFilesResponse,
    TransferControlResponse,
    TransferFilePayload,
    TransferProgressEvent,
    TransferStatus,
} from "./ipc.js";
import {
    expandRemoteDownloadRoots,
    RemoteDownloadLimitError,
    RemoteDownloadRootError,
} from "./remote-tree.js";
import { fingerprintHostKey } from "./ssh-auth.js";
import {
    assertPathWithinBase,
    parseTransferRelativePath,
    sanitizeLocalPathSegment,
} from "./transfer-paths.js";

type EmitTransferUpdate = (update: TransferProgressEvent) => void;

type TransferBatch = {
    controls: TransferControl[];
    client?: Client;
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
};

const transferControls = new Map<string, TransferControl>();
const defaultIdentityFiles = ["id_ed25519", "id_ecdsa", "id_rsa"];

type SshConnectionRequest = {
    host: string;
    port?: number;
    username?: string;
    identityFile?: string;
    hostKeyFingerprint?: string;
};

function expandUserPath(filePath: string) {
    if (filePath === "~") {
        return os.homedir();
    }

    if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
        return path.join(os.homedir(), filePath.slice(2));
    }

    return filePath;
}

function getErrorMessage(error: unknown) {
    if (!(error instanceof Error)) {
        return "未知传输错误";
    }

    if (error.message.includes("All configured authentication methods failed")) {
        return "SSH 公钥认证失败：请检查用户名和私钥，或先将本机公钥添加到远端 ~/.ssh/authorized_keys";
    }

    if (error.message.includes("Timed out while waiting for handshake")) {
        return "SSH 连接超时，请检查设备地址、端口和网络状态";
    }

    if (error.message.includes("ENOTFOUND")) {
        return "无法解析设备地址，请检查 Host 配置";
    }

    if (error.message.includes("ECONNREFUSED")) {
        return "SSH 连接被拒绝，请检查设备端口和 SSH 服务";
    }

    if (error.message.includes("Host denied")) {
        return "远端主机指纹与设备配置不一致，已停止传输";
    }

    if (error.message === "No such file") {
        return "本地文件或远端目标目录不存在";
    }

    if (error.message === "Permission denied") {
        return "没有权限写入远端目标目录";
    }

    return error.message || "未知传输错误";
}

function emitControlUpdate(
    control: TransferControl,
    status: TransferStatus = control.status,
    errorMessage?: string,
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
        ...(errorMessage ? { errorMessage } : {}),
    });
}

function isCanceled(control: TransferControl) {
    return control.status === "canceled";
}

async function readDefaultIdentities() {
    const identities: Buffer[] = [];

    for (const fileName of defaultIdentityFiles) {
        try {
            identities.push(
                await fs.readFile(path.join(os.homedir(), ".ssh", fileName)),
            );
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== "ENOENT") {
                throw error;
            }
        }
    }

    return identities;
}

async function createConnectConfigs(
    request: SshConnectionRequest,
): Promise<ConnectConfig[]> {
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
        const identityPath = expandUserPath(request.identityFile.trim());
        try {
            const privateKey = await fs.readFile(identityPath);
            return [
                {
                    ...baseConfig,
                    privateKey,
                    ...(process.env.SSH_AUTH_SOCK
                        ? { agent: process.env.SSH_AUTH_SOCK }
                        : {}),
                },
            ];
        } catch (error) {
            throw new Error(
                `无法读取私钥 ${identityPath}：${getErrorMessage(error)}`,
            );
        }
    }

    const identities = await readDefaultIdentities();
    const configs: ConnectConfig[] = [];
    if (process.env.SSH_AUTH_SOCK) {
        configs.push({ ...baseConfig, agent: process.env.SSH_AUTH_SOCK });
    }
    identities.forEach((privateKey) => {
        configs.push({ ...baseConfig, privateKey });
    });

    return configs.length > 0 ? configs : [baseConfig];
}

function connectSsh(config: ConnectConfig, batch: TransferBatch) {
    return new Promise<Client>((resolve, reject) => {
        const client = new Client();
        batch.client = client;
        client.once("ready", () => resolve(client));
        client.once("error", reject);
        client.once("close", () => reject(new Error("SSH 连接已关闭")));
        client.connect(config);
    });
}

async function connectSshWithFallback(
    configs: ConnectConfig[],
    batch: TransferBatch,
) {
    let lastError: unknown;

    for (const config of configs) {
        if (batch.controls.length > 0 && batch.controls.every(isCanceled)) {
            throw new Error("用户取消了传输");
        }

        try {
            return await connectSsh(config, batch);
        } catch (error) {
            lastError = error;
            batch.client?.destroy();
        }
    }

    throw lastError ?? new Error("无法建立 SSH 连接");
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
    return new Promise<void>((resolve) => {
        sftp.unlink(remotePath, () => resolve());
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
                throw new Error(`远端路径不是目录：${currentPath}`);
            }
        } catch (error) {
            if (!isMissingRemotePath(error)) {
                throw error;
            }
            await createRemoteDirectory(sftp, currentPath);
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
) {
    const safeName = path.posix.basename(fileName);
    const extension = path.posix.extname(safeName);
    const baseName = path.posix.basename(safeName, extension);
    let candidate = path.posix.join(remoteDirectory, safeName);
    let copyIndex = 1;

    while (await remotePathExists(sftp, candidate)) {
        candidate = path.posix.join(
            remoteDirectory,
            `${baseName} (${copyIndex})${extension}`,
        );
        copyIndex += 1;
    }
    return candidate;
}

function renameRemoteFile(
    sftp: SFTPWrapper,
    sourcePath: string,
    destinationPath: string,
) {
    return new Promise<void>((resolve, reject) => {
        const useStandardRename = () => {
            sftp.rename(sourcePath, destinationPath, (renameError) => {
                if (renameError) {
                    reject(renameError);
                    return;
                }
                resolve();
            });
        };

        try {
            sftp.ext_openssh_rename(
                sourcePath,
                destinationPath,
                (extensionError) => {
                    if (!extensionError) {
                        resolve();
                        return;
                    }
                    useStandardRename();
                },
            );
        } catch {
            useStandardRename();
        }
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

function waitUntilTransferCanStart(control: TransferControl) {
    if (control.status !== "paused") {
        return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
        control.resumeWaiting = resolve;
    });
}

async function sendOneFile(
    sftp: SFTPWrapper,
    remoteDirectory: string,
    control: TransferControl,
    ensuredRemoteDirectories: Set<string>,
) {
    await waitUntilTransferCanStart(control);
    control.resumeWaiting = undefined;

    if (isCanceled(control)) {
        return;
    }

    const relativeUploadPath = resolveRelativeUploadPath(control.file);
    const relativeDirectory = path.posix.dirname(relativeUploadPath);
    const targetDirectory =
        relativeDirectory === "."
            ? remoteDirectory
            : path.posix.join(remoteDirectory, relativeDirectory);
    if (!ensuredRemoteDirectories.has(targetDirectory)) {
        await ensureRemoteDirectory(sftp, targetDirectory);
        ensuredRemoteDirectories.add(targetDirectory);
    }
    const remotePath = await createAvailableRemotePath(
        sftp,
        targetDirectory,
        path.posix.basename(relativeUploadPath),
    );
    const remoteName = path.posix.basename(remotePath);
    const remoteTemporaryPath = path.posix.join(
        targetDirectory,
        `.${remoteName}.transmit-${control.file.id.replaceAll(/[^a-zA-Z0-9-]/g, "")}.part`,
    );
    const readStream = createReadStream(control.file.path);
    const remoteStream = sftp.createWriteStream(remoteTemporaryPath, {
        flags: "w",
        mode: 0o644,
    });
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
                ((control.transferredBytes - control.lastSampleBytes) * 1000) /
                elapsed;
            control.speedBytesPerSecond =
                control.speedBytesPerSecond === 0
                    ? currentSpeed
                    : control.speedBytesPerSecond * 0.6 + currentSpeed * 0.4;
            control.lastSampleAt = now;
            control.lastSampleBytes = control.transferredBytes;
            emitControlUpdate(control);
        }
    });
    control.pauseGate = pauseGate;
    emitControlUpdate(control, "running");

    try {
        await pipeline(readStream, pauseGate, remoteStream);
        if (!isCanceled(control)) {
            await renameRemoteFile(sftp, remoteTemporaryPath, remotePath);
            control.transferredBytes = control.file.size;
            control.speedBytesPerSecond = 0;
            emitControlUpdate(control, "complete");
        }
    } catch (error) {
        if (isCanceled(control)) {
            await removeRemoteFile(sftp, remoteTemporaryPath);
            return;
        }

        await removeRemoteFile(sftp, remoteTemporaryPath);
        control.speedBytesPerSecond = 0;
        emitControlUpdate(control, "failed", getErrorMessage(error));
        throw error;
    } finally {
        control.readStream = undefined;
        control.pauseGate = undefined;
        control.remoteStream = undefined;
    }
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

async function createAvailableLocalPath(
    localDirectory: string,
    fileName: string,
) {
    const safeName = sanitizeLocalPathSegment(path.basename(fileName));
    const extension = path.extname(safeName);
    const baseName = path.basename(safeName, extension);
    let candidate = path.join(localDirectory, safeName);
    let copyIndex = 1;

    while (await pathExists(candidate)) {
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

async function createDownloadDirectoryLayout(
    localDirectory: string,
    directories: DownloadDirectoryPayload[],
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

    return layout;
}

async function resolveDownloadLocalPath(
    localDirectory: string,
    control: TransferControl,
    directoryLayout: DownloadDirectoryLayout,
) {
    if (!control.file.folderGroupId) {
        return createAvailableLocalPath(localDirectory, control.file.name);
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
    );
    assertPathWithinBase(localDirectory, localPath);
    return localPath;
}

async function downloadOneFile(
    sftp: SFTPWrapper,
    localDirectory: string,
    control: TransferControl,
    directoryLayout: DownloadDirectoryLayout,
) {
    await waitUntilTransferCanStart(control);
    control.resumeWaiting = undefined;

    if (isCanceled(control)) {
        return;
    }

    const localPath = await resolveDownloadLocalPath(
        localDirectory,
        control,
        directoryLayout,
    );
    const temporaryName = path.basename(localPath);
    const temporaryPath = path.join(
        path.dirname(localPath),
        `.${temporaryName}.transmit-${control.file.id.replaceAll(/[^a-zA-Z0-9-]/g, "")}.part`,
    );
    const remoteStream = sftp.createReadStream(control.file.path);
    const localStream = createWriteStream(temporaryPath, {
        flags: "wx",
        mode: 0o644,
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
                ((control.transferredBytes - control.lastSampleBytes) * 1000) /
                elapsed;
            control.speedBytesPerSecond =
                control.speedBytesPerSecond === 0
                    ? currentSpeed
                    : control.speedBytesPerSecond * 0.6 + currentSpeed * 0.4;
            control.lastSampleAt = now;
            control.lastSampleBytes = control.transferredBytes;
            emitControlUpdate(control);
        }
    });
    control.pauseGate = pauseGate;
    emitControlUpdate(control, "running");

    try {
        await pipeline(remoteStream, pauseGate, localStream);
        if (!isCanceled(control)) {
            await fs.rename(temporaryPath, localPath);
            control.transferredBytes = control.file.size;
            control.speedBytesPerSecond = 0;
            emitControlUpdate(control, "complete");
        }
    } catch (error) {
        await fs.rm(temporaryPath, { force: true });
        if (isCanceled(control)) {
            return;
        }

        control.speedBytesPerSecond = 0;
        emitControlUpdate(control, "failed", getErrorMessage(error));
        throw error;
    } finally {
        control.readStream = undefined;
        control.pauseGate = undefined;
        control.remoteStream = undefined;
    }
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
        if (control.status === "paused") {
            return { ok: true };
        }

        control.pauseGate?.pauseFlow();
        control.readStream?.pause();
        control.speedBytesPerSecond = 0;
        emitControlUpdate(control, "paused");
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

    control.speedBytesPerSecond = 0;
    emitControlUpdate(control, "canceled");
    control.resumeWaiting?.();
    const cancelError = new Error("用户取消了传输");
    control.pauseGate?.abortFlow(cancelError);
    control.readStream?.destroy(cancelError);
    control.remoteStream?.destroy(cancelError);
    if (
        control.batch.controls.every(
            (batchControl) =>
                batchControl.status === "complete" ||
                batchControl.status === "failed" ||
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

export async function browseRemoteDirectory(
    request: BrowseRemoteDirectoryRequest,
): Promise<BrowseRemoteDirectoryResponse> {
    const batch: TransferBatch = { controls: [] };
    let client: Client | undefined;

    try {
        const connectConfigs = await createConnectConfigs(request);
        client = await connectSshWithFallback(connectConfigs, batch);
        const sftp = await openSftp(client);
        const remoteHome = await getRemoteHome(sftp);
        const currentPath = resolveRemoteDirectory(remoteHome, request.path);
        const entries = await readRemoteDirectory(sftp, currentPath);
        const parentPath = path.posix.dirname(currentPath);
        return {
            ok: true,
            currentPath,
            ...(parentPath !== currentPath ? { parentPath } : {}),
            entries,
        };
    } catch (error) {
        return {
            ok: false,
            entries: [],
            message: getErrorMessage(error),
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

    const batch: TransferBatch = { controls: [] };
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
                : getErrorMessage(error);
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

    const batch: TransferBatch = { controls: [] };
    const controls = request.files.map((file): TransferControl => ({
        file,
        status: "waiting",
        transferredBytes: 0,
        speedBytesPerSecond: 0,
        lastSampleAt: Date.now(),
        lastSampleBytes: 0,
        emitUpdate,
        batch,
        started: false,
    }));
    batch.controls = controls;
    controls.forEach((control) => {
        transferControls.set(control.file.id, control);
        emitControlUpdate(control, "waiting");
    });

    let client: Client | undefined;
    const failedFiles: string[] = [];
    let operationError: string | undefined;

    try {
        await fs.mkdir(request.localDirectory, { recursive: true });
        const directoryLayout = await createDownloadDirectoryLayout(
            request.localDirectory,
            request.directories ?? [],
        );
        if (controls.length > 0 && !controls.every(isCanceled)) {
            const connectConfigs = await createConnectConfigs(request);
            client = await connectSshWithFallback(connectConfigs, batch);
            const sftp = await openSftp(client);

            for (const control of controls) {
                if (isCanceled(control)) {
                    continue;
                }

                try {
                    await downloadOneFile(
                        sftp,
                        request.localDirectory,
                        control,
                        directoryLayout,
                    );
                } catch (error) {
                    const displayName =
                        control.file.relativePath ?? control.file.name;
                    console.log("[download failed]", displayName, error);
                    failedFiles.push(displayName);
                    if (
                        control.status !== "failed" &&
                        control.status !== "canceled"
                    ) {
                        emitControlUpdate(
                            control,
                            "failed",
                            getErrorMessage(error),
                        );
                    }
                }
            }
        }
    } catch (error) {
        const message = getErrorMessage(error);
        operationError = message;
        console.log("[download connection failed]", error);
        controls.forEach((control) => {
            if (
                control.status !== "canceled" &&
                control.status !== "complete" &&
                control.status !== "failed"
            ) {
                failedFiles.push(
                    control.file.relativePath ?? control.file.name,
                );
                emitControlUpdate(control, "failed", message);
            }
        });
    } finally {
        client?.end();
        controls.forEach((control) => transferControls.delete(control.file.id));
    }

    return {
        ok: failedFiles.length === 0 && !operationError,
        taskIds: request.files.map((file) => file.id),
        ...(failedFiles.length > 0
            ? { message: `下载失败：${failedFiles.join("、")}` }
            : operationError
              ? { message: operationError }
              : {}),
    };
}

export async function sendFilesWithSftp(
    request: SendFilesRequest,
    emitUpdate: EmitTransferUpdate,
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

    const batch: TransferBatch = { controls: [] };
    const controls = request.files.map((file): TransferControl => ({
        file,
        status: "waiting",
        transferredBytes: 0,
        speedBytesPerSecond: 0,
        lastSampleAt: Date.now(),
        lastSampleBytes: 0,
        emitUpdate,
        batch,
        started: false,
    }));
    batch.controls = controls;
    controls.forEach((control) => {
        transferControls.set(control.file.id, control);
        emitControlUpdate(control, "waiting");
    });

    let client: Client | undefined;
    const failedFiles: string[] = [];

    try {
        const connectConfigs = await createConnectConfigs(request);
        if (!controls.every(isCanceled)) {
            client = await connectSshWithFallback(connectConfigs, batch);
            const sftp = await openSftp(client);
            const remoteHome = await getRemoteHome(sftp);
            const remoteDirectory = resolveRemoteDirectory(
                remoteHome,
                request.dest,
            );
            await ensureRemoteDirectory(sftp, remoteDirectory);
            const ensuredRemoteDirectories = new Set([remoteDirectory]);

            for (const control of controls) {
                if (control.status === "canceled") {
                    continue;
                }

                try {
                    await sendOneFile(
                        sftp,
                        remoteDirectory,
                        control,
                        ensuredRemoteDirectories,
                    );
                } catch (error) {
                    const displayName =
                        control.file.relativePath ?? control.file.name;
                    console.log("[transfer failed]", displayName, error);
                    failedFiles.push(displayName);
                    if (
                        control.status !== "failed" &&
                        !isCanceled(control)
                    ) {
                        emitControlUpdate(
                            control,
                            "failed",
                            getErrorMessage(error),
                        );
                    }
                }
            }
        }
    } catch (error) {
        const message = getErrorMessage(error);
        console.log("[transfer connection failed]", error);
        controls.forEach((control) => {
            if (
                control.status !== "canceled" &&
                control.status !== "complete" &&
                control.status !== "failed"
            ) {
                failedFiles.push(
                    control.file.relativePath ?? control.file.name,
                );
                emitControlUpdate(control, "failed", message);
            }
        });
    } finally {
        client?.end();
        controls.forEach((control) => transferControls.delete(control.file.id));
    }

    return {
        ok: failedFiles.length === 0,
        taskIds: request.files.map((file) => file.id),
        ...(failedFiles.length > 0
            ? { message: `传输失败：${failedFiles.join("、")}` }
            : {}),
    };
}
