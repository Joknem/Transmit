import { describe, expect, it, vi } from "vitest";

const { handlers, win, shortcut, emptyIcon, tray } = vi.hoisted(() => ({
    handlers: new Map<string, (event: object, value: unknown) => boolean>(),
    emptyIcon: vi.fn(() => false),
    tray: {
        setToolTip: vi.fn(), setContextMenu: vi.fn(), on: vi.fn(),
        destroy: vi.fn(), isDestroyed: vi.fn(() => false),
    },
    win: {
        on: vi.fn(), once: vi.fn(), hide: vi.fn(), minimize: vi.fn(),
        isDestroyed: vi.fn(() => false), isMinimized: vi.fn(() => false),
        isVisible: vi.fn(() => true), isFocused: vi.fn(() => true),
        restore: vi.fn(), show: vi.fn(), focus: vi.fn(),
        webContents: { send: vi.fn() },
        isFullScreen: vi.fn(() => false),
        isMaximized: vi.fn(() => false),
        getNormalBounds: vi.fn(() => ({ x: 100, y: 120, width: 960, height: 740 })),
        setMinimumSize: vi.fn(), setProgressBar: vi.fn(),
        setSize: vi.fn(),
        setBounds: vi.fn(),
        center: vi.fn(),
        unmaximize: vi.fn(),
        maximize: vi.fn(),
    },
    shortcut: { register: vi.fn((_key: string, _callback: () => void) => true), unregister: vi.fn() },
}));

vi.mock("electron", () => ({
    BrowserWindow: { fromWebContents: () => win, getAllWindows: () => [win] },
    screen: {
        getDisplayNearestPoint: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
        getCursorScreenPoint: () => ({ x: 550, y: 350 }),
        getDisplayMatching: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
        on: vi.fn(), off: vi.fn(),
    },
    globalShortcut: shortcut,
    ipcMain: { on: (key: string, callback: (event: object, value: unknown) => boolean) => handlers.set(key, callback), handle: (key: string, callback: (event: object, value: unknown) => boolean) =>
        handlers.set(key, callback) },
    Tray: class { constructor() { return tray; } },
    nativeImage: { createFromPath: () => ({ isEmpty: emptyIcon, resize: vi.fn() }) },
    Menu: { buildFromTemplate: vi.fn() },
}));

import { decodeLayout, fitWindow, quickHeight } from "../electron/window-layout";
import { attachQuickWindow, restoreWindow } from "../electron/quick-window";
import { normalizeShortcut, recordShortcut, shortcutLabel } from "../electron/shortcut";

describe("快速发送窗口", () => {
    it("按可用屏幕限制位置，快速窗口高度封顶，忽略损坏的配置", () => {
        const area = { x: -1280, y: 0, width: 1280, height: 720 };
        const saved = { x: 2300, y: 200, width: 530, height: 600 };
        expect(fitWindow(area, saved, 530, 600)).toEqual({ x: -530, y: 120, width: 530, height: 600 });
        expect(fitWindow(area, undefined, 1920, 1080)).toEqual(area);
        expect(decodeLayout("invalid")).toEqual({ quick: {} });
        expect(decodeLayout(JSON.stringify({ quick: { 1: saved, 2: { width: -1 } } }))).toEqual({ quick: { 1: saved } });
        expect(quickHeight(0, 0, false)).toBeLessThan(quickHeight(1, 0, false));
        expect(quickHeight(40, 300, false)).toBe(quickHeight(5, 64, false));
        expect(quickHeight(0, 0, true)).toBeGreaterThanOrEqual(450);
    });

    it("系统进度只接受有限范围内的值与合法状态，完成时清除", () => {
        const update = handlers.get("window:progress")!;
        update({}, { mode: "normal", value: 1.2 });
        update({}, { mode: "normal", value: NaN });
        update({}, { mode: "unknown", value: .5 });
        expect(win.setProgressBar).not.toHaveBeenCalled();
        update({}, { mode: "normal", value: .5 });
        expect(win.setProgressBar).toHaveBeenLastCalledWith(.5, { mode: "normal" });
        update({}, { mode: "none", value: 0 });
        expect(win.setProgressBar).toHaveBeenLastCalledWith(-1, { mode: "none" });
    });

    it("收起时保留托盘和快捷键，明确退出才销毁", () => {
        let quitting = false;
        attachQuickWindow(win as unknown as Parameters<typeof attachQuickWindow>[0], () => quitting);
        const close = win.on.mock.calls.find(([event]) => event === "close")![1];
        const closed = win.once.mock.calls.find(([event]) => event === "closed")![1];
        const preventDefault = vi.fn();
        expect(handlers.get("window:shortcut")!({}, "Alt+Shift+T")).toBe(true);
        close({ preventDefault });
        expect(preventDefault).toHaveBeenCalledOnce();
        expect(win.hide).toHaveBeenCalledOnce();
        expect(tray.destroy).not.toHaveBeenCalled();
        expect(shortcut.unregister).not.toHaveBeenCalled();
        const callback = vi.mocked(shortcut.register).mock.calls.at(-1)![1];
        callback();
        expect(win.show).toHaveBeenCalledOnce();
        expect(win.webContents.send).toHaveBeenCalledWith("window:request-mode", true);
        quitting = true;
        close({ preventDefault });
        expect(preventDefault).toHaveBeenCalledOnce();
        closed();
        expect(tray.destroy).toHaveBeenCalledOnce();
        expect(shortcut.unregister).toHaveBeenCalledWith("Alt+Shift+T");
        vi.clearAllMocks();
    });

    it("托盘不可用时最小化，重新打开会还原窗口并聚焦", () => {
        emptyIcon.mockReturnValueOnce(true);
        const window = win as unknown as Parameters<typeof attachQuickWindow>[0];
        attachQuickWindow(window, () => false);
        const preventDefault = vi.fn();
        win.on.mock.calls.at(-1)![1]({ preventDefault });
        expect(preventDefault).toHaveBeenCalledOnce();
        expect(win.minimize).toHaveBeenCalledOnce();
        expect(win.hide).not.toHaveBeenCalled();
        win.isMinimized.mockReturnValueOnce(true);
        restoreWindow(window);
        expect(win.restore).toHaveBeenCalledOnce();
        expect(win.focus).toHaveBeenCalledOnce();
        vi.clearAllMocks();
    });

    it.each(["托盘", "其他应用", "最小化", "完整窗口"])("从%s呼出，再按同一快捷键收回，连续两次可用", (from) => {
        attachQuickWindow(win as unknown as Parameters<typeof attachQuickWindow>[0], () => false);
        try {
            expect(handlers.get("window:shortcut")!({}, "Alt+Shift+T")).toBe(true);
            const press = shortcut.register.mock.calls.at(-1)![1];
            const compact = handlers.get("window:compact")!;
            for (let cycle = 1; cycle <= 2; cycle++) {
                win.isMinimized.mockReturnValue(from === "最小化");
                win.isVisible.mockReturnValue(from === "完整窗口" || (from === "其他应用" && cycle === 1));
                win.isFocused.mockReturnValue(from === "完整窗口");
                press();
                win.isMinimized.mockReturnValue(false);
                win.isVisible.mockReturnValue(true);
                win.isFocused.mockReturnValue(true);
                expect(win.webContents.send).toHaveBeenLastCalledWith("window:request-mode", true);
                expect(compact({}, true)).toBe(true);
                press();
                if (from === "完整窗口") {
                    expect(win.webContents.send).toHaveBeenLastCalledWith("window:request-mode", false);
                    expect(compact({}, false)).toBe(false);
                    expect(win.setBounds).toHaveBeenCalledWith(win.getNormalBounds());
                    expect(win.hide).not.toHaveBeenCalled();
                } else if (from === "最小化") {
                    expect(win.minimize).toHaveBeenCalledTimes(cycle);
                    expect(win.restore).toHaveBeenCalledTimes(cycle);
                } else {
                    expect(win.hide).toHaveBeenCalledTimes(cycle);
                }
            }
            expect(shortcut.register).toHaveBeenCalledOnce();
        } finally {
            win.once.mock.calls.at(-1)![1]();
            vi.clearAllMocks();
        }
    });

    it("重复呼出不覆盖原始尺寸和最大化状态", () => {
        const compact = handlers.get("window:compact")!;
        win.isMaximized.mockReturnValueOnce(true);
        expect(compact({}, true)).toBe(true);
        expect(compact({}, true)).toBe(true);
        expect(win.unmaximize).toHaveBeenCalledOnce();
        expect(win.setBounds).toHaveBeenLastCalledWith({ x: 710, y: 388, width: 500, height: 304 });
        expect(compact({}, false)).toBe(false);
        expect(win.setBounds).toHaveBeenCalledWith(win.getNormalBounds());
        expect(win.maximize).toHaveBeenCalledOnce();
    });

    it("全屏或无效 IPC 参数不会调整窗口", () => {
        const compact = handlers.get("window:compact")!;
        win.setBounds.mockClear();
        win.isFullScreen.mockReturnValueOnce(true);
        expect(compact({}, true)).toBe(false);
        expect(compact({}, "true")).toBe(false);
        expect(win.setBounds).not.toHaveBeenCalled();
    });

    it("支持 Mac 和 Windows 录入快捷键，同时兼容旧配置", () => {
        const event = { code: "KeyT", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false };
        expect(recordShortcut(event, false)).toBe("CommandOrControl+Alt+T");
        const mac = recordShortcut({ ...event, ctrlKey: false, metaKey: true }, true);
        expect(shortcutLabel(mac!, true)).toBe("⌘ + Option + T");
        expect(recordShortcut({ ...event, ctrlKey: false, code: "Space" }, false)).toBe("Alt+Space");
        expect(recordShortcut({ ...event, ctrlKey: false, altKey: false }, false)).toBeNull();
        expect(normalizeShortcut("Y")).toBe("CommandOrControl+Shift+Y");
        expect(normalizeShortcut("Shift+T")).toBeNull();
        expect(normalizeShortcut("Alt+Shift+F12")).toBe("Alt+Shift+F12");
        expect(normalizeShortcut("Alt+Shift+F15")).toBeNull();
        expect(normalizeShortcut("CommandOrControl+Alt+Delete")).toBeNull();
    });

    it("快捷键冲突保留原绑定，关闭时仅注销自己的组合键", () => {
        const change = handlers.get("window:shortcut")!;
        expect(change({}, "Ctrl+V")).toBe(false);
        expect(change({}, "U")).toBe(true);
        shortcut.register.mockReturnValueOnce(false);
        expect(change({}, "Y")).toBe(false);
        expect(shortcut.unregister).not.toHaveBeenCalled();
        expect(change({}, "")).toBe(true);
        expect(shortcut.unregister).toHaveBeenCalledWith("CommandOrControl+Shift+U");
    });
});
