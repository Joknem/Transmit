import {
    BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, Tray,
    type Rectangle,
} from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeShortcut } from "./shortcut.js";

let shortcut = "";
let previous: { bounds: Rectangle; maximized: boolean } | undefined;
let tray: Tray | undefined;
let shortcutReturn: "full" | "minimized" | "tray" = "tray";

export function restoreWindow(window: BrowserWindow) {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
}

function tuckAway(window: BrowserWindow) {
    // 托盘无法创建时仍要保留任务栏入口。
    if (tray && !tray.isDestroyed()) window.hide();
    else window.minimize();
}

function showWindow(window: BrowserWindow, compact: boolean) {
    if (window.isDestroyed()) return;
    restoreWindow(window);
    window.webContents.send("window:request-mode", compact);
}

function toggleQuickWindow() {
    const [window] = BrowserWindow.getAllWindows();
    if (!window || window.isDestroyed()) return;

    const minimized = window.isMinimized();
    const visible = !minimized && window.isVisible();
    if (visible && previous) {
        if (shortcutReturn === "full") showWindow(window, false);
        else if (shortcutReturn === "minimized") window.minimize();
        else tuckAway(window);
        return;
    }

    // 从其他应用呼出时，收起快捷窗口应交还焦点，避免弹出完整窗口。
    shortcutReturn = minimized ? "minimized" : visible && window.isFocused() ? "full" : "tray";
    showWindow(window, true);
}

// 复用主窗口，避免打开第二个渲染进程重复轮询收件箱或维护两套队列。
export function attachQuickWindow(window: BrowserWindow, canQuit: () => boolean) {
    window.on("close", (event) => {
        if (canQuit()) return;
        event.preventDefault();
        shortcutReturn = "tray";
        tuckAway(window);
    });
    window.once("closed", () => {
        if (shortcut) globalShortcut.unregister(shortcut);
        shortcut = "";
        shortcutReturn = "tray";
        previous = undefined;
        tray?.destroy();
        tray = undefined;
    });
    const icon = nativeImage.createFromPath(path.join(
        path.dirname(fileURLToPath(import.meta.url)), "../resources/icons/icon.png",
    ));
    if (icon.isEmpty()) return;
    const nextTray = new Tray(icon.resize({ width: 18, height: 18 }));
    nextTray.setToolTip("Transmit · 万事屋");
    nextTray.setContextMenu(Menu.buildFromTemplate([
        { label: "快速发送", click: () => showWindow(window, true) },
        { label: "完整窗口", click: () => showWindow(window, false) },
        { type: "separator" },
        { label: "退出 Transmit", role: "quit" },
    ]));
    if (process.platform === "win32") nextTray.on("click", () => restoreWindow(window));
    tray = nextTray;
}

ipcMain.handle("window:shortcut", (_event, key: unknown) => {
    const next = normalizeShortcut(key);
    if (next === null) return false;
    if (next === shortcut) return true;
    if (next && !globalShortcut.register(next, toggleQuickWindow)) return false;
    if (shortcut) globalShortcut.unregister(shortcut);
    shortcut = next;
    return true;
});

ipcMain.handle("window:compact", (event, compact: unknown): boolean => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || typeof compact !== "boolean") return false;
    if (!compact) shortcutReturn = "tray";
    if (compact && !previous) {
        if (window.isFullScreen()) return false;
        previous = { bounds: window.getNormalBounds(), maximized: window.isMaximized() };
        if (previous.maximized) window.unmaximize();
        window.setMinimumSize(480, 420);
        window.setSize(500, 440);
        window.center();
    } else if (!compact && previous) {
        if (window.isMaximized()) window.unmaximize();
        window.setMinimumSize(820, 620);
        window.setBounds(previous.bounds);
        if (previous.maximized) window.maximize();
        previous = undefined;
    }
    return !!previous;
});
