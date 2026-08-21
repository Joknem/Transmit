import {
    app,
    BrowserWindow,
    dialog,
    ipcMain,
    shell,
    type WebContents,
} from "electron";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import {
    readDeviceConfig,
    writeDeviceConfig,
    type TargetConfigRecord,
} from "./device-config.js";
import { inspectDroppedPaths } from "./dropped-files.js";
import type {
    AuthorizeSshKeyRequest,
    BrowseRemoteDirectoryRequest,
    BrowseRemoteDirectoryResponse,
    ClearTransferHistoryResponse,
    CreateTargetRequest,
    CreateTargetResponse,
    DeleteTargetRequest,
    DeleteTargetResponse,
    DownloadFilesRequest,
    DownloadFilesResponse,
    InspectDroppedPathsRequest,
    InspectDroppedPathsResponse,
    OpenLocalPathRequest,
    OpenLocalPathResponse,
    PickedFilePayload,
    PickDownloadDirectoryResponse,
    PickSshIdentityResponse,
    PrepareRemoteDownloadRequest,
    PrepareRemoteDownloadResponse,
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
import {
    readUserSshTargets,
    type SshConfigTarget,
} from "./ssh-config.js";
import {
    browseRemoteDirectory,
    cancelTransfer,
    downloadFilesWithSftp,
    pauseTransfer,
    prepareRemoteDownload,
    resumeTransfer,
    sendFilesWithSftp,
} from "./transfer.js";
import {
    clearTransferHistory,
    listTransferHistory,
    recordTransferHistory,
} from "./transfer-history.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const devServerUrl = "http://127.0.0.1:5173";

app.setName("Transmit");
if (process.platform === "win32") {
    app.setAppUserModelId("dev.joknem.transmit");
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
let activeTransferOperations = 0;
let allowExitWithActiveTransfers = false;
let closeConfirmationPromise: Promise<void> | undefined;

async function trackActiveTransfer<T>(operation: () => Promise<T>) {
    activeTransferOperations += 1;
    try {
        return await operation();
    } finally {
        activeTransferOperations -= 1;
    }
}

function hasActiveTransfers() {
    return activeTransferOperations > 0;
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
        const result = createTargetConfig(request);
        if (!result.ok) {
            return result;
        }

        const config = await readDeviceConfig();
        if (hasDuplicateTargetName(config.targets, result.target.name)) {
            return { ok: false, message: "设备名称已存在" };
        }

        config.targets.push(result.target);
        await writeDeviceConfig(config);

        return {
            ok: true,
            target: mapTargetToDevice(result.target, "离线"),
        };
    },
);

ipcMain.handle(
    "targets:update",
    async (
        _event,
        request: UpdateTargetRequest,
    ): Promise<UpdateTargetResponse> => {
        const targetId = request.id.trim();

        if (!targetId) {
            return { ok: false, message: "目标名称不能为空" };
        }

        const config = await readDeviceConfig();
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
        await writeDeviceConfig(config);

        return {
            ok: true,
            target: mapTargetToDevice(result.target, "离线"),
        };
    },
);

ipcMain.handle(
    "targets:delete",
    async (
        _event,
        request: DeleteTargetRequest,
    ): Promise<DeleteTargetResponse> => {
        const targetId = request.id.trim();
        if (!targetId) {
            return { ok: false, message: "目标名称不能为空" };
        }

        const config = await readDeviceConfig();
        if (!config.targets.some((target) => target.id === targetId)) {
            return { ok: false, message: "目标不存在" };
        }

        config.targets = config.targets.filter(
            (target) => target.id !== targetId,
        );
        if (config.defaultTargetId === targetId) {
            delete config.defaultTargetId;
        }

        await writeDeviceConfig(config);
        return { ok: true };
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


function sendTransferUpdate(
    sender: WebContents,
    update: TransferProgressEvent,
) {
    if (!sender.isDestroyed()) {
        sender.send("transfer:update", update);
    }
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
    sender: WebContents;
    files: TransferFilePayload[];
    direction: TransferHistoryItem["direction"];
    targetId: string;
    targetName: string;
    targetHost: string;
    destination?: string;
};

function createHistoryEmitter(options: HistoryEmitterOptions) {
    const startedAt = new Date().toISOString();
    const writes: Promise<void>[] = [];
    const filesById = new Map(
        options.files.map((file) => [file.id, file] as const),
    );

    return {
        emit(update: TransferProgressEvent) {
            if (!isTransferHistoryStatus(update.status)) {
                sendTransferUpdate(options.sender, update);
                return;
            }

            const file = filesById.get(update.id);
            if (!file) {
                sendTransferUpdate(options.sender, update);
                return;
            }

            const write = recordTransferHistory({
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
                status: update.status,
                ...(update.errorMessage
                    ? { errorMessage: update.errorMessage }
                    : {}),
                startedAt,
                finishedAt: new Date().toISOString(),
            })
                .catch((error) => {
                    console.log("[history write failed]", error);
                })
                .finally(() => {
                    sendTransferUpdate(options.sender, update);
                });
            writes.push(write);
        },
        waitForWrites: () => Promise.all(writes).then(() => undefined),
    };
}

ipcMain.handle("history:list", (): Promise<TransferHistoryItem[]> =>
    listTransferHistory(),
);

ipcMain.handle(
    "history:clear",
    async (): Promise<ClearTransferHistoryResponse> => {
        await clearTransferHistory();
        return { ok: true };
    },
);

ipcMain.handle(
    "transfer:send",
    async (event, payload: SendFilesRequest): Promise<SendFilesResponse> => {
        return trackActiveTransfer(async () => {
            const history = createHistoryEmitter({
                sender: event.sender,
                files: payload.files,
                direction: "send",
                targetId: payload.targetId,
                targetName: payload.targetName,
                targetHost: payload.host,
                destination: payload.dest,
            });
            const response = await sendFilesWithSftp(payload, history.emit);
            await history.waitForWrites();
            return response;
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
    "transfer:download",
    async (
        event,
        payload: DownloadFilesRequest,
    ): Promise<DownloadFilesResponse> => {
        return trackActiveTransfer(async () => {
            const history = createHistoryEmitter({
                sender: event.sender,
                files: payload.files,
                direction: "receive",
                targetId: payload.targetId,
                targetName: payload.targetName,
                targetHost: payload.host,
                destination: payload.localDirectory,
            });
            const response = await downloadFilesWithSftp(
                payload,
                history.emit,
            );
            await history.waitForWrites();
            return response;
        });
    },
);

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
        if (allowExitWithActiveTransfers || !hasActiveTransfers()) {
            return;
        }

        event.preventDefault();
        if (closeConfirmationPromise) {
            return;
        }

        closeConfirmationPromise = dialog
            .showMessageBox(window, {
                type: "warning",
                title: "传输尚未完成",
                message: "仍有文件正在传输",
                detail: "现在退出会中断未完成的传输。是否退出 Transmit？",
                buttons: ["继续传输", "退出应用"],
                defaultId: 0,
                cancelId: 0,
                noLink: true,
            })
            .then(({ response }) => {
                if (response === 1) {
                    allowExitWithActiveTransfers = true;
                    app.quit();
                }
            })
            .finally(() => {
                closeConfirmationPromise = undefined;
            });
    });

    window.webContents.setWindowOpenHandler(({ url }) => {
        shell.openExternal(url);
        return { action: "deny" };
    });

    if (app.isPackaged) {
        window.loadFile(path.join(__dirname, "../dist/index.html"));
    } else {
        window.loadURL(devServerUrl);
    }
}

if (!hasSingleInstanceLock) {
    app.quit();
} else {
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

    app.whenReady().then(() => {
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
