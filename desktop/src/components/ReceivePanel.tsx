import { useEffect, useState } from "react";
import {
    ChevronLeft,
    Download,
    File,
    Folder,
    FolderOpen,
    HardDriveDownload,
    RefreshCw,
} from "lucide-react";
import type {
    DownloadFilesRequest,
    RemoteDirectoryEntry,
} from "../../electron/ipc";
import type { Device } from "../types";
import { formatSize } from "./FilePicker";

type ReceivePanelProps = {
    devices: Device[];
    isCheckingTargets: boolean;
    onRefreshTargets: () => void;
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
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const selectedDevice = devices.find(
        (device) => device.id === selectedDeviceId,
    );
    const selectedFiles = entries.filter(
        (entry) =>
            entry.type === "file" && selectedPaths.has(entry.path),
    );
    const currentFiles = entries.filter((entry) => entry.type === "file");
    const areAllFilesSelected =
        currentFiles.length > 0 &&
        currentFiles.every((entry) => selectedPaths.has(entry.path));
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
        }
    }, [devices, selectedDeviceId]);

    async function browse(device: Device, remotePath?: string) {
        setIsBrowsing(true);
        setErrorMessage(null);
        try {
            const response = await window.transmit?.browseRemoteDirectory({
                targetId: device.id,
                host: device.host,
                port: device.port,
                username: device.username,
                identityFile: device.identityFile,
                hostKeyFingerprint: device.hostKeyFingerprint,
                path: remotePath ?? device.dest ?? "~",
            });
            if (!response?.ok || !response.currentPath) {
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
        setSelectedDeviceId(device.id);
        setCurrentPath(undefined);
        setEntries([]);
        setSelectedPaths(new Set());
        await browse(device);
    }

    function toggleFile(entry: RemoteDirectoryEntry) {
        if (entry.type === "directory") {
            if (selectedDevice) {
                void browse(selectedDevice, entry.path);
            }
            return;
        }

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

    function toggleAllFiles() {
        setSelectedPaths((currentPaths) => {
            const nextPaths = new Set(currentPaths);
            if (areAllFilesSelected) {
                currentFiles.forEach((entry) => nextPaths.delete(entry.path));
            } else {
                currentFiles.forEach((entry) => nextPaths.add(entry.path));
            }
            return nextPaths;
        });
    }

    async function chooseLocalDirectory() {
        const response = await window.transmit?.pickDownloadDirectory();
        if (response?.path) {
            setLocalDirectory(response.path);
            setErrorMessage(null);
        }
    }

    async function startDownload() {
        if (!selectedDevice || selectedFiles.length === 0) {
            return;
        }
        if (!localDirectory) {
            setErrorMessage("请先选择本机保存位置");
            return;
        }

        setIsStartingDownload(true);
        setErrorMessage(null);
        const didStart = await onDownload({
            targetId: selectedDevice.id,
            targetName: selectedDevice.name,
            host: selectedDevice.host,
            port: selectedDevice.port,
            username: selectedDevice.username,
            identityFile: selectedDevice.identityFile,
            hostKeyFingerprint: selectedDevice.hostKeyFingerprint,
            localDirectory,
            files: selectedFiles.map((entry) => ({
                id: crypto.randomUUID(),
                name: entry.name,
                size: entry.size,
                path: entry.path,
            })),
        });
        if (didStart) {
            setSelectedPaths(new Set());
        } else {
            setErrorMessage("无法启动下载任务");
        }
        setIsStartingDownload(false);
    }

    return (
        <>
            <div className="content-header receive-header">
                <div>
                    <p className="eyebrow">接收</p>
                    <h1>从设备下载</h1>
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
                        {devices.map((device) => (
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
                                    <HardDriveDownload size={17} />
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
                        ))}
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
                                <FolderOpen size={28} />
                                选择设备后浏览远端文件
                            </div>
                        )}
                        {!isBrowsing &&
                            !errorMessage &&
                            selectedDevice &&
                            entries.length === 0 && (
                                <div className="remote-files-empty">
                                    当前目录为空
                                </div>
                            )}
                        {!isBrowsing && entries.length > 0 && (
                            <>
                                <div className="remote-file-head">
                                    <button
                                        type="button"
                                        onClick={toggleAllFiles}
                                        disabled={currentFiles.length === 0}
                                    >
                                        <i
                                            className={
                                                areAllFilesSelected
                                                    ? "file-check checked"
                                                    : "file-check"
                                            }
                                        />
                                        {areAllFilesSelected ? "取消全选" : "全选文件"}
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
                                        <button
                                            className={
                                                isSelected
                                                    ? "remote-file-row selected"
                                                    : "remote-file-row"
                                            }
                                            type="button"
                                            key={entry.path}
                                            onClick={() => toggleFile(entry)}
                                        >
                                            <span className="remote-file-name">
                                                {entry.type === "file" ? (
                                                    <i
                                                        className={
                                                            isSelected
                                                                ? "file-check checked"
                                                                : "file-check"
                                                        }
                                                    />
                                                ) : (
                                                    <EntryIcon size={18} />
                                                )}
                                                {entry.type === "file" && (
                                                    <EntryIcon size={17} />
                                                )}
                                                <strong title={entry.name}>
                                                    {entry.name}
                                                </strong>
                                            </span>
                                            <span>
                                                {entry.type === "directory"
                                                    ? "—"
                                                    : formatSize(entry.size)}
                                            </span>
                                            <span>{formatRemoteTime(entry.modifiedAt)}</span>
                                        </button>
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
                        <span className="download-conflict-hint">
                            同名文件自动保留副本
                        </span>
                        <button
                            className="start-download-button"
                            type="button"
                            disabled={
                                selectedFiles.length === 0 ||
                                !localDirectory ||
                                isStartingDownload
                            }
                            onClick={() => void startDownload()}
                        >
                            <Download size={17} />
                            {isStartingDownload
                                ? "正在开始"
                                : `下载${selectedFiles.length > 0 ? ` ${selectedFiles.length}` : ""}`}
                        </button>
                    </div>
                </section>
            </div>
        </>
    );
}
