import {
    BrowserWindow, screen, globalShortcut, ipcMain, Menu, nativeImage, Tray,
    type Rectangle,
} from "electron";
import path from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { decodeLayout, fitWindow, quickHeight, type Remembered } from "./window-layout.js";
import type { QuickLayout, TaskProgress } from "./ipc.js";
import { fileURLToPath } from "node:url";
import { normalizeShortcut } from "./shortcut.js";

let layout: Remembered = { quick: {} };
let quickSize = quickHeight(0, 0, false);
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
export function attachQuickWindow(window: BrowserWindow, canQuit: () => boolean, layoutPath?: string) {
    if (layoutPath) {
        try {
            layout = decodeLayout(readFileSync(layoutPath, "utf8"));
            if (layout.full) {
                const { width, height } = layout.full;
                window.setBounds(fitWindow(screen.getDisplayMatching(layout.full).workArea, layout.full,
                    Math.max(820, width), Math.max(620, height)));
            }
        } catch { /* First launch uses the default bounds. */ }
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    function save() {
        if (!layoutPath) return;
        try {
            writeFileSync(layoutPath, JSON.stringify(layout), { mode: 0o600 });
        } catch { /* Position preferences are optional. */ }
    }
    function remember() {
        if (window.isDestroyed() || window.isMinimized() || window.isMaximized() || window.isFullScreen()) return;
        const bounds = window.getNormalBounds();
        if (previous) layout.quick[screen.getDisplayMatching(bounds).id] = bounds;
        else layout.full = bounds;
        clearTimeout(timer);
        timer = setTimeout(save, 350);
    }
    function refit() {
        if (window.isDestroyed() || window.isMaximized() || window.isFullScreen()) return;
        const bounds = window.getNormalBounds();
        const display = screen.getDisplayMatching(bounds);
        window.setBounds(fitWindow(display.workArea, bounds, bounds.width, bounds.height));
    }
    window.on("moved", remember);
    window.on("resized", remember);
    screen.on("display-removed", refit);
    screen.on("display-metrics-changed", refit);
    window.on("close", (event) => {
        if (canQuit()) return;
        event.preventDefault();
        shortcutReturn = "tray";
        tuckAway(window);
    });
    window.once("closed", () => {
        clearTimeout(timer);
        save();
        screen.off("display-removed", refit);
        screen.off("display-metrics-changed", refit);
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
        layout.full = previous.bounds;
        window.setMinimumSize(480, 296);
    }
    if (compact) {
        const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
        const saved = layout.quick[display.id];
        window.setBounds(fitWindow(display.workArea, saved, Math.max(480, saved?.width ?? 500), quickSize));
    } else if (previous) {
        if (window.isMaximized()) window.unmaximize();
        const bounds = previous.bounds;
        const maximize = previous.maximized;
        previous = undefined;
        window.setMinimumSize(820, 620);
        window.setBounds(fitWindow(screen.getDisplayMatching(bounds).workArea, bounds, bounds.width, bounds.height));
        if (maximize) window.maximize();
    }
    return !!previous;
});

ipcMain.on("window:quick-layout", (event, data: QuickLayout) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || !previous || !data || typeof data.modal !== "boolean" ||
        ![data.rows, data.extra].every(value => Number.isSafeInteger(value) && value >= 0)) return;
    quickSize = quickHeight(data.rows, data.extra, data.modal);
    if (window.isMaximized() || window.isMinimized() || window.isFullScreen()) return;
    const bounds = window.getNormalBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    const next = fitWindow(area, bounds, bounds.width, quickSize);
    if (bounds.height !== next.height || bounds.y !== next.y) window.setBounds(next);
});

ipcMain.on("window:progress", (event, data: TaskProgress) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || !data || !Number.isFinite(data.value) || data.value < 0 || data.value > 1 ||
        !["none", "normal", "paused", "indeterminate", "error"].includes(data.mode)) return;
    const value = data.mode === "none" ? -1 : data.mode === "indeterminate" ? 2 : data.value;
    window.setProgressBar(value, { mode: data.mode });
});
