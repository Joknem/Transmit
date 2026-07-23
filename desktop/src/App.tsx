import { useEffect, useRef, useState } from "react";
import {
    ChevronDown,
    FileText,
    Import,
    Plus,
    RefreshCw,
    Send,
} from "lucide-react";
import { DeviceCard } from "./components/DeviceCard";
import { HistoryPanel } from "./components/HistoryPanel";
import { ReceivePanel } from "./components/ReceivePanel";
import { Sidebar, type AppSection } from "./components/Sidebar";
import { SshImportPanel } from "./components/SshImportPanel";
import type { TransferItemData } from "./components/TransferItem";
import { TransferQueuePanel } from "./components/TransferQueuePanel";
import { FilePickerArea, formatSize } from "./components/FilePicker";
import {
    TargetConfigPanel,
    type TargetConfigMode,
} from "./components/TargetConfigPanel";
import type { Device, PickedFile } from "./types";
import type {
    CreateTargetRequest,
    DownloadFilesRequest,
    SendFilesRequest,
    TransferHistoryItem,
    TransferProgressEvent,
} from "../electron/ipc";

type TransferQueueState = {
    items: TransferItemData[];
};

type TargetPanelState =
    | { mode: "create" }
    | { mode: Exclude<TargetConfigMode, "create">; device: Device };

function removeTransferFromQueue(
    queue: TransferQueueState,
    transferId: string,
): TransferQueueState {
    const hasTransfer = queue.items.some(
        (transfer) => transfer.id === transferId,
    );

    if (!hasTransfer) {
        return queue;
    }

    return {
        items: queue.items.filter((transfer) => transfer.id !== transferId),
    };
}

function getTransferSpeedText(update: TransferProgressEvent) {
    if (update.status === "waiting") {
        return "等待中";
    }

    if (update.status === "paused") {
        return "已暂停";
    }

    if (update.status === "failed") {
        return "失败";
    }

    if (update.status === "canceled") {
        return "已取消";
    }

    if (update.status === "complete") {
        return "完成";
    }

    return `${formatSize(update.speedBytesPerSecond)}/s`;
}

function applyTransferUpdate(
    transfer: TransferItemData,
    update: TransferProgressEvent,
): TransferItemData {
    return {
        ...transfer,
        totalBytes: update.totalBytes,
        transferredBytes: update.transferredBytes,
        speedBytesPerSecond: update.speedBytesPerSecond,
        progress:
            update.totalBytes === 0
                ? update.status === "complete"
                    ? 100
                    : 0
                : Math.min(
                      100,
                      Math.max(
                          0,
                          Math.round(
                              (update.transferredBytes /
                                  update.totalBytes) *
                                  100,
                          ),
                      ),
                  ),
        speed: getTransferSpeedText(update),
        status: update.status,
        errorMessage: update.errorMessage,
    };
}

function upsertTransfer(
    transfers: TransferItemData[],
    nextTransfer: TransferItemData,
) {
    const existingIndex = transfers.findIndex(
        (transfer) => transfer.id === nextTransfer.id,
    );

    if (existingIndex === -1) {
        return [...transfers, nextTransfer];
    }

    return transfers.map((transfer) =>
        transfer.id === nextTransfer.id ? nextTransfer : transfer,
    );
}

function App() {
    const [activeSection, setActiveSection] = useState<AppSection>("send");
    const [devices, setDevices] = useState<Device[]>([]);
    const [historyEntries, setHistoryEntries] = useState<
        TransferHistoryItem[]
    >([]);
    const [isLoadingHistory, setIsLoadingHistory] = useState(false);
    const [historyError, setHistoryError] = useState<string | null>(null);
    const [showAddTargetMenu, setShowAddTargetMenu] = useState(false);
    const [showQueue, setShowQueue] = useState(false);
    const [pickedFiles, setPickedFiles] = useState<PickedFile[]>([]);
    const [isInspectingDroppedPaths, setIsInspectingDroppedPaths] =
        useState(false);
    const [transferQueue, setTransferQueue] = useState<TransferQueueState>({
        items: [],
    });
    const [showCompletedTransfers, setShowCompletedTransfers] = useState(false);
    const [completedTransfers, setCompletedTransfers] = useState<
        TransferItemData[]
    >([]);
    const knownTransferIdsRef = useRef(new Set<string>());
    const removedTransferIdsRef = useRef(new Set<string>());
    const completedTransferIdsRef = useRef(new Set<string>());
    const transferSnapshotsRef = useRef(new Map<string, TransferItemData>());
    const [isDraggingFiles, setIsDraggingFiles] = useState(false);
    const [dragOverDeviceId, setDragOverDeviceId] = useState<string | null>(null);
    const [isCheckingTargets, setIsCheckingTargets] = useState(true);
    const [targetPanel, setTargetPanel] = useState<TargetPanelState | null>(null);
    const [isSavingTarget, setIsSavingTarget] = useState(false);
    const [targetConfigError, setTargetConfigError] = useState<string | null>(
        null,
    );
    const [sshImportCandidates, setSshImportCandidates] = useState<
        Device[] | null
    >(null);
    const [isLoadingSshCandidates, setIsLoadingSshCandidates] = useState(false);
    const [sshImportError, setSshImportError] = useState<string | null>(null);
    const [transferQueueError, setTransferQueueError] = useState<string | null>(
        null,
    );
    const queuedTransfers = transferQueue.items;
    const completedOnlyTransfers = completedTransfers.filter(
        (completedTransfer) =>
            !queuedTransfers.some(
                (queuedTransfer) => queuedTransfer.id === completedTransfer.id,
            ),
    );
    const transfers = [...queuedTransfers, ...completedOnlyTransfers];
    const refreshTargets = async () => {
        setIsCheckingTargets(true);
        try {
            const targets = await window.transmit?.checkTargets();
            setDevices(targets ?? []);
        } catch (error) {
            console.log("刷新目标失败", error);
        } finally {
            setIsCheckingTargets(false);
        }
    };

    const refreshHistory = async () => {
        setIsLoadingHistory(true);
        setHistoryError(null);
        try {
            const entries = await window.transmit?.listTransferHistory();
            setHistoryEntries(entries ?? []);
        } catch (error) {
            console.log("读取传输历史失败", error);
            setHistoryError("无法读取传输历史");
        } finally {
            setIsLoadingHistory(false);
        }
    };

    useEffect(() => {
        void refreshTargets();
    }, []);

    useEffect(() => {
        if (activeSection === "history") {
            void refreshHistory();
        }
    }, [activeSection]);

    useEffect(() => {
        const unsubscribe = window.transmit?.onTransferUpdate(
            (update: TransferProgressEvent) => {
                if (
                    !knownTransferIdsRef.current.has(update.id) ||
                    removedTransferIdsRef.current.has(update.id)
                ) {
                    return;
                }

                const transferSnapshot = transferSnapshotsRef.current.get(
                    update.id,
                );
                const nextTransferSnapshot = transferSnapshot
                    ? applyTransferUpdate(transferSnapshot, update)
                    : null;

                if (nextTransferSnapshot) {
                    transferSnapshotsRef.current.set(
                        update.id,
                        nextTransferSnapshot,
                    );
                }

                setTransferQueue((currentQueue) => {
                    const hasTransfer = currentQueue.items.some(
                        (transfer) => transfer.id === update.id,
                    );

                    if (!hasTransfer) {
                        return currentQueue;
                    }

                    return {
                        ...currentQueue,
                        items: currentQueue.items.map((transfer) => {
                            if (transfer.id !== update.id) {
                                return transfer;
                            }

                            return applyTransferUpdate(transfer, update);
                        }),
                    };
                });

                if (
                    update.status === "complete" &&
                    !completedTransferIdsRef.current.has(update.id)
                ) {
                    completedTransferIdsRef.current.add(update.id);
                    if (nextTransferSnapshot) {
                        setCompletedTransfers((currentTransfers) =>
                            upsertTransfer(
                                currentTransfers,
                                nextTransferSnapshot,
                            ),
                        );
                    }
                }

                if (
                    update.status === "complete" ||
                    update.status === "failed" ||
                    update.status === "canceled"
                ) {
                    void window.transmit
                        ?.listTransferHistory()
                        .then((entries) => setHistoryEntries(entries))
                        .catch((error) =>
                            console.log("刷新传输历史失败", error),
                        );
                }
            },
        );

        return () => {
            unsubscribe?.();
        };
    }, []);

    function removeTransfer(transferId: string) {
        removedTransferIdsRef.current.add(transferId);
        transferSnapshotsRef.current.delete(transferId);
        setCompletedTransfers((currentTransfers) =>
            currentTransfers.filter((transfer) => transfer.id !== transferId),
        );
        setTransferQueue((currentQueue) =>
            removeTransferFromQueue(currentQueue, transferId),
        );
    }

    function appendPickedFiles(files: PickedFile[]) {
        if (files.length === 0) {
            return;
        }

        setPickedFiles((currentFiles) => [
            ...currentFiles,
            ...files,
        ]);
    }

    async function handleOpenFilePicker() {
        const files = await window.transmit?.pickFiles();
        appendPickedFiles(files ?? []);
    }

    async function handleDropFiles(files: File[]) {
        if (!window.transmit || isInspectingDroppedPaths) {
            return;
        }

        const paths = files
            .map((file) => window.transmit?.getPathForFile(file) ?? "")
            .filter(Boolean);
        if (paths.length === 0) {
            return;
        }

        setIsInspectingDroppedPaths(true);
        try {
            const response = await window.transmit.inspectDroppedPaths({
                paths,
                reservedFolderNames: pickedFiles.flatMap((file) => {
                    if (!file.folderGroupId || !file.relativePath) {
                        return [];
                    }
                    return [file.relativePath.split("/")[0]];
                }),
            });
            if (!response.ok) {
                window.alert(response.message ?? "无法读取拖入的文件夹");
                return;
            }

            const folderFileCount = response.folders.reduce(
                (total, folder) => total + folder.fileCount,
                0,
            );
            const folderTotalSize = response.folders.reduce(
                (total, folder) => total + folder.totalSize,
                0,
            );
            let includeFolderFiles = response.folders.length === 0;

            if (response.folders.length > 0) {
                const skippedHint =
                    response.skippedCount > 0
                        ? `\n已忽略 ${response.skippedCount} 个无法读取、非普通文件或符号链接。`
                        : "";
                includeFolderFiles = window.confirm(
                    `检测到 ${response.folders.length} 个文件夹，共 ${folderFileCount} 个文件（${formatSize(folderTotalSize)}）。\n\n是否递归添加其中的所有文件？发送时会保留原有目录结构。${skippedHint}`,
                );
            }

            appendPickedFiles([
                ...response.directFiles,
                ...(includeFolderFiles ? response.folderFiles : []),
            ]);

            if (
                response.folders.length === 0 &&
                response.skippedCount > 0
            ) {
                window.alert(
                    `已忽略 ${response.skippedCount} 个无法读取、非普通文件或符号链接。`,
                );
            }
        } catch (error) {
            console.log("读取拖入内容失败", error);
            window.alert("无法读取拖入的文件或文件夹");
        } finally {
            setIsInspectingDroppedPaths(false);
        }
    }

    async function handleSaveTargetConfig(request: CreateTargetRequest) {
        if (!targetPanel) {
            return;
        }

        setIsSavingTarget(true);
        setTargetConfigError(null);

        try {
            const response =
                targetPanel.mode === "edit"
                    ? await window.transmit?.updateTarget({
                          ...request,
                          id: targetPanel.device.id,
                      })
                    : await window.transmit?.createTarget({
                          ...request,
                          source:
                              targetPanel.mode === "import"
                                  ? "ssh-import"
                                  : "manual",
                          sshAlias:
                              targetPanel.mode === "import"
                                  ? targetPanel.device.sshAlias
                                  : undefined,
                      });
            if (!response?.ok) {
                setTargetConfigError(response?.message ?? "保存失败");
                return;
            }

            await refreshTargets();
            setTargetPanel(null);
        } catch (error) {
            console.log("保存目标配置失败", error);
            setTargetConfigError("保存失败");
        } finally {
            setIsSavingTarget(false);
        }
    }

    async function pauseTransfer(transferId: string) {
        try {
            const response = await window.transmit?.pauseTransfer({
                id: transferId,
            });
            if (!response?.ok) {
                setTransferQueueError(response?.message ?? "暂停传输失败");
            }
        } catch (error) {
            console.log("暂停传输失败", error);
            setTransferQueueError("暂停传输失败");
        }
    }

    async function resumeTransfer(transferId: string) {
        try {
            const response = await window.transmit?.resumeTransfer({
                id: transferId,
            });
            if (!response?.ok) {
                setTransferQueueError(response?.message ?? "继续传输失败");
            }
        } catch (error) {
            console.log("继续传输失败", error);
            setTransferQueueError("继续传输失败");
        }
    }

    async function cancelTransfer(transferId: string) {
        try {
            const response = await window.transmit?.cancelTransfer({
                id: transferId,
            });
            if (!response?.ok) {
                setTransferQueueError(response?.message ?? "取消传输失败");
            }
        } catch (error) {
            console.log("取消传输失败", error);
            setTransferQueueError("取消传输失败");
        }
    }

    async function openLocalPath(localPath: string) {
        try {
            const response = await window.transmit?.openLocalPath({
                path: localPath,
            });
            if (!response?.ok) {
                setTransferQueueError(
                    response?.message ?? "无法打开本机保存位置",
                );
            }
        } catch (error) {
            console.log("打开本机保存位置失败", error);
            setTransferQueueError("无法打开本机保存位置");
        }
    }

    async function handleDeleteTarget() {
        if (targetPanel?.mode !== "edit") {
            return;
        }

        const device = targetPanel.device;
        const confirmationMessage = `确定删除设备“${device.name}”吗？\n\n这会从 Transmit 配置中永久删除该设备，但不会修改你的 SSH 配置。`;
        if (!window.confirm(confirmationMessage)) {
            return;
        }

        setIsSavingTarget(true);
        setTargetConfigError(null);
        try {
            const response = await window.transmit?.deleteTarget({
                id: device.id,
            });
            if (!response?.ok) {
                setTargetConfigError(response?.message ?? "删除失败");
                return;
            }

            await refreshTargets();
            setTargetPanel(null);
        } catch (error) {
            console.log("删除目标失败", error);
            setTargetConfigError("删除失败");
        } finally {
            setIsSavingTarget(false);
        }
    }

    async function handleClearHistory() {
        if (!window.confirm("确定清空全部传输记录吗？此操作无法撤销。")) {
            return;
        }

        setIsLoadingHistory(true);
        setHistoryError(null);
        try {
            const response = await window.transmit?.clearTransferHistory();
            if (!response?.ok) {
                setHistoryError(response?.message ?? "清空传输历史失败");
                return;
            }
            setHistoryEntries([]);
        } catch (error) {
            console.log("清空传输历史失败", error);
            setHistoryError("清空传输历史失败");
        } finally {
            setIsLoadingHistory(false);
        }
    }

    async function handleOpenSshImport() {
        setIsLoadingSshCandidates(true);
        setSshImportError(null);
        try {
            const candidates = await window.transmit?.listSshCandidates();
            setSshImportCandidates(candidates ?? []);
        } catch (error) {
            console.log("读取 SSH 配置失败", error);
            setSshImportCandidates([]);
            setSshImportError("无法读取或解析用户目录下的 SSH 配置");
        } finally {
            setIsLoadingSshCandidates(false);
        }
    }

    // 拖拽到设备卡片后，发送事件
    function handleSendToDevice(device: Device) {
        setIsDraggingFiles(false);
        setDragOverDeviceId(null);
        setTransferQueueError(null);
        const nextTransfers: TransferItemData[] = pickedFiles.map(
            (file) => ({
                id: file.id,
                fileName: file.relativePath ?? file.name,
                size: formatSize(file.size),
                totalBytes: file.size,
                progress: 0,
                speed: "等待中",
                status: "waiting",
                icon: FileText,
                color: "blue",
                transferredBytes: 0,
                speedBytesPerSecond: 0,
                targetId: device.id,
                targetName: device.name,
                targetHost: device.host,
                targetDest: device.dest,
                direction: "send",
            }),
        );
        nextTransfers.forEach((transfer) => {
            knownTransferIdsRef.current.add(transfer.id);
            removedTransferIdsRef.current.delete(transfer.id);
            completedTransferIdsRef.current.delete(transfer.id);
            transferSnapshotsRef.current.set(transfer.id, transfer);
        });
        setTransferQueue((currentQueue) => ({
            items: [...currentQueue.items, ...nextTransfers],
        }));
        const sendFilesRequest: SendFilesRequest = {
            targetId: device.id,
            targetName: device.name,
            host: device.host,
            port: device.port,
            username: device.username,
            identityFile: device.identityFile,
            hostKeyFingerprint: device.hostKeyFingerprint,
            dest: device.dest,
            files: pickedFiles.map((file) => ({
                id: file.id,
                name: file.name,
                size: file.size,
                path: file.path,
                type: file.type || undefined,
                relativePath: file.relativePath,
                folderGroupId: file.folderGroupId,
                folderName: file.folderName,
            })),
        };
        void window.transmit
            ?.sendFiles(sendFilesRequest)
            .then((response) => {
                if (!response.ok) {
                    setShowQueue(true);
                    setTransferQueueError(
                        response.message ?? "部分文件传输失败",
                    );
                }
            })
            .catch((error) => {
                console.log("发送文件失败", error);
                setShowQueue(true);
                setTransferQueueError("无法启动传输任务");
            });
        setPickedFiles([]);
    }

    async function handleDownloadFiles(request: DownloadFilesRequest) {
        if (!window.transmit) {
            return false;
        }

        setTransferQueueError(null);
        const nextTransfers: TransferItemData[] = request.files.map((file) => ({
            id: file.id,
            fileName: file.name,
            size: formatSize(file.size),
            totalBytes: file.size,
            progress: 0,
            speed: "等待中",
            status: "waiting",
            icon: FileText,
            color: "blue",
            transferredBytes: 0,
            speedBytesPerSecond: 0,
            targetId: request.targetId,
            targetName: request.targetName,
            targetHost: request.host,
            targetDest: request.localDirectory,
            direction: "receive",
        }));
        nextTransfers.forEach((transfer) => {
            knownTransferIdsRef.current.add(transfer.id);
            removedTransferIdsRef.current.delete(transfer.id);
            completedTransferIdsRef.current.delete(transfer.id);
            transferSnapshotsRef.current.set(transfer.id, transfer);
        });
        setTransferQueue((currentQueue) => ({
            items: [...currentQueue.items, ...nextTransfers],
        }));

        void window.transmit
            .downloadFiles(request)
            .then((response) => {
                if (!response.ok) {
                    setShowQueue(true);
                    setTransferQueueError(
                        response.message ?? "部分文件下载失败",
                    );
                }
            })
            .catch((error) => {
                console.log("下载文件失败", error);
                setShowQueue(true);
                setTransferQueueError("无法启动下载任务");
            });
        return true;
    }

    return (
        <main
            className={["app-shell", isDraggingFiles ? "dragging-files" : ""]
                .filter(Boolean)
                .join(" ")}
        >
            <section className="window">
                <header className="titlebar">
                    <div className="brand">
                        <span className="brand-mark">
                            <Send size={20} strokeWidth={2.4} />
                        </span>
                        <span>Transmit</span>
                    </div>
                    <div className="window-actions" aria-hidden="true">
                        <span />
                        <span />
                        <span />
                    </div>
                </header>

                <div className="workspace">
                    <Sidebar
                        active={activeSection}
                        onSelect={(section) => {
                            setShowAddTargetMenu(false);
                            setActiveSection(section);
                        }}
                    />

                    {activeSection === "send" && (
                        <section className="content-panel send-panel">
                        <div className="content-header">
                            <div>
                                <p className="eyebrow">发送</p>
                                <h1>远程目标</h1>
                            </div>
                            <div className="toolbar">
                                {isCheckingTargets && (
                                    <span className="toolbar-status">
                                        <i />
                                        检测中
                                    </span>
                                )}
                                <div className="add-target-menu-wrap">
                                    <button
                                        className="add-target-button"
                                        type="button"
                                        aria-expanded={showAddTargetMenu}
                                        onClick={() =>
                                            setShowAddTargetMenu(
                                                !showAddTargetMenu,
                                            )
                                        }
                                    >
                                        <Plus size={17} />
                                        添加设备
                                        <ChevronDown size={14} />
                                    </button>
                                    {showAddTargetMenu && (
                                        <div className="add-target-menu">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setShowAddTargetMenu(false);
                                                    setTargetPanel({
                                                        mode: "create",
                                                    });
                                                    setTargetConfigError(null);
                                                }}
                                            >
                                                <Plus size={16} />
                                                <span>
                                                    <strong>手动添加</strong>
                                                    <small>填写新的 SSH 设备</small>
                                                </span>
                                            </button>
                                            <button
                                                type="button"
                                                disabled={
                                                    isLoadingSshCandidates
                                                }
                                                onClick={() => {
                                                    setShowAddTargetMenu(false);
                                                    void handleOpenSshImport();
                                                }}
                                            >
                                                <Import size={16} />
                                                <span>
                                                    <strong>从 SSH 导入</strong>
                                                    <small>
                                                        {isLoadingSshCandidates
                                                            ? "正在读取配置"
                                                            : "读取 ~/.ssh/config"}
                                                    </small>
                                                </span>
                                            </button>
                                        </div>
                                    )}
                                </div>
                                <button
                                    className={[
                                        "icon-button",
                                        "refresh-button",
                                        isCheckingTargets ? "is-loading" : "",
                                    ]
                                        .filter(Boolean)
                                        .join(" ")}
                                    aria-busy={isCheckingTargets}
                                    aria-label={
                                        isCheckingTargets
                                            ? "正在刷新目标"
                                            : "刷新目标"
                                    }
                                    onClick={refreshTargets}
                                    disabled={isCheckingTargets}
                                    title={
                                        isCheckingTargets
                                            ? "正在刷新目标"
                                            : "刷新目标"
                                    }
                                >
                                    <RefreshCw size={19} />
                                </button>
                            </div>
                        </div>

                        {/* 设备卡片列表 */}
                        <div className="device-grid" aria-label="远程目标">
                            {isCheckingTargets && devices.length === 0 && (
                                <div className="device-grid-empty">
                                    正在检测目标...
                                </div>
                            )}
                            {!isCheckingTargets && devices.length === 0 && (
                                <div className="device-grid-empty">
                                    暂无远程目标
                                </div>
                            )}
                            {devices.map((device) => {
                                const isDeviceOnline = device.state === "在线";
                                return (
                                    <DeviceCard
                                        key={device.id}
                                        device={device}
                                        canReceiveFiles={
                                            pickedFiles.length > 0 &&
                                            isDeviceOnline
                                        }
                                        isDraggingFiles={isDraggingFiles}
                                        onOpenConfig={() => {
                                            setTargetPanel({
                                                mode: "edit",
                                                device,
                                            });
                                            setTargetConfigError(null);
                                        }}
                                        onSendToDevice={() =>
                                            handleSendToDevice(device)
                                        }
                                        isDragOver={
                                            dragOverDeviceId === device.id
                                        }
                                        isDimmed={
                                            isDraggingFiles &&
                                            (!isDeviceOnline ||
                                                (dragOverDeviceId !== null &&
                                                    dragOverDeviceId !==
                                                        device.id))
                                        }
                                        onDragEnter={() =>
                                            setDragOverDeviceId(device.id)
                                        }
                                        onDragLeave={() => {
                                            setDragOverDeviceId(null);
                                        }}
                                    />
                                );
                            })}
                        </div>
                        {/* 文件选择区域 */}
                        <FilePickerArea
                            onDropFiles={handleDropFiles}
                            onOpenFilePicker={handleOpenFilePicker}
                            isInspecting={isInspectingDroppedPaths}
                            pickedFiles={pickedFiles}
                            onRemove={(ids) => {
                                const removedIds = new Set(ids);
                                setPickedFiles((currentFiles) =>
                                    currentFiles.filter(
                                        (pickedFile) =>
                                            !removedIds.has(pickedFile.id),
                                    ),
                                );
                            }}
                            onFilesDragStart={() => {
                                setIsDraggingFiles(true);
                            }}
                            onFilesDragEnd={() => {
                                setIsDraggingFiles(false);
                                setDragOverDeviceId(null);
                            }}
                        />
                        </section>
                    )}

                    {activeSection === "receive" && (
                        <section className="content-panel receive-panel">
                            <ReceivePanel
                                devices={devices}
                                isCheckingTargets={isCheckingTargets}
                                onRefreshTargets={() => void refreshTargets()}
                                onDownload={handleDownloadFiles}
                            />
                        </section>
                    )}

                    {activeSection === "history" && (
                        <HistoryPanel
                            entries={historyEntries}
                            isLoading={isLoadingHistory}
                            errorMessage={historyError}
                            onRefresh={() => void refreshHistory()}
                            onClear={() => void handleClearHistory()}
                        />
                    )}

                    <TransferQueuePanel
                        transfers={transfers}
                        isExpanded={showQueue}
                        showCompleted={showCompletedTransfers}
                        errorMessage={transferQueueError}
                        onToggleExpanded={() => setShowQueue(!showQueue)}
                        onToggleCompleted={() =>
                            setShowCompletedTransfers(!showCompletedTransfers)
                        }
                        onDismissError={() => setTransferQueueError(null)}
                        onPause={pauseTransfer}
                        onResume={resumeTransfer}
                        onCancel={cancelTransfer}
                        onRemove={removeTransfer}
                        onOpenLocation={(localPath) =>
                            void openLocalPath(localPath)
                        }
                    />
                </div>
                {sshImportCandidates && (
                    <SshImportPanel
                        candidates={sshImportCandidates}
                        errorMessage={sshImportError}
                        onClose={() => {
                            setSshImportCandidates(null);
                            setSshImportError(null);
                        }}
                        onSelect={(device) => {
                            setSshImportCandidates(null);
                            setSshImportError(null);
                            setTargetPanel({ mode: "import", device });
                            setTargetConfigError(null);
                        }}
                    />
                )}
                {targetPanel && (
                    <TargetConfigPanel
                        mode={targetPanel.mode}
                        device={
                            targetPanel.mode === "create"
                                ? undefined
                                : targetPanel.device
                        }
                        isSaving={isSavingTarget}
                        errorMessage={targetConfigError}
                        onClose={() => {
                            setTargetPanel(null);
                            setTargetConfigError(null);
                        }}
                        onSave={handleSaveTargetConfig}
                        onDelete={
                            targetPanel.mode === "edit"
                                ? handleDeleteTarget
                                : undefined
                        }
                    />
                )}
            </section>
        </main>
    );
}

export default App;
