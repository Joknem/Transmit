// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/App";
import { initialView, visibleEntries } from "../src/remote-browser";
import { matchedProject, updateLocations } from "../src/remote-locations";
import { queueTotals } from "../src/transfer-queue-model";
import type { TransferItemData } from "../src/components/TransferItem";
import type { TransferProgressEvent } from "../electron/ipc";

const picked = { name: "report.pdf", path: "/report.pdf", size: 100, id: "report" };
const inspect = vi.fn(async (): Promise<import("../electron/ipc").InspectDroppedPathsResponse> => ({
    ok: true, folders: [], directFiles: [picked], folderFiles: [], skippedCount: 0,
}));
const capture = vi.fn(async () => ({ ok: true, file: { ...picked, name: "screenshot.png" } }));
const send = vi.fn(async () => ({ ok: true, taskIds: ["report"] }));
let emit: (data: TransferProgressEvent) => void;
let root: Root;

beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
    const listen = () => () => {};
    vi.stubGlobal("transmit", {
        platform: "win32", onWindowMaximizedChange: listen, isWindowMaximized: async () => false,
        onRequestMode: listen, onShowHistory: listen, onPeerIncoming: listen, onCloud: listen,
        onHistoryChanged: listen, onDirectStatus: listen, scanDirectInbox: async () => ({ sources: [] }),
        cloud: async () => ({ phones: [], completed: 0 }), peerSettings: async () => null,
        onTransferUpdate: (fn: typeof emit) => { emit = fn; return () => {}; },
        inbox: async () => ({}), listTransferHistory: async () => [], listRecoverableTransfers: async () => ({ items: [] }),
        getSshIdentityStatus: async () => ({ ok: true, status: "ready" }),
        checkTargets: async () => ["Mac", "NAS"].map(name => ({
            id: name, name, host: name, type: "pc", state: "在线", detail: name,
        })),
        setCompact: async (value: boolean) => value, minimizeWindow: async () => {},
        inspectDroppedPaths: inspect, captureClipboard: capture, getPathForFile: (file: File) => "/" + file.name,
        sendFiles: send, taskProgress: vi.fn(), copyText: vi.fn(async () => true),
    });
    HTMLElement.prototype.scrollIntoView = vi.fn();
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<App />); });
});
afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

async function click(selector: string) {
    await act(async () => document.querySelector<HTMLElement>(selector)!.click());
}

async function key(key: string, args: KeyboardEventInit = {}) {
    await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...args }));
    });
}

it("文件粘贴复用文件夹检查，数字切换目标，确认后才传输，跨页队列保持进度", async () => {
    await click(".mode-switch");
    await key("v", { ctrlKey: true });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
        value: { files: [new File([], "report.pdf"), new File([], "folder")] },
    });
    await act(async () => { window.dispatchEvent(paste); await vi.advanceTimersByTimeAsync(150); });
    expect(inspect).toHaveBeenCalledWith({ paths: ["/report.pdf", "/folder"], reservedFolderNames: [] });
    expect(capture).not.toHaveBeenCalled();
    await key("2", { ctrlKey: true });
    expect(document.querySelector('.recipient[aria-pressed="true"]')).toBeNull();
    await key("2");
    expect(document.querySelector('.recipient[aria-pressed="true"]')?.textContent).toContain("NAS");
    expect(send).not.toHaveBeenCalled();
    await key("Enter");
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ targetId: "NAS" }));
    await act(async () => emit({ id: "report", status: "running", transferredBytes: 25, totalBytes: 100, speedBytesPerSecond: 5 } as TransferProgressEvent));
    await click(".quick-status");
    expect(document.querySelector(".global-queue")?.textContent).toContain("25%");
    await click(".queue-meter");
    expect(document.querySelector(".queue-meter")?.textContent).not.toContain("约 15 秒");
    await act(async () => { await vi.advanceTimersByTimeAsync(1900); });
    for (const page of [2, 3, 4, 1]) {
        await click(`.top-nav button:nth-child(${page})`);
        expect(document.querySelectorAll(".global-queue")).toHaveLength(1);
        expect(document.querySelector(".queue-meter")?.textContent).toContain("约 15 秒");
    }
    await act(async () => emit({ id: "report", status: "complete", totalBytes: 100, transferredBytes: 100, speedBytesPerSecond: 0 } as TransferProgressEvent));
    expect(document.querySelector(".queue-meter")?.textContent).toContain("已完成");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(document.querySelector(".global-queue")).toBeNull();
});

async function addFile() {
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [new File([], "report.pdf")] } });
    await act(async () => { window.dispatchEvent(paste); });
}

it("从右键菜单复制完整路径，清空后可撤销，四秒后过期", async () => {
    await addFile();
    const row = document.querySelector<HTMLElement>(".picked-file-row")!;
    expect(row.querySelector('[data-filetype="pdf"]')).toBeTruthy();
    expect(row.querySelector(".file-label")?.textContent).toBe("report.pdf");
    await act(async () => {
        row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(document.activeElement?.textContent).toBe("复制文件名");
    await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(document.activeElement?.textContent).toBe("复制完整路径");
    await click(".desk-menu button:nth-child(2)");
    expect(window.transmit?.copyText).toHaveBeenCalledWith("/report.pdf");
    expect(document.querySelector(".desk-menu")).toBeNull();
    await key("Escape");
    expect(document.querySelector(".picked-file-row")).toBeNull();
    await key("z", { ctrlKey: true });
    expect(document.querySelectorAll(".picked-file-row")).toHaveLength(1);
    await key("Escape");
    await click(".undo-button");
    expect(document.querySelectorAll(".picked-file-row")).toHaveLength(1);
    await key("Escape");
    await act(async () => { await vi.advanceTimersByTimeAsync(4100); });
    await key("z", { ctrlKey: true });
    expect(document.querySelector(".picked-file-row")).toBeNull();
    expect(send).not.toHaveBeenCalled();
});

it("短于 300 毫秒的任务不闪现队列或系统进度", async () => {
    await click(".recipient");
    await addFile();
    await key("Enter");
    expect(send).toHaveBeenCalled();
    await act(async () => emit({ id: "report", status: "running", totalBytes: 100, transferredBytes: 40 } as TransferProgressEvent));
    await act(async () => { await vi.advanceTimersByTimeAsync(210); });
    await act(async () => emit({ id: "report", status: "complete", totalBytes: 100, transferredBytes: 100 } as TransferProgressEvent));
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(document.querySelector(".global-queue")).toBeNull();
    for (const [progress] of vi.mocked(window.transmit!.taskProgress).mock.calls) expect(progress.mode).toBe("none");
});

it("外观记住选择，退出跟随系统后移除监听", async () => {
    const media = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal("matchMedia", () => media);
    await click(".top-nav button:nth-child(4)");
    const group = '[aria-label="外观"]';
    await click(group + " button:nth-child(3)");
    expect(document.documentElement.dataset.theme).toBe("light");
    media.matches = true;
    media.addEventListener.mock.calls[0][1]();
    expect(document.documentElement.dataset.theme).toBe("dark");
    await click(group + " button:first-child");
    expect(media.removeEventListener).toHaveBeenCalledTimes(1);
    expect(localStorage.setItem).toHaveBeenCalledWith("transmit:appearance", "light");
});

it("收藏重新排序时绑定的项目和本地保存位置不变", () => {
    const projects = [{ path: "/b", name: "论文", directory: "D:\\Reports" }];
    const initial = { projects, pinned: ["/a", "/b"], recent: ["/c"] };
    const changed = updateLocations(initial, { type: "pin", path: "/b", before: "/a" });
    expect(changed.pinned).toEqual(["/b", "/a"]);
    expect(updateLocations(changed, { type: "pin", path: "/c" })).toEqual({
        pinned: ["/b", "/a", "/c"], recent: [], projects,
    });
});

it("无 DOM 文件事件时回退到原生剪贴板，离开发送页不读取", async () => {
    await key("v", { ctrlKey: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    await click(".top-nav button:nth-child(2)");
    await key("v", { ctrlKey: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(capture).toHaveBeenCalledTimes(1);
});

it("默认隐藏临时文件，按时间和大小排序，路径配对取最近的完整祖先", () => {
    const items = ["old.png", "new.png", ".DS_Store", "~$note.doc"].map((name, i) => ({
        name, path: "/" + name, type: "file" as const, size: 4 - i, modifiedAt: "2026-01-0" + (i + 1),
    }));
    expect(visibleEntries(items, initialView)).toHaveLength(2);
    expect(visibleEntries(items, { ...initialView, hidden: true })).toHaveLength(4);
    expect(visibleEntries(items, { ...initialView, order: { key: "modifiedAt", descending: true } })[0].name).toBe("new.png");
    expect(visibleEntries(items, { ...initialView, order: { key: "size", descending: true } })[0].name).toBe("old.png");
    expect(visibleEntries(items, { ...initialView, kind: "文档" })).toHaveLength(0);
    const pinned = ["/lab", "/lab/one"];
    const locations = { pinned, recent: [], projects: pinned.map(path => ({ path, directory: path, name: path })) };
    expect(matchedProject(locations, "/lab/one/plots")?.directory).toBe("/lab/one");
    expect(matchedProject(locations, "/lab/one2")?.directory).toBe("/lab");
    expect(matchedProject(locations, "/lab2")).toBeUndefined();
});

it("总进度按字节加权，忽略取消任务，暂停时不显示误导的预计时间", () => {
    const items = [
        { id: "a", status: "complete", totalBytes: 100 },
        { id: "b", status: "running", totalBytes: 900, transferredBytes: 100, speedBytesPerSecond: 40 },
        { id: "c", status: "canceled", totalBytes: 800 },
    ] as TransferItemData[];
    expect(queueTotals(items)).toMatchObject({ percent: 20, speed: 40, eta: "20 秒", pauseIds: ["b"] });
    items[1].status = "paused";
    expect(queueTotals(items)).toMatchObject({ eta: "", pauseIds: [], speed: 0 });
});

it("粘贴文件夹先确认文件清单，弹窗内数字不能改收件设备", async () => {
    await click(".mode-switch");
    await key("1");
    inspect.mockResolvedValueOnce({
        ok: true, folders: [{ id: "g", name: "papers", path: "/papers", fileCount: 1, totalSize: 100 }],
        directFiles: [], folderFiles: [{ ...picked, folderGroupId: "g", folderName: "papers", relativePath: "papers/report.pdf" }],
        skippedCount: 0,
    });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [new File([], "papers")] } });
    await act(async () => { window.dispatchEvent(paste); });
    expect(document.querySelector(".app-dialog-confirm")).toBeTruthy();
    await key("2");
    expect(document.querySelector('.recipient[aria-pressed="true"]')?.textContent).toContain("Mac");
    await click(".app-dialog-confirm");
    expect(send).not.toHaveBeenCalled();
    await key("Enter");
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
        targetId: "Mac", files: [expect.objectContaining({ relativePath: "papers/report.pdf" })],
    }));
});
