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
import os from "node:os";
import net from "node:net";
import type {
    PickedFilePayload,
    SendFilesRequest,
    SendFilesResponse,
    TargetPayload,
    TargetType,
    TransferFilePayload,
    TransferProgressEvent,
    UpdateTargetRequest,
    UpdateTargetResponse,
} from "./ipc.js";
import { sendFilesWithScp } from "./transfer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const devServerUrl = "http://127.0.0.1:5173";

type TargetConfig = {
    type?: TargetType;
    host: string;
    port?: number;
    dest?: string;
};

type TransmitConfig = {
    default_target?: string;
    targets?: Record<string, TargetConfig>;
    [key: string]: unknown;
};

function getTransmitConfigPath() {
    return path.join(os.homedir(), ".config", "transmit", "config.json");
}

async function readTransmitConfig(): Promise<TransmitConfig> {
    const configPath = getTransmitConfigPath();
    let raw: string;
    try {
        raw = await fs.readFile(configPath, "utf-8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return { targets: {} };
        }
        throw error;
    }

    return JSON.parse(raw) as TransmitConfig;
}

async function writeTransmitConfig(config: TransmitConfig) {
    const configPath = getTransmitConfigPath();
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
}

function isTargetType(type: string): type is TargetType {
    return type === "pc" || type === "nas" || type === "smartphone";
}

function mapTargetToDevice(
    id: string,
    target: TargetConfig,
    state: TargetPayload["state"],
): TargetPayload {
    return {
        id,
        name: id,
        detail: target.host,
        state,
        type: target.type ?? "pc",
        accent: "green",
        host: target.host,
        port: target.port,
        dest: target.dest,
    };
}

ipcMain.handle("targets:list", async () => {
    const config = await readTransmitConfig();
    return Object.entries(config.targets ?? {}).map(([id, target]) =>
        mapTargetToDevice(id, target, "离线"),
    );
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
    const config = await readTransmitConfig();
    return Promise.all(
        Object.entries(config.targets ?? {}).map(async ([id, target]) => {
            const online = await checkTcpConnection(target.host, target.port ?? 22);
            return mapTargetToDevice(id, target, online ? "在线" : "离线");
        }),
    );
});

ipcMain.handle(
    "targets:update",
    async (
        _event,
        request: UpdateTargetRequest,
    ): Promise<UpdateTargetResponse> => {
        const targetId = request.id.trim();
        const nextTargetId = request.name.trim();
        const host = request.host.trim();
        const dest = request.dest?.trim();
        const port = request.port;

        if (!targetId) {
            return { ok: false, message: "目标名称不能为空" };
        }

        if (!nextTargetId) {
            return { ok: false, message: "设备名称不能为空" };
        }

        if (!host) {
            return { ok: false, message: "Host 不能为空" };
        }

        if (!isTargetType(request.type)) {
            return { ok: false, message: "设备类型无效" };
        }

        if (
            port !== undefined &&
            (!Number.isInteger(port) || port < 1 || port > 65535)
        ) {
            return { ok: false, message: "端口必须在 1 到 65535 之间" };
        }

        const config = await readTransmitConfig();
        const targets = config.targets ?? {};
        const currentTarget = targets[targetId];

        if (!currentTarget) {
            return { ok: false, message: "目标不存在" };
        }

        if (nextTargetId !== targetId && targets[nextTargetId]) {
            return { ok: false, message: "设备名称已存在" };
        }

        const nextTarget: TargetConfig = {
            ...currentTarget,
            host,
            type: request.type,
        };

        if (port === undefined) {
            delete nextTarget.port;
        } else {
            nextTarget.port = port;
        }

        if (!dest) {
            delete nextTarget.dest;
        } else {
            nextTarget.dest = dest;
        }

        config.targets = Object.fromEntries(
            Object.entries(targets).map(([id, target]) =>
                id === targetId ? [nextTargetId, nextTarget] : [id, target],
            ),
        );

        if (config.default_target === targetId) {
            config.default_target = nextTargetId;
        }

        await writeTransmitConfig(config);

        return {
            ok: true,
            target: mapTargetToDevice(nextTargetId, nextTarget, "离线"),
        };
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


function sendTransferUpdate(
    sender: WebContents,
    update: TransferProgressEvent,
) {
    if (!sender.isDestroyed()) {
        sender.send("transfer:update", update);
    }
}

function simulateFileTransfer(
    sender: WebContents,
    file: TransferFilePayload,
) {
    if (file.size === 0) {
        sendTransferUpdate(sender, {
            id: file.id,
            transferredBytes: 0,
            totalBytes: 0,
            speedBytesPerSecond: 0,
            status: "complete",
        });
        return;
    }

    const durationSeconds = 2 + Math.random() * 4;
    const bytesPerSecond = Math.max(file.size / durationSeconds, 64 * 1024);
    const tickSeconds = 0.4;
    let transferredBytes = 0;

    const timerId = setInterval(() => {
        if (sender.isDestroyed()) {
            clearInterval(timerId);
            return;
        }

        transferredBytes = Math.min(
            transferredBytes + bytesPerSecond * tickSeconds,
            file.size,
        );

        const isComplete = transferredBytes >= file.size;
        sendTransferUpdate(sender, {
            id: file.id,
            transferredBytes,
            totalBytes: file.size,
            speedBytesPerSecond: isComplete ? 0 : bytesPerSecond,
            status: isComplete ? "complete" : "running",
        });

        if (isComplete) {
            clearInterval(timerId);
        }
    }, tickSeconds * 1000);
}

ipcMain.handle(
    "transfer:send",
    async (event, payload: SendFilesRequest): Promise<SendFilesResponse> => {
        console.log("[transfer:send]", payload);
        return sendFilesWithScp(payload, (update) => {
            sendTransferUpdate(event.sender, update);
        });
    },
);

function createWindow() {
    const window = new BrowserWindow({
        width: 1120,
        height: 820,
        minWidth: 980,
        minHeight: 700,
        title: "Transmit",
        backgroundColor: "#edf5ff",
        ...(process.platform === "darwin"
            ? {
                  titleBarStyle: "hiddenInset" as const,
                  trafficLightPosition: { x: 24, y: 22 },
              }
            : {}),
        webPreferences: {
            preload: path.join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
        },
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
