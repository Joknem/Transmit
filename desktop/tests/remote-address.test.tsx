// @vitest-environment jsdom
import { act, Activity } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BrowseRemoteDirectoryRequest, BrowseRemoteDirectoryResponse } from "../electron/ipc";
import { emptyLocations, readLocations, updateLocations } from "../src/remote-locations";
import { ReceivePanel } from "../src/components/ReceivePanel";
import { DirectorySuggestions, completionParts, matchingFolders, resolveAddress } from "../src/remote-path";
import type { Device } from "../src/types";

const home = "/Users/test";
const inbox = home + "/inbox";
const mac: Device = {
    id: "mac", type: "pc", name: "Mac", host: "mac.local", detail: "mac.local", state: "在线", source: "manual",
    accent: "blue", dest: inbox,
};
const nas = { ...mac, id: "nas", name: "NAS", host: "nas.local" };
const listing = (path: string, names: string[]): BrowseRemoteDirectoryResponse => ({
    ok: true, currentPath: path, homePath: home, parentPath: home,
    entries: names.map(name => ({
        name, type: name.endsWith(".txt") ? "file" : "directory", size: 0, path: path + "/" + name,
    })),
});
const read = vi.fn(async ({ path }: BrowseRemoteDirectoryRequest): Promise<BrowseRemoteDirectoryResponse> => {
    if (path === inbox) return listing(path, ["docs", "photos", "photos 2", "document.txt"]);
    if (path === home) return listing(path, ["Documents", "Desktop", "inbox"]);
    if (path === home + "/Documents") return listing(path, ["论文 草稿"]);
    if (path === home + "/Documents/论文 草稿") return listing(path, []);
    return { ok: false, message: "远端目录不存在", entries: [] };
});

let root: Root;
const input = () => document.querySelector<HTMLInputElement>('[role="combobox"]')!;
async function click(selector: string) {
    await act(async () => document.querySelector<HTMLElement>(selector)!.click());
}
async function type(text: string) {
    await act(async () => {
        const field = input();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
        field.dispatchEvent(new Event("input", { bubbles: true }));
    });
}
async function key(key: string, options: KeyboardEventInit = {}) {
    await act(async () => {
        (input() ?? window).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
    });
}
async function tick() {
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
}

function browser(visible = true) {
    return <Activity mode={visible ? "visible" : "hidden"}>
        <ReceivePanel devices={[mac, nas]} active={visible} isCheckingTargets={false} onRefreshTargets={vi.fn()}
            onDownload={async () => true} onEnsureIdentity={async () => true} />
    </Activity>;
}
async function mountBrowser() {
    const container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    await act(async () => {
        root.render(browser());
    });
}

beforeEach(async () => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
        getItem: (key: string) => saved.get(key) ?? null,
        setItem: (key: string, value: string) => saved.set(key, value),
    });
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("transmit", { browseRemoteDirectory: read, platform: "win32" });
    HTMLElement.prototype.scrollIntoView = vi.fn();
    await mountBrowser();
    await click(".receive-device");
});

afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

it("Ctrl+L 全选，输入主目录简写，等待远端响应时按 Tab 也能逐级补全", async () => {
    await key("l", { ctrlKey: true });
    expect(input().value).toBe(inbox);
    expect(input().selectionEnd).toBe(inbox.length);
    await type("~/Doc");
    await key("Tab");
    await tick();
    expect(input().value).toBe("~/Documents/");
    await type("~/Documents/论");
    await tick();
    await key("Tab");
    expect(input().value).toBe("~/Documents/论文 草稿/");
    await key("Enter");
    expect(input()).toBeNull();
    expect(read.mock.lastCall![0].path).toBe(home + "/Documents/论文 草稿");
    await key("ArrowUp", { altKey: true });
    expect(read.mock.lastCall![0].path).toBe(home);
});

it("仅显示目录，在当前目录内循环补全不重复请求，Esc 放弃", async () => {
    await click(".edit-address");
    await type("do");
    await tick();
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
    await type("ph");
    await key("Tab");
    expect(input().value).toBe("photos/");
    await key("Tab");
    expect(input().value).toBe("photos 2/");
    await key("Tab", { shiftKey: true });
    expect(input().value).toBe("photos/");
    await key("Escape");
    expect(input()).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
});

it("上下键选目录，失败保留输入、列表和选中项，之后可修正并跳转", async () => {
    await click(".remote-entry-check");
    await click(".edit-address");
    await type("../missing");
    await key("Enter");
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(input().value).toBe("../missing");
    expect(document.querySelector(".remote-entry-check")?.getAttribute("aria-pressed")).toBe("true");
    await type("../D");
    await tick();
    await key("ArrowDown");
    await key("ArrowDown");
    await key("ArrowUp");
    await key("Enter");
    expect(read.mock.lastCall![0].path).toBe(home + "/Documents");
    expect(input()).toBeNull();
});

it("切换上级时返回太慢，Esc 可立即取消，晚到的结果不会替换当前列表", async () => {
    let resolve!: (response: BrowseRemoteDirectoryResponse) => void;
    read.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    await click(".edit-address");
    await type("..");
    await key("Enter");
    await key("Escape");
    expect(input()).toBeNull();
    await act(async () => { resolve(listing(home, ["迟到的结果"])); });
    expect(document.body.textContent).toContain("document.txt");
    expect(document.body.textContent).not.toContain("迟到的结果");
});

it("粘贴带引号的 Windows 路径并跳转", async () => {
    await click(".edit-address");
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => '"C:\\Users\\New folder"' } });
    await act(async () => { input().dispatchEvent(paste); });
    await key("Enter");
    expect(read.mock.lastCall![0].path).toBe("/C:/Users/New folder");
});

it("切换设备后忽略旧请求，并保留新设备的面包屑导航", async () => {
    let resolve!: (response: BrowseRemoteDirectoryResponse) => void;
    read.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    await click(".edit-address");
    await type("/older");
    await key("Enter");
    await click(".receive-device:last-child");
    await act(async () => { resolve(listing("/older", ["迟到的结果"])); });
    expect(document.body.textContent).not.toContain("迟到的结果");
    expect(readLocations().get("mac")?.recent).toEqual([inbox]);
    await click(".remote-breadcrumbs span:nth-child(2) button");
    expect(read.mock.lastCall![0]).toMatchObject({ targetId: "nas", path: home });
});

it("兼容盘符、反斜杠、中文、隐藏目录、组合字符及根目录边界", () => {
    expect(resolveAddress("C:\\Users\\test\\文档", inbox)).toBe("/C:/Users/test/文档");
    expect(resolveAddress("../../../../", inbox)).toBe("/");
    expect(resolveAddress("~/./资料/../备份", inbox, home)).toBe(home + "/备份");
    expect(completionParts("../项目/子", inbox, home)).toMatchObject({ parent: home + "/项目", partial: "子" });
    expect(matchingFolders([".hidden", "cafe\u0301"], "")).toEqual(["cafe\u0301"]);
    expect(matchingFolders([".hidden"], ".h")).toEqual([".hidden"]);
    expect(matchingFolders(["cafe\u0301"], "CAFÉ")).toEqual(["cafe\u0301"]);
});

it("补全请求合并、缓存到期和主动刷新覆盖旧结果", async () => {
    const cache = new DirectorySuggestions();
    const load = vi.fn(async () => ["old"]);
    const a = cache.load(home, load);
    expect(cache.load(home, load)).toBe(a);
    cache.remember(home, ["new"]);
    await a;
    expect(await cache.load(home, load)).toEqual(["new"]);
    vi.advanceTimersByTime(31_000);
    expect(await cache.load(home, load)).toEqual(["old"]);
    expect(load).toHaveBeenCalledTimes(2);
});

it("项目目录可收藏、跨页面直达，清空最近访问保留收藏，设备间独立", async () => {
    await click('[aria-label="主目录"]');
    await click('[title="打开 Documents"]');
    await click(".location-star");
    expect(document.querySelector(".location-star")?.getAttribute("aria-pressed")).toBe("true");
    expect(readLocations().get("mac")).toEqual({ pinned: [home + "/Documents"], recent: [home, inbox] });
    await click(".receive-device:last-child");
    expect(document.querySelector(".locations-pinned .location-item")).toBeNull();
    await click(".location-star");
    await act(async () => root.unmount());
    read.mockClear();
    await mountBrowser();
    expect(read).not.toHaveBeenCalled();
    await click(".locations-pinned .location-link");
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.lastCall![0]).toMatchObject({ targetId: "mac", path: home + "/Documents" });
    await click(".locations-recent .location-link");
    expect(read.mock.lastCall![0].path).toBe(home);
    await click('[aria-label="清空此设备的最近访问"]');
    expect(document.querySelector(".location-group.locations-recent")).toBeNull();
    expect(readLocations().get("mac")?.pinned).toEqual([home + "/Documents"]);
    await click(".remove-location");
    expect(readLocations().get("mac")?.pinned).toEqual([]);
    expect(readLocations().get("nas")?.pinned).toEqual([inbox]);
});

it("补全、失败的跳转不写入最近访问，失效的收藏仍可移除", async () => {
    await click(".edit-address");
    await type("~/Documents/论");
    await tick();
    await type("/missing");
    await key("Enter");
    await key("Escape");
    expect(readLocations().get("mac")?.recent).toEqual([inbox]);
    await click(".add-location");
    await click('[aria-label="主目录"]');
    await click(".remote-entry-check");
    read.mockResolvedValueOnce({ ok: false, message: "目录已移动", entries: [] });
    await click(".locations-pinned .location-link");
    expect(document.querySelector(".browse-error")?.textContent).toBe("目录已移动");
    expect(document.querySelector(".remote-entry-check")?.getAttribute("aria-pressed")).toBe("true");
    expect(readLocations().get("mac")?.recent).toEqual([home]);
    await click(".remove-location");
    expect(readLocations().get("mac")?.pinned).toEqual([]);
});

it("深层路径仅显示末两级，折叠的上级目录可直接跳转", async () => {
    await click(".edit-address");
    await type("~/Documents/论文 草稿");
    await key("Enter");
    expect(document.querySelector(".remote-breadcrumbs")?.textContent).toBe("/Documents/论文 草稿");
    await click('.ancestor-menu button[title="/Users/test"]');
    expect(read.mock.lastCall![0].path).toBe(home);
    expect(document.querySelector(".ancestor-trigger")).toBeNull();
});

it("最近访问去重、按访问时间排序、最多八个，兼容根目录与损坏的本地偏好", () => {
    let list = emptyLocations;
    for (let i = 0; i < 10; i++) list = updateLocations(list, { type: "visit", path: "/" + i });
    list = updateLocations(list, { type: "visit", path: "/5" });
    expect(list.recent).toEqual(["/5", "/9", "/8", "/7", "/6", "/4", "/3", "/2"]);
    expect(updateLocations(list, { type: "toggle", path: "/" }).pinned).toEqual(["/"]);
    localStorage.setItem("transmit:remote-locations:v1", "{");
    expect(readLocations().size).toBe(0);
});

it("项目别名与配对目录持久保存，子目录继承，设备间不共用", async () => {
    vi.stubGlobal("transmit", { ...window.transmit, pickDownloadDirectory: async () => ({ path: "D:\\Papers" }) });
    await click(".download-location");
    await click('[aria-label="主目录"]');
    await click('[title="打开 Documents"]');
    await click(".location-star");
    await click(".edit-location");
    vi.stubGlobal("transmit", { ...window.transmit, pickDownloadDirectory: async () => ({ path: "D:\\Project" }) });
    const name = document.querySelector(".project-editor input")!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "第二篇");
        name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(".project-destination button");
    await click('.project-editor [type="submit"]');
    await click('[title="打开 论文 草稿"]');
    expect(document.querySelector(".download-location")?.textContent).toContain("D:\\Project");
    await click('[aria-label="主目录"]');
    expect(document.querySelector(".download-location")?.textContent).toContain("D:\\Papers");
    await click(".receive-device:last-child");
    expect(document.querySelector(".download-location")?.textContent).toContain("选择本机");
    await act(async () => root.unmount());
    await mountBrowser();
    expect(document.querySelector(".locations-pinned .location-link")?.textContent).toContain("第二篇");
    await click(".locations-pinned .location-link");
    expect(document.querySelector(".download-location")?.textContent).toContain("D:\\Project");
});

it("后退前进、切换页面、刷新时保留有效勾选，失败不会污染浏览历史", async () => {
    await click('[aria-label="主目录"]');
    await key("ArrowLeft", { altKey: true });
    expect(read.mock.lastCall![0].path).toBe(inbox);
    await click('[aria-label="前进"]');
    await click('[title="打开 Desktop"]');
    expect(document.querySelector(".browse-error")).toBeTruthy();
    await click('[aria-label="后退"]');
    expect(read.mock.lastCall![0].path).toBe(inbox);
    await click(".remote-entry-check");
    await act(async () => root.render(browser(false)));
    await key("F5");
    const requests = read.mock.calls.length;
    await act(async () => root.render(browser()));
    expect(read).toHaveBeenCalledTimes(requests);
    await key("F5");
    expect(read).toHaveBeenCalledTimes(requests + 1);
    expect(document.querySelector(".remote-entry-check")?.getAttribute("aria-pressed")).toBe("true");
});

it("搜索只筛选当前目录，Shift 连选及全选不会误选筛选外项目", async () => {
    await click(".remote-entry-check");
    await act(async () => document.querySelectorAll(".remote-entry-open")[2].dispatchEvent(
        new MouseEvent("click", { shiftKey: true, bubbles: true })));
    expect(document.querySelectorAll(".remote-file-row.selected")).toHaveLength(3);
    await key("f", { ctrlKey: true });
    const field = document.querySelector(".browser-search input")!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "TXT");
        field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.querySelectorAll(".remote-file-row")).toHaveLength(1);
    await click(".hidden-selection");
    await click('[aria-label="全选当前列表"]');
    await click('[aria-label="关闭筛选"]');
    expect(document.querySelectorAll(".remote-file-row.selected")).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(1);
});

it("左右键浏览连续文件，下载当前项不清空其他勾选", async () => {
    const previewRemoteFile = vi.fn(async () => ({
        ok: true, mime: "text/plain", bytes: new TextEncoder().encode("文本"), truncated: false,
    }));
    const prepareRemoteDownload = vi.fn(async () => ({ ok: true, files: [{}], directories: [], skippedCount: 0 }));
    vi.stubGlobal("transmit", {
        ...window.transmit, previewRemoteFile, prepareRemoteDownload,
        pickDownloadDirectory: async () => ({ path: "D:\\Reports" }),
    });
    read.mockResolvedValueOnce(listing(inbox, ["a.txt", "b.txt"]));
    await key("F5");
    await click('[aria-label="选择 a.txt"]');
    await key(" ");
    await act(async () => {
        document.querySelector(".remote-preview")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(previewRemoteFile).toHaveBeenLastCalledWith(expect.objectContaining({ path: inbox + "/b.txt" }));
    expect(document.querySelector(".preview-controls")?.textContent).toContain("2 / 2");
    await click(".preview-download");
    expect(prepareRemoteDownload).toHaveBeenCalledWith(expect.objectContaining({ paths: [inbox + "/b.txt"] }));
    expect(document.querySelector(".remote-file-row.selected")?.textContent).toContain("a.txt");
});

it("空格打开远端文本预览，关闭后保持原勾选", async () => {
    const previewRemoteFile = vi.fn(async () => ({
        ok: true, mime: "text/plain", bytes: new TextEncoder().encode("文本示例"), truncated: false,
    }));
    vi.stubGlobal("transmit", { ...window.transmit, previewRemoteFile });
    await click('[aria-label="选择 document.txt"]');
    await key(" ");
    expect(document.querySelector(".preview-body")?.textContent).toContain("文本示例");
    expect(previewRemoteFile).toHaveBeenCalledTimes(1);
    await click('[aria-label="关闭预览"]');
    expect(document.querySelectorAll(".remote-file-row.selected")).toHaveLength(1);
});
