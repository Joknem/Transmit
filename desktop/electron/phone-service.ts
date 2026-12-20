import { app, BrowserWindow, dialog, ipcMain } from "electron";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PhoneAction, PhoneState } from "./ipc.js";
import { PhoneReceiver, phoneNetworks } from "./phone-transfer.js";
import { AsyncMutex } from "./transfer-scheduler.js";
import { recordDirectHistory } from "./transfer-history.js";

export function registerPhoneTransfer(ops: {
    stopping: () => boolean;
    notify: (count: number) => void;
    track: <T>(fn: () => Promise<T>) => Promise<T>;
}) {
    const lock = new AsyncMutex();
    let receiver: PhoneReceiver | undefined;
    let folder: string | undefined;
    let noticeTimer: NodeJS.Timeout | undefined;
    let received = 0;
    let state: PhoneState = { phase: "stopped", folder: "", networks: [], completed: 0 };

    async function stop() {
        if (receiver) await receiver.stop();
        receiver = undefined;
    }

    ipcMain.handle("phone:action", (event, action: PhoneAction) => lock.runExclusive(async () => {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!window || window.webContents !== event.sender || ops.stopping() || !action)
            throw new Error("窗口不可用");
        if (action.type === "stop") {
            await stop();
            return state;
        }
        if (action.type === "approve" || action.type === "reject") {
            return receiver?.decide(action.code, action.type === "approve") ?? state;
        }
        if (action.type !== "start" && action.type !== "choose-folder") throw new Error("无效操作");
        if (state.progress) return state;
        folder ??= path.join(app.getPath("downloads"), "万事屋", "手机快传");
        if (action.type === "choose-folder") {
            if (state.phase !== "waiting" && state.phase !== "error") return state;
            const result = await dialog.showOpenDialog(window, {
                title: "选择手机收件目录", properties: ["openDirectory", "createDirectory"],
            });
            if (!result.filePaths[0] || result.canceled || ops.stopping() || window.isDestroyed()) return state;
            folder = result.filePaths[0];
        }
        const address = action.type === "start" ? action.address : state.address;
        await stop();
        const networks = phoneNetworks(os.networkInterfaces());
        const selected = address ? networks.find((item) => item.address === address) : networks[0];
        state = {
            phase: "error", folder, completed: 0,
            networks: networks.map(({ name, address }) => ({ name, address })),
        };
        if (!selected) {
            state.error = "找不到可用的局域网地址，请连接 Wi-Fi 或有线网络后重试";
            return state;
        }
        receiver = new PhoneReceiver({
            network: selected.nic, state, track: ops.track,
            assets: fileURLToPath(new URL("../dist/mobile/", import.meta.url)),
            notify: (status) => {
                if (!window.isDestroyed() && !window.webContents.isDestroyed())
                    window.webContents.send("phone:status", status);
            },
            save: async (item) => {
                await recordDirectHistory([item]);
                received++;
                clearTimeout(noticeTimer);
                noticeTimer = setTimeout(() => {
                    if (!ops.stopping()) ops.notify(received);
                    received = 0;
                }, 600);
            },
        });
        try {
            return await receiver.start();
        } catch {
            await stop();
            state.phase = "error";
            state.error = "暂时无法接收，请检查收件目录权限或更换网络";
            return state;
        }
    }));
    return () => lock.runExclusive(stop);
}
