import { contextMenu, copyAction } from "./DeskOverlays";
import { FileLabel, FileGlyph, displayTime } from "./FileLabel";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
    ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Eye, EyeOff, Search, X,
    House,
    Star,
    Download,
    FolderOpen,
    RefreshCw,
} from "lucide-react";
import type {
    DownloadFilesRequest,
    RemoteDirectoryEntry,
} from "../../electron/ipc";
import type { Device } from "../types";
import { deviceIcons } from "./DeviceCard";
import { formatSize } from "./FilePicker";
import { DirectorySuggestions, directoryNames } from "../remote-path";
import { initialTrail, initialView, leaveDirectory, selectRange, visibleEntries, type SortKey, type Trail } from "../remote-browser";
import { RemotePreview } from "./RemotePreview";
import { emptyLocations, matchedProject, useRemoteLocations } from "../remote-locations";
import { RemoteLocations } from "./RemoteLocations";
import { RemotePathBar } from "./RemotePathBar";
import { ElizabethEmptyState } from "./YorozuyaDecor";

type ReceivePanelProps = {
    active?: boolean;
    devices: Device[];
    isCheckingTargets: boolean;
    onRefreshTargets: () => void;
    onEnsureIdentity: (device: Device) => Promise<boolean>;
    onDownload: (request: DownloadFilesRequest) => Promise<boolean>;
};

function readDirectory(device: Device, path: string, identityFile?: string) {
    return window.transmit?.browseRemoteDirectory({
        targetId: device.id,
        host: device.host,
        port: device.port,
        username: device.username,
        identityFile,
        hostKeyFingerprint: device.hostKeyFingerprint,
        path,
    });
}

export function ReceivePanel({
    active = true,
    devices,
    isCheckingTargets,
    onRefreshTargets,
    onEnsureIdentity,
    onDownload,
}: ReceivePanelProps) {
    const shortcuts = useRemoteLocations();
    const table = useRef<HTMLDivElement>(null);
    const [selectedDeviceId, setSelectedDeviceId] = useState<string>();
    const [currentPath, setCurrentPath] = useState<string>();
    const [homePath, setHomePath] = useState<string>();
    const [addressError, setAddressError] = useState<string | null>(null);
    const suggestions = useRef(new DirectorySuggestions());
    const navigation = useRef(0);
    const selection = useRef(0);
    const endpoint = useRef<Device | undefined>(undefined);
    const [parentPath, setParentPath] = useState<string>();
    const [listing, setEntries] = useState<RemoteDirectoryEntry[]>([]);
    const [view, setView] = useState(initialView);
    const entries = useMemo(() => visibleEntries(listing, view), [listing, view]);
    const [searching, setSearching] = useState(false);
    const [trail, setTrail] = useState(initialTrail);
    const [dragging, drag] = useState<string>();
    const [preview, setPreview] = useState<RemoteDirectoryEntry>();
    const anchor = useRef<string | undefined>(undefined);
    const search = useRef<HTMLInputElement>(null);
    const [selectedPaths, setSelectedPaths] = useState<Set<string>>(
        () => new Set(),
    );
    const [override, setOverride] = useState<{ project: string; directory: string }>();
    const [isBrowsing, setIsBrowsing] = useState(false);
    const [isStartingDownload, setIsStartingDownload] = useState(false);
    const [resolvedIdentityFile, setResolvedIdentityFile] = useState<string>();
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [downloadMessage, setDownloadMessage] = useState<{
        text: string;
        tone: "info" | "error";
    } | null>(null);
    const selectedDevice = devices.find(
        (device) => device.id === selectedDeviceId,
    );
    const locations = selectedDevice ? shortcuts.locations.get(selectedDevice.id) ?? emptyLocations : emptyLocations;
    const project = currentPath ? matchedProject(locations, currentPath) : undefined;
    const localDirectory = project
        ? (override?.project === project.directory ? override.directory : project.directory)
        : locations.lastDirectory ?? "";
    const selectedEntries = listing.filter((entry) =>
        selectedPaths.has(entry.path),
    );
    const outsideView = selectedEntries.length - entries.filter(entry => selectedPaths.has(entry.path)).length;
    const areAllEntriesSelected =
        entries.length > 0 &&
        entries.every((entry) => selectedPaths.has(entry.path));
    const pinned = !!(selectedDevice && currentPath &&
        shortcuts.locations.get(selectedDevice.id)?.pinned.includes(currentPath));
    const starLabel = pinned ? "取消收藏当前目录" : "收藏当前目录";

    useEffect(() => {
        if (downloadMessage?.tone !== "info" || isStartingDownload) return;
        const timer = setTimeout(() => setDownloadMessage(null), 4000);
        return () => clearTimeout(timer);
    }, [downloadMessage, isStartingDownload]);

    useEffect(() => {
        const previous = endpoint.current;
        if (selectedDeviceId && (!selectedDevice || !previous ||
            selectedDevice.host !== previous.host || selectedDevice.port !== previous.port ||
            selectedDevice.username !== previous.username || selectedDevice.hostKeyFingerprint !== previous.hostKeyFingerprint ||
            selectedDevice.identityFile !== previous.identityFile)) {
            endpoint.current = undefined;
            navigation.current++;
            selection.current++;
            suggestions.current = new DirectorySuggestions();
            setParentPath(undefined);
            setHomePath(undefined);
            setErrorMessage(null);
            setAddressError(null);
            setIsBrowsing(false);
            resetBrowser();
            setSelectedDeviceId(undefined);
            setCurrentPath(undefined);
            setEntries([]);
            setSelectedPaths(new Set());
            setDownloadMessage(null);
            setResolvedIdentityFile(undefined);
        }
    }, [devices, selectedDeviceId]);

    async function loadFolders(path: string) {
        if (!selectedDevice) return [];
        return suggestions.current.load(path, async () => {
            const response = await readDirectory(selectedDevice, path, resolvedIdentityFile ?? selectedDevice.identityFile);
            if (!response?.ok) throw new Error("无法读取远端目录");
            return directoryNames(response.entries);
        });
    }

    async function browse(
        device: Device,
        remotePath = device.dest || "~",
        fromAddress = false,
        move?: keyof Trail,
    ) {
        if (isStartingDownload) return false;
        const identityFile = device.id === selectedDeviceId ? resolvedIdentityFile ?? device.identityFile : device.identityFile;
        const request = ++navigation.current;
        const fail = fromAddress ? setAddressError : setErrorMessage;
        setIsBrowsing(true);
        setErrorMessage(null);
        setAddressError(null);
        setDownloadMessage(null);
        try {
            let response = await readDirectory(device, remotePath, identityFile);
            if (request !== navigation.current) return false;
            if (response?.errorCode === "PRIVATE_KEY_PASSPHRASE_REQUIRED" && response.identityFile &&
                await onEnsureIdentity({ ...device, identityFile: response.identityFile })) {
                if (request !== navigation.current) return false;
                response = await readDirectory(device, remotePath, response.identityFile);
            }
            if (request !== navigation.current) return false;
            if (response?.identityFile) setResolvedIdentityFile(response.identityFile);
            if (!response?.ok || !response.currentPath) {
                fail(response?.message ?? "无法读取远端目录");
                return false;
            }
            suggestions.current.remember(response.currentPath, directoryNames(response.entries));
            const changingDevice = device.id !== selectedDeviceId;
            if (changingDevice || response.currentPath !== currentPath) {
                if (currentPath && !changingDevice) {
                    setTrail(leaveDirectory(trail, { path: currentPath, top: table.current?.scrollTop ?? 0 }, move));
                }
                const top = move ? trail[move][0]?.top ?? 0 : 0;
                requestAnimationFrame(() => {
                    if (table.current && request === navigation.current) table.current.scrollTop = top;
                });
                resetFilters();
                setOverride(undefined);
                setSelectedPaths(new Set());
                anchor.current = undefined;
            } else {
                const available = new Set(response.entries.map(entry => entry.path));
                setSelectedPaths(previous => new Set([...previous].filter(path => available.has(path))));
            }
            shortcuts.changeLocation(device.id, { type: "visit", path: response.currentPath });
            setHomePath(response.homePath);
            setCurrentPath(response.currentPath);
            setParentPath(response.parentPath);
            setEntries(response.entries);
            return true;
        } catch {
            if (request === navigation.current) fail("无法读取远端目录");
            return false;
        } finally {
            if (request === navigation.current) setIsBrowsing(false);
        }
    }

    async function selectDevice(device: Device, path?: string) {
        if (device.state !== "在线" || isStartingDownload) return;
        const choice = ++selection.current;
        if (!(await onEnsureIdentity(device)) || choice !== selection.current) return;
        suggestions.current = new DirectorySuggestions();
        if (device.id === selectedDeviceId) {
            await browse(device, path);
            return;
        }
        resetBrowser();
        endpoint.current = device;
        setSelectedDeviceId(device.id);
        setResolvedIdentityFile(device.identityFile);
        setCurrentPath(undefined);
        setHomePath(undefined);
        setParentPath(undefined);
        setEntries([]);
        setSelectedPaths(new Set());
        await browse(device, path);
    }

    function resetFilters() {
        setSearching(false);
        setView(previous => ({ ...previous, query: "", kind: "" }));
    }

    function resetBrowser() {
        resetFilters();
        setOverride(undefined);
        setPreview(undefined);
        setTrail(initialTrail);
        anchor.current = undefined;
    }

    function moveThroughTrail(move: keyof Trail) {
        const destination = trail[move][0];
        if (!isBrowsing && selectedDevice && destination) void browse(selectedDevice, destination.path, false, move);
    }

    function toggleEntry(entry: RemoteDirectoryEntry, range = false) {
        setDownloadMessage(null);
        const from = range ? anchor.current : undefined;
        setSelectedPaths(previous => selectRange(entries, previous, from, entry.path));
        if (!from) anchor.current = entry.path;
    }

    function openEntry(entry: RemoteDirectoryEntry, event: React.MouseEvent) {
        if (entry.type === "directory" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
            if (selectedDevice) void browse(selectedDevice, entry.path);
            return;
        }
        toggleEntry(entry, event.shiftKey);
    }

    function find() {
        setSearching(true);
        requestAnimationFrame(() => {
            search.current?.focus();
            search.current?.select();
        });
    }

    const onShortcut = useEffectEvent((event: KeyboardEvent) => {
        if (!selectedDevice || isBrowsing || isStartingDownload || event.defaultPrevented || event.isComposing ||
            document.querySelector('[aria-modal="true"], :popover-open')) return;
        const target = event.target instanceof Element ? event.target : undefined;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
            event.preventDefault();
            find();
            return;
        }
        if (target?.closest("input, select, textarea, [contenteditable=true]")) return;
        if (event.altKey && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
            moveThroughTrail(event.key === "ArrowLeft" ? "back" : "forward");
        } else if (event.key === "F5") {
            void browse(selectedDevice, currentPath);
        } else if ((event.ctrlKey || event.metaKey) && event.key === ".") {
            setView(previous => ({ ...previous, hidden: !previous.hidden }));
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
            setSelectedPaths(new Set(entries.map(entry => entry.path)));
        } else if (event.key === " " && !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey) {
            const row = target?.closest<HTMLElement>(".remote-file-row");
            if (!row && target?.closest("button")) return;
            const item = row ? entries[Number(row.dataset.index)] : selectedEntries[0];
            if (item?.type !== "file") return;
            setPreview(item);
        } else return;
        event.preventDefault();
    });
    useEffect(() => {
        const handler = (event: KeyboardEvent) => onShortcut(event);
        window.addEventListener("keydown", handler);
        return () => window.removeEventListener("keydown", handler);
    }, []);

    function sortButton(key: SortKey, title: string) {
        const active = view.order.key === key;
        const descending = active ? !view.order.descending : key !== "name";
        return <button type="button" className="sort-column" aria-pressed={active}
            title={`按${title}${descending ? "降序" : "升序"}排列`}
            onClick={() => setView({ ...view, order: { key, descending } })}>
            {title}{active && (view.order.descending ? <ArrowDown size={13} /> : <ArrowUp size={13} />)}
        </button>;
    }

    function toggleAllEntries() {
        setDownloadMessage(null);
        setSelectedPaths((currentPaths) => {
            const nextPaths = new Set(currentPaths);
            if (areAllEntriesSelected) {
                entries.forEach((entry) => nextPaths.delete(entry.path));
            } else {
                entries.forEach((entry) => nextPaths.add(entry.path));
            }
            return nextPaths;
        });
    }

    async function chooseLocalDirectory() {
        const response = await window.transmit?.pickDownloadDirectory();
        if (response?.path) {
            if (!selectedDevice) return;
            if (project) setOverride({ project: project.directory, directory: response.path });
            else shortcuts.changeLocation(selectedDevice.id, { type: "directory", directory: response.path });
            setDownloadMessage(null);
        }
    }

    async function startDownload(only?: RemoteDirectoryEntry) {
        const chosen = only ? [only] : selectedEntries;
        if (isStartingDownload || isBrowsing || !selectedDevice || !chosen.length) {
            return;
        }
        setIsStartingDownload(true);
        setDownloadMessage({
            text: "正在整理所选文件与目录",
            tone: "info",
        });
        try {
            let destination = localDirectory;
            if (!destination) {
                const picked = await window.transmit?.pickDownloadDirectory();
                if (!picked?.path) {
                    setDownloadMessage(null);
                    return;
                }
                destination = picked.path;
                shortcuts.changeLocation(selectedDevice.id, { type: "directory", directory: destination });
            }
            let identityFile =
                resolvedIdentityFile ?? selectedDevice.identityFile;
            if (
                !(await onEnsureIdentity({
                    ...selectedDevice,
                    identityFile,
                }))
            ) {
                setDownloadMessage(null);
                return;
            }
            const createPrepareRequest = (nextIdentityFile?: string) => ({
                targetId: selectedDevice.id,
                host: selectedDevice.host,
                port: selectedDevice.port,
                username: selectedDevice.username,
                identityFile: nextIdentityFile,
                hostKeyFingerprint: selectedDevice.hostKeyFingerprint,
                paths: chosen.map((entry) => entry.path),
            });
            let prepared = await window.transmit?.prepareRemoteDownload(
                createPrepareRequest(identityFile),
            );
            if (
                prepared?.errorCode ===
                    "PRIVATE_KEY_PASSPHRASE_REQUIRED" &&
                prepared.identityFile &&
                (await onEnsureIdentity({
                    ...selectedDevice,
                    identityFile: prepared.identityFile,
                }))
            ) {
                identityFile = prepared.identityFile;
                prepared = await window.transmit?.prepareRemoteDownload(
                    createPrepareRequest(identityFile),
                );
            }
            if (prepared?.identityFile) {
                identityFile = prepared.identityFile;
                setResolvedIdentityFile(prepared.identityFile);
            }
            if (!prepared?.ok) {
                setDownloadMessage({
                    text: prepared?.message ?? "无法整理远端项目",
                    tone: "error",
                });
                return;
            }

            const didStart = await onDownload({
                targetId: selectedDevice.id,
                targetName: selectedDevice.name,
                host: selectedDevice.host,
                port: selectedDevice.port,
                username: selectedDevice.username,
                identityFile,
                hostKeyFingerprint: selectedDevice.hostKeyFingerprint,
                localDirectory: destination,
                files: prepared.files,
                directories: prepared.directories,
            });
            if (!didStart) {
                setDownloadMessage({
                    text: "无法启动下载任务",
                    tone: "error",
                });
                return;
            }

            setSelectedPaths(previous => {
                if (!only) return new Set();
                const next = new Set(previous);
                next.delete(only.path);
                return next;
            });
            anchor.current = undefined;
            const folderCount = prepared.folders.length;
            const fileCount = prepared.files.length;
            const skippedText =
                prepared.skippedCount > 0
                    ? `，跳过 ${prepared.skippedCount} 项`
                    : "";
            setDownloadMessage({
                text:
                    fileCount === 0
                        ? `已开始创建 ${folderCount} 个空文件夹${skippedText}`
                        : `已加入 ${fileCount} 个文件${
                              folderCount > 0
                                  ? `（${folderCount} 个文件夹）`
                                  : ""
                          }${skippedText}`,
                tone: "info",
            });
        } catch (error) {
            console.log("准备远端下载失败", error);
            setDownloadMessage({
                text: "无法整理远端项目",
                tone: "error",
            });
        } finally {
            setIsStartingDownload(false);
        }
    }

    return (
        <div className="receive-browser" role="region" aria-label="从设备下载">
            <aside className="receive-devices" aria-label="可接收设备">
                <div className="receive-section-label-row">
                    <span className="receive-section-label">设备</span>
                    <button
                        className={isCheckingTargets ? "is-loading" : ""}
                        type="button"
                        aria-label="刷新设备状态"
                        title="刷新设备状态"
                        onClick={onRefreshTargets}
                        disabled={isCheckingTargets}
                    >
                        <RefreshCw size={13} />
                    </button>
                </div>
                <div className="receive-device-list">
                    {devices.map((device) => {
                        const Icon = deviceIcons[device.type];
                        return (
                            <button
                                className={
                                    device.id === selectedDeviceId
                                        ? "receive-device active"
                                        : "receive-device"
                                }
                                type="button"
                                key={device.id}
                                title={device.name + " · " + device.detail}
                                aria-pressed={device.id === selectedDeviceId}
                                disabled={device.state !== "在线" || isStartingDownload}
                                onClick={() => void selectDevice(device)}
                            >
                                <span>
                                    <Icon size={17} />
                                </span>
                                <div>
                                    <strong>{device.name}</strong>
                                    <small>{device.detail}</small>
                                </div>
                                <i
                                    className={
                                        device.state === "在线"
                                            ? "online"
                                            : "offline"
                                    }
                                />
                            </button>
                        );
                    })}
                    {!isCheckingTargets && devices.length === 0 && (
                        <p className="receive-no-device">暂无已保存设备</p>
                    )}
                </div>
                <RemoteLocations {...shortcuts} dragging={dragging} drag={drag} active={active} devices={devices} selected={selectedDevice}
                    current={currentPath} busy={isBrowsing || isStartingDownload}
                    open={(device, path) => {
                        if (selectedDevice) void browse(device, path);
                        else void selectDevice(device, path);
                    }} />
            </aside>

            <section className="remote-files" aria-label="远端文件">
                <div className="browser-tools" inert={isStartingDownload}>
                    <div className="remote-pathbar">
                        <button type="button" title="后退 · Alt + ←" aria-label="后退"
                            disabled={isBrowsing || !trail.back.length} onClick={() => moveThroughTrail("back")}><ArrowLeft size={16} /></button>
                        <button type="button" title="前进 · Alt + →" aria-label="前进"
                            disabled={isBrowsing || !trail.forward.length} onClick={() => moveThroughTrail("forward")}><ArrowRight size={16} /></button>
                        <button
                            type="button"
                            title="返回上一级 · Alt + ↑" aria-label="返回上一级"
                            disabled={!selectedDevice || !parentPath || isBrowsing}
                            onClick={() => {
                                if (selectedDevice && parentPath) {
                                    void browse(selectedDevice, parentPath);
                                }
                            }}
                        >
                            <ArrowUp size={16} />
                        </button>
                        <button type="button" title="主目录" aria-label="主目录"
                            disabled={!selectedDevice || isBrowsing || currentPath === homePath && !!homePath}
                            onClick={() => { if (selectedDevice) void browse(selectedDevice, homePath ?? "~"); }}>
                            <House size={16} />
                        </button>
                        {selectedDevice ? <RemotePathBar
                            key={selectedDevice.id}
                            current={currentPath}
                            home={homePath}
                            parent={parentPath}
                            busy={isBrowsing}
                            error={addressError}
                            clearError={() => setAddressError(null)}
                            cancelNavigation={() => { navigation.current++; setIsBrowsing(false); }}
                            folders={loadFolders}
                            navigate={(path, typed) => browse(selectedDevice, path, typed)}
                        /> : <span />}
                        <button type="button" title="搜索与筛选 · Ctrl / ⌘ + F" aria-label="搜索与筛选"
                            aria-expanded={searching} disabled={!currentPath || isBrowsing} onClick={() => searching ? resetFilters() : find()}>
                            <Search size={16} />
                        </button>
                        <button type="button" className="location-star" title={starLabel}
                            aria-label={starLabel} aria-pressed={pinned} disabled={!currentPath || isBrowsing}
                            onClick={() => {
                                if (selectedDevice && currentPath) {
                                    shortcuts.changeLocation(selectedDevice.id, { type: "toggle", path: currentPath });
                                }
                            }}>
                            <Star size={16} fill={pinned ? "currentColor" : "none"} />
                        </button>
                        <button
                            type="button"
                            title="刷新远端目录" aria-label="刷新远端目录"
                            disabled={!selectedDevice || isBrowsing}
                            onClick={() => {
                                if (selectedDevice) {
                                    void browse(selectedDevice, currentPath);
                                }
                            }}
                        >
                            <RefreshCw className={isBrowsing ? "history-loading-icon" : ""} size={16} />
                        </button>
                    </div>

                    {searching && <div className="browser-search">
                        <input type="search" ref={search} placeholder="搜索当前目录" aria-label="搜索当前目录"
                            onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); resetFilters(); } }}
                            value={view.query} onChange={event => setView({ ...view, query: event.target.value })} />
                        <select aria-label="文件类型" value={view.kind} onChange={event => setView({ ...view, kind: event.target.value })}>
                            <option value="">全部类型</option>
                            {["文件夹", "图片", "文档", "代码与数据", "压缩包", "其他"].map(label => <option key={label}>{label}</option>)}
                        </select>
                        <button type="button" aria-pressed={view.hidden} aria-label="显示隐藏文件" title="显示隐藏文件 · Ctrl / ⌘ + ."
                            onClick={() => setView({ ...view, hidden: !view.hidden })}>{view.hidden ? <Eye size={16} /> : <EyeOff size={16} />}</button>
                        <button type="button" title="关闭筛选" aria-label="关闭筛选" onClick={resetFilters}><X size={16} /></button>
                    </div>}
                </div>

                <div ref={table} className="remote-file-table" aria-busy={isBrowsing} inert={isStartingDownload || (isBrowsing && !!currentPath)}>
                    {isBrowsing && !currentPath && (
                        <div className="remote-files-empty">
                            <RefreshCw className="history-loading-icon" size={22} />
                            正在读取目录
                        </div>
                    )}
                    {!isBrowsing && errorMessage && (
                        <div className={currentPath ? "browse-error" : "remote-files-empty error"} role="alert">
                            {errorMessage}
                        </div>
                    )}
                    {!isBrowsing && !errorMessage && !selectedDevice && (
                        <div className="remote-files-empty">
                            <ElizabethEmptyState title="选择在线设备以浏览文件" />
                        </div>
                    )}
                    {!isBrowsing &&
                        !errorMessage &&
                        selectedDevice &&
                        entries.length === 0 && (
                            <div className="remote-files-empty">
                                <ElizabethEmptyState title={listing.length ? view.query || view.kind ? "没有匹配的项目" : "只有隐藏项目" : "当前目录为空"} />
                            </div>
                        )}
                    {entries.length > 0 && (
                        <>
                            <div className="remote-file-head">
                                <div className="name-column">
                                    <button
                                        type="button"
                                        aria-label={areAllEntriesSelected ? "取消全选" : "全选当前列表"}
                                        aria-pressed={areAllEntriesSelected || (selectedPaths.size > outsideView ? "mixed" : false)}
                                        onClick={toggleAllEntries}
                                        disabled={entries.length === 0}
                                    >
                                        <i
                                            className={
                                                areAllEntriesSelected
                                                    ? "file-check checked"
                                                    : "file-check"
                                            }
                                        />
                                    </button>
                                    {sortButton("name", "名称")}
                                    <span className="entry-count">{entries.length} 项</span>
                                </div>
                                {sortButton("size", "大小")}
                                {sortButton("modifiedAt", "修改时间")}
                            </div>
                            {entries.map((entry, index) => {
                                const isSelected = selectedPaths.has(
                                    entry.path,
                                );
                                const folder = entry.type === "directory";
                                return (
                                    <div
                                        className={
                                            isSelected
                                                ? "remote-file-row selected"
                                                : "remote-file-row"
                                        }
                                        onContextMenu={event => contextMenu(event, [
                                            folder && selectedDevice
                                                ? { label: "打开目录", run: () => void browse(selectedDevice, entry.path) }
                                                : { label: "快速预览", key: "Space", run: () => setPreview(entry) },
                                            { label: isSelected && selectedEntries.length > 1 ? `下载所选 ${selectedEntries.length} 项` : "下载",
                                                run: () => void startDownload(isSelected ? undefined : entry) },
                                            folder && !!selectedDevice && !locations.pinned.includes(entry.path) && {
                                                label: "加入常用路径", run: () => shortcuts.changeLocation(selectedDevice.id, { type: "pin", path: entry.path }) },
                                            copyAction(folder ? "复制目录名" : "复制文件名", entry.name),
                                            copyAction("复制完整路径", entry.path),
                                        ])}
                                        data-index={index}
                                        key={entry.path}
                                    >
                                        <span className="remote-file-name">
                                            <button
                                                className="remote-entry-check"
                                                aria-pressed={isSelected}
                                                type="button"
                                                aria-label={
                                                    isSelected
                                                        ? `取消选择 ${entry.name}`
                                                        : `选择 ${entry.name}`
                                                }
                                                onClick={event => toggleEntry(entry, event.shiftKey)}
                                            >
                                                <i
                                                    className={
                                                        isSelected
                                                            ? "file-check checked"
                                                            : "file-check"
                                                    }
                                                />
                                            </button>
                                            <button
                                                className="remote-entry-open"
                                                draggable={folder}
                                                onDragStart={event => {
                                                    if (!folder) return;
                                                    event.dataTransfer.setData("application/x-transmit-folder", entry.path);
                                                    event.dataTransfer.effectAllowed = "copy";
                                                    drag(entry.path);
                                                }}
                                                onDragEnd={() => drag(undefined)}
                                                data-kind={entry.type}
                                                type="button"
                                                title={
                                                    entry.type === "directory"
                                                        ? `打开 ${entry.name}`
                                                        : entry.name
                                                }
                                                onClick={event => openEntry(entry, event)}
                                            >
                                                <FileGlyph name={entry.name} folder={folder} size={17} />
                                                <strong><FileLabel name={entry.name} /></strong>
                                            </button>
                                            {entry.type === "file" && <button type="button" className="remote-preview-button"
                                                title="预览 · 空格" aria-label={`预览 ${entry.name}`} onClick={() => setPreview(entry)}>
                                                <Eye size={15} />
                                            </button>}
                                        </span>
                                        <span>
                                            {entry.type === "directory"
                                                ? "—"
                                                : formatSize(entry.size)}
                                        </span>
                                        <span title={entry.modifiedAt && new Date(entry.modifiedAt).toLocaleString("zh-CN")}>{displayTime(entry.modifiedAt)}</span>
                                    </div>
                                );
                            })}
                        </>
                    )}
                </div>

                <div className="receive-download-bar">
                    <button
                        className="download-location"
                        title={project && localDirectory === project.directory ? "项目保存位置 · 点击临时更改" : "选择本机保存位置"}
                        disabled={!selectedDevice || isStartingDownload || isBrowsing}
                        type="button"
                        onClick={() => void chooseLocalDirectory()}
                    >
                        <FolderOpen size={17} />
                        <span title={localDirectory}>
                            {project && localDirectory === project.directory && "项目 · "}{localDirectory || "选择本机保存位置"}
                        </span>
                    </button>
                    {outsideView > 0 && <button className="hidden-selection" type="button"
                        onClick={() => setSelectedPaths(new Set(entries.filter(item => selectedPaths.has(item.path)).map(item => item.path)))}>
                        另选了 {outsideView} 项未显示的文件或目录 · 移除
                    </button>}
                    {downloadMessage && <span
                        className={`download-conflict-hint ${
                            downloadMessage.tone ?? ""
                        }`}
                        role="status"
                        title={downloadMessage.text}
                    >
                        {downloadMessage.text}
                    </span>}
                    <button
                        className="start-download-button"
                        title="同名文件与文件夹自动保留副本"
                        type="button"
                        disabled={
                            isBrowsing || selectedEntries.length === 0 ||
                            isStartingDownload
                        }
                        onClick={() => void startDownload()}
                    >
                        <Download size={17} />
                        {isStartingDownload
                            ? "正在开始"
                            : `下载${selectedEntries.length > 0 ? ` ${selectedEntries.length} 项` : ""}`}
                    </button>
                </div>
            </section>
            {active && preview && selectedDevice && <RemotePreview device={selectedDevice} entry={preview}
                identityFile={resolvedIdentityFile} files={entries.filter(item => item.type === "file")}
                onChange={setPreview} onDownload={() => { setPreview(undefined); void startDownload(preview); }}
                onClose={() => {
                    setPreview(undefined);
                    const row = table.current?.querySelector<HTMLButtonElement>(
                        `[data-index="${entries.indexOf(preview)}"] .remote-entry-open`);
                    requestAnimationFrame(() => {
                        row?.scrollIntoView({ block: "nearest" });
                        row?.focus({ preventScroll: true });
                    });
                }} />}
        </div>
    );
}
