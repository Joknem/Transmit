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
        setMinimumSize: vi.fn(),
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
    globalShortcut: shortcut,
    ipcMain: { handle: (key: string, callback: (event: object, value: unknown) => boolean) =>
        handlers.set(key, callback) },
    Tray: class { constructor() { return tray; } },
    nativeImage: { createFromPath: () => ({ isEmpty: emptyIcon, resize: vi.fn() }) },
    Menu: { buildFromTemplate: vi.fn() },
}));

import { attachQuickWindow, restoreWindow } from "../electron/quick-window";
import { normalizeShortcut, recordShortcut, shortcutLabel } from "../electron/shortcut";

describe("快速发送窗口", () => {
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
        expect(win.setSize).toHaveBeenCalledOnce();
        expect(compact({}, false)).toBe(false);
        expect(win.setBounds).toHaveBeenCalledWith(win.getNormalBounds());
        expect(win.maximize).toHaveBeenCalledOnce();
    });

    it("全屏或无效 IPC 参数不会调整窗口", () => {
        const compact = handlers.get("window:compact")!;
        win.setSize.mockClear();
        win.isFullScreen.mockReturnValueOnce(true);
        expect(compact({}, true)).toBe(false);
        expect(compact({}, "true")).toBe(false);
        expect(win.setSize).not.toHaveBeenCalled();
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
