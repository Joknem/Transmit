import { useEffect, useState } from "react";
import {
    ChevronLeft,
    Download,
    File,
    Folder,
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
import { ElizabethEmptyState } from "./YorozuyaDecor";

type ReceivePanelProps = {
    devices: Device[];
    isCheckingTargets: boolean;
    onRefreshTargets: () => void;
    onEnsureIdentity: (device: Device) => Promise<boolean>;
    onDownload: (request: DownloadFilesRequest) => Promise<boolean>;
};

function formatRemoteTime(value?: string) {
    if (!value) {
        return "—";
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return "—";
    }
    return new Intl.DateTimeFormat("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
    }).format(date);
}

function getRemoteBreadcrumbs(currentPath?: string) {
    if (!currentPath) {
        return [];
    }
    const segments = currentPath.split("/").filter(Boolean);
    return segments.map((segment, index) => ({
        label: segment,
        path: `/${segments.slice(0, index + 1).join("/")}`,
    }));
}

export function ReceivePanel({
    devices,
    isCheckingTargets,
    onRefreshTargets,
    onEnsureIdentity,
    onDownload,
}: ReceivePanelProps) {
    const [selectedDeviceId, setSelectedDeviceId] = useState<string>();
    const [currentPath, setCurrentPath] = useState<string>();
    const [parentPath, setParentPath] = useState<string>();
    const [entries, setEntries] = useState<RemoteDirectoryEntry[]>([]);
    const [selectedPaths, setSelectedPaths] = useState<Set<string>>(
        () => new Set(),
    );
    const [localDirectory, setLocalDirectory] = useState("");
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
    const selectedEntries = entries.filter((entry) =>
        selectedPaths.has(entry.path),
    );
    const areAllEntriesSelected =
        entries.length > 0 &&
        entries.every((entry) => selectedPaths.has(entry.path));
    const breadcrumbs = getRemoteBreadcrumbs(currentPath);

    useEffect(() => {
        if (
            selectedDeviceId &&
            !devices.some((device) => device.id === selectedDeviceId)
        ) {
            setSelectedDeviceId(undefined);
            setCurrentPath(undefined);
            setEntries([]);
            setSelectedPaths(new Set());
            setDownloadMessage(null);
            setResolvedIdentityFile(undefined);
        }
    }, [devices, selectedDeviceId]);

    async function browse(
        device: Device,
        remotePath?: string,
        identityFile = resolvedIdentityFile ?? device.identityFile,
        allowIdentityRetry = true,
    ) {
        setIsBrowsing(true);
        setErrorMessage(null);
        setDownloadMessage(null);
        try {
            const response = await window.transmit?.browseRemoteDirectory({
                targetId: device.id,
                host: device.host,
                port: device.port,
                username: device.username,
                identityFile,
                hostKeyFingerprint: device.hostKeyFingerprint,
                path: remotePath ?? device.dest ?? "~",
            });
            if (response?.identityFile) {
                setResolvedIdentityFile(response.identityFile);
            }
            if (!response?.ok || !response.currentPath) {
                if (
                    allowIdentityRetry &&
                    response?.errorCode ===
                        "PRIVATE_KEY_PASSPHRASE_REQUIRED" &&
                    response.identityFile &&
                    (await onEnsureIdentity({
                        ...device,
                        identityFile: response.identityFile,
                    }))
                ) {
                    await browse(
                        device,
                        remotePath,
                        response.identityFile,
                        false,
                    );
                    return;
                }
                setEntries([]);
                setErrorMessage(response?.message ?? "无法读取远端目录");
                return;
            }

            setCurrentPath(response.currentPath);
            setParentPath(response.parentPath);
            setEntries(response.entries);
            setSelectedPaths(new Set());
        } catch (error) {
            console.log("读取远端目录失败", error);
            setEntries([]);
            setErrorMessage("无法读取远端目录");
        } finally {
            setIsBrowsing(false);
        }
    }

    async function selectDevice(device: Device) {
        if (device.state !== "在线") {
            return;
        }
        if (!(await onEnsureIdentity(device))) {
            return;
        }
        setSelectedDeviceId(device.id);
        setResolvedIdentityFile(device.identityFile);
        setCurrentPath(undefined);
        setEntries([]);
        setSelectedPaths(new Set());
        await browse(device);
    }

    function toggleEntry(entry: RemoteDirectoryEntry) {
        setDownloadMessage(null);
        setSelectedPaths((currentPaths) => {
            const nextPaths = new Set(currentPaths);
            if (nextPaths.has(entry.path)) {
                nextPaths.delete(entry.path);
            } else {
                nextPaths.add(entry.path);
            }
            return nextPaths;
        });
    }

    function openEntry(entry: RemoteDirectoryEntry) {
        if (entry.type === "directory") {
            if (selectedDevice) {
                void browse(selectedDevice, entry.path);
            }
            return;
        }
        toggleEntry(entry);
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
            setLocalDirectory(response.path);
            setDownloadMessage(null);
        }
    }

    async function startDownload() {
        if (!selectedDevice || selectedEntries.length === 0) {
            return;
        }
        if (!localDirectory) {
            setDownloadMessage({
                text: "请先选择本机保存位置",
                tone: "error",
            });
            return;
        }

        setIsStartingDownload(true);
        setDownloadMessage({
            text: "正在整理所选文件与目录",
            tone: "info",
        });
        try {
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
                paths: selectedEntries.map((entry) => entry.path),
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
                localDirectory,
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

            setSelectedPaths(new Set());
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
        <>
            <div className="content-header receive-header">
                <div>
                    <h1 className="page-title">从设备下载</h1>
                </div>
            </div>

            <div className="receive-browser">
                <aside className="receive-devices" aria-label="可接收设备">
                    <div className="receive-section-label-row">
                        <span className="receive-section-label">选择设备</span>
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
                                    disabled={device.state !== "在线"}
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
                </aside>

                <section className="remote-files" aria-label="远端文件">
                    <div className="remote-pathbar">
                        <button
                            type="button"
                            aria-label="返回上一级"
                            disabled={!selectedDevice || !parentPath || isBrowsing}
                            onClick={() => {
                                if (selectedDevice && parentPath) {
                                    void browse(selectedDevice, parentPath);
                                }
                            }}
                        >
                            <ChevronLeft size={18} />
                        </button>
                        <div
                            className="remote-breadcrumbs"
                            title={currentPath}
                        >
                            {breadcrumbs.length === 0 && (
                                <span>请选择一台在线设备</span>
                            )}
                            {breadcrumbs.map((breadcrumb, index) => (
                                <span key={breadcrumb.path}>
                                    {index > 0 && <i>/</i>}
                                    <button
                                        type="button"
                                        disabled={isBrowsing}
                                        onClick={() => {
                                            if (selectedDevice) {
                                                void browse(
                                                    selectedDevice,
                                                    breadcrumb.path,
                                                );
                                            }
                                        }}
                                    >
                                        {breadcrumb.label}
                                    </button>
                                </span>
                            ))}
                        </div>
                        <button
                            type="button"
                            aria-label="刷新远端目录"
                            disabled={!selectedDevice || isBrowsing}
                            onClick={() => {
                                if (selectedDevice) {
                                    void browse(selectedDevice, currentPath);
                                }
                            }}
                        >
                            <RefreshCw size={16} />
                        </button>
                    </div>

                    <div className="remote-file-table">
                        {isBrowsing && (
                            <div className="remote-files-empty">
                                <RefreshCw className="history-loading-icon" size={22} />
                                正在读取目录
                            </div>
                        )}
                        {!isBrowsing && errorMessage && (
                            <div className="remote-files-empty error">
                                {errorMessage}
                            </div>
                        )}
                        {!isBrowsing && !errorMessage && !selectedDevice && (
                            <div className="remote-files-empty">
                                <ElizabethEmptyState
                                    title="选择设备后浏览远端文件"
                                    detail="选好委托对象，再看看有什么能带走"
                                />
                            </div>
                        )}
                        {!isBrowsing &&
                            !errorMessage &&
                            selectedDevice &&
                            entries.length === 0 && (
                                <div className="remote-files-empty">
                                    <ElizabethEmptyState
                                        title="当前目录为空"
                                        detail="伊丽莎白也没有找到文件"
                                    />
                                </div>
                            )}
                        {!isBrowsing && entries.length > 0 && (
                            <>
                                <div className="remote-file-head">
                                    <button
                                        type="button"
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
                                        {areAllEntriesSelected ? "取消全选" : "全选项目"}
                                    </button>
                                    <span>大小</span>
                                    <span>修改时间</span>
                                </div>
                                {entries.map((entry) => {
                                    const isSelected = selectedPaths.has(
                                        entry.path,
                                    );
                                    const EntryIcon =
                                        entry.type === "directory" ? Folder : File;
                                    return (
                                        <div
                                            className={
                                                isSelected
                                                    ? "remote-file-row selected"
                                                    : "remote-file-row"
                                            }
                                            key={entry.path}
                                        >
                                            <span className="remote-file-name">
                                                <button
                                                    className="remote-entry-check"
                                                    type="button"
                                                    aria-label={
                                                        isSelected
                                                            ? `取消选择 ${entry.name}`
                                                            : `选择 ${entry.name}`
                                                    }
                                                    onClick={() => toggleEntry(entry)}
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
                                                    type="button"
                                                    title={
                                                        entry.type === "directory"
                                                            ? `打开 ${entry.name}`
                                                            : entry.name
                                                    }
                                                    onClick={() => openEntry(entry)}
                                                >
                                                    <EntryIcon size={17} />
                                                    <strong>{entry.name}</strong>
                                                </button>
                                            </span>
                                            <span>
                                                {entry.type === "directory"
                                                    ? "—"
                                                    : formatSize(entry.size)}
                                            </span>
                                            <span>{formatRemoteTime(entry.modifiedAt)}</span>
                                        </div>
                                    );
                                })}
                            </>
                        )}
                    </div>

                    <div className="receive-download-bar">
                        <button
                            className="download-location"
                            type="button"
                            onClick={() => void chooseLocalDirectory()}
                        >
                            <FolderOpen size={17} />
                            <span title={localDirectory}>
                                {localDirectory || "选择本机保存位置"}
                            </span>
                        </button>
                        <span
                            className={`download-conflict-hint ${
                                downloadMessage?.tone ?? ""
                            }`}
                            title={downloadMessage?.text}
                        >
                            {downloadMessage?.text ?? "同名文件与文件夹自动保留副本"}
                        </span>
                        <button
                            className="start-download-button"
                            type="button"
                            disabled={
                                selectedEntries.length === 0 ||
                                !localDirectory ||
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
            </div>
        </>
    );
}
