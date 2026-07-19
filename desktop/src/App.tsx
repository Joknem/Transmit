import { useEffect, useRef, useState, type WheelEvent } from "react";
import {
    FileText,
    MoreVertical,
    RefreshCw,
    Send,
} from "lucide-react";
import { DeviceCard } from "./components/DeviceCard";
import { Sidebar } from "./components/Sidebar";
import { TransferItem, type TransferItemData } from "./components/TransferItem";
import { FilePickerArea, formatSize } from "./components/FilePicker";
import { TargetConfigPanel } from "./components/TargetConfigPanel";
import type { Device, PickedFile } from "./types";
import type {
    SendFilesRequest,
    TransferProgressEvent,
    UpdateTargetRequest,
} from "../electron/ipc";

const TRANSFER_WHEEL_THRESHOLD = 70;
const TRANSFER_WHEEL_IDLE_RESET_MS = 160;
const MAX_TRANSFER_WHEEL_STEPS = 3;

type TransferQueueState = {
    items: TransferItemData[];
    activeId: string | null;
};

function getActiveTransferIndex(
    transfers: TransferItemData[],
    activeId: string | null,
) {
    if (transfers.length === 0) {
        return 0;
    }

    const activeIndex = transfers.findIndex(
        (transfer) => transfer.id === activeId,
    );
    return activeIndex === -1 ? 0 : activeIndex;
}

function removeTransferFromQueue(
    queue: TransferQueueState,
    transferId: string,
): TransferQueueState {
    const removedIndex = queue.items.findIndex(
        (transfer) => transfer.id === transferId,
    );

    if (removedIndex === -1) {
        return queue;
    }

    const nextItems = queue.items.filter(
        (transfer) => transfer.id !== transferId,
    );

    if (nextItems.length === 0) {
        return {
            items: nextItems,
            activeId: null,
        };
    }

    if (
        queue.activeId !== transferId &&
        nextItems.some((transfer) => transfer.id === queue.activeId)
    ) {
        return {
            items: nextItems,
            activeId: queue.activeId,
        };
    }

    const nextActiveIndex = Math.min(removedIndex, nextItems.length - 1);
    return {
        items: nextItems,
        activeId: nextItems[nextActiveIndex].id,
    };
}

function getTransferSpeedText(update: TransferProgressEvent) {
    if (update.status === "waiting") {
        return "等待中";
    }

    if (update.status === "failed") {
        return "失败";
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
                ? 100
                : Math.round(
                      (update.transferredBytes / update.totalBytes) * 100,
                  ),
        speed: getTransferSpeedText(update),
        status: update.status,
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
    const [devices, setDevices] = useState<Device[]>([]);
    const [showQueue, setShowQueue] = useState(true);
    const [pickedFiles, setPickedFiles] = useState<PickedFile[]>([]);
    const [transferQueue, setTransferQueue] = useState<TransferQueueState>({
        items: [],
        activeId: null,
    });
    const [completedTransfers, setCompletedTransfers] = useState<
        TransferItemData[]
    >([]);
    const transferWheelDeltaRef = useRef(0);
    const transferWheelDirectionRef = useRef<1 | -1 | null>(null);
    const transferWheelResetTimerRef = useRef<number | null>(null);
    const knownTransferIdsRef = useRef(new Set<string>());
    const removedTransferIdsRef = useRef(new Set<string>());
    const completedTransferIdsRef = useRef(new Set<string>());
    const transferSnapshotsRef = useRef(new Map<string, TransferItemData>());
    const [isDraggingFiles, setIsDraggingFiles] = useState(false);
    const [dragOverDeviceId, setDragOverDeviceId] = useState<string | null>(null);
    const [completedCount, setCompletedCount] = useState(0);
    const [submittedCount, setSubmittedCount] = useState(0);
    const [isCheckingTargets, setIsCheckingTargets] = useState(true);
    const [editingDevice, setEditingDevice] = useState<Device | null>(null);
    const [isSavingTarget, setIsSavingTarget] = useState(false);
    const [targetConfigError, setTargetConfigError] = useState<string | null>(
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
    const activeTransferIndex = getActiveTransferIndex(
        transfers,
        transferQueue.activeId,
    );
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

    useEffect(() => {
        void refreshTargets();
    }, []);

    const totalSpeedBytesPerSecond = transfers.reduce((total, transfer) => {
        if (transfer.status !== "running") {
            return total;
        }
        return total + transfer.speedBytesPerSecond;
    }, 0);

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
                    setCompletedCount((count) => count + 1);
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

    useEffect(() => {
        return () => {
            if (transferWheelResetTimerRef.current !== null) {
                window.clearTimeout(transferWheelResetTimerRef.current);
            }
        };
    }, []);

    function getNormalizedWheelDelta(event: WheelEvent<HTMLDivElement>) {
        if (event.deltaMode === globalThis.WheelEvent.DOM_DELTA_LINE) {
            return event.deltaY * 16;
        }

        if (event.deltaMode === globalThis.WheelEvent.DOM_DELTA_PAGE) {
            return event.deltaY * 160;
        }

        return event.deltaY;
    }

    function handleTransferQueueWheel(event: WheelEvent<HTMLDivElement>) {
        if (transfers.length < 2) {
            return;
        }

        event.preventDefault();

        const delta = getNormalizedWheelDelta(event);
        if (delta === 0) {
            return;
        }

        const direction = delta > 0 ? 1 : -1;
        if (
            transferWheelDirectionRef.current !== null &&
            transferWheelDirectionRef.current !== direction
        ) {
            transferWheelDeltaRef.current = 0;
            return;
        }

        transferWheelDirectionRef.current = direction;
        transferWheelDeltaRef.current += Math.abs(delta);

        if (transferWheelResetTimerRef.current !== null) {
            window.clearTimeout(transferWheelResetTimerRef.current);
        }

        transferWheelResetTimerRef.current = window.setTimeout(() => {
            transferWheelDeltaRef.current = 0;
            transferWheelDirectionRef.current = null;
            transferWheelResetTimerRef.current = null;
        }, TRANSFER_WHEEL_IDLE_RESET_MS);

        if (Math.abs(transferWheelDeltaRef.current) < TRANSFER_WHEEL_THRESHOLD) {
            return;
        }

        const maxSteps = Math.min(MAX_TRANSFER_WHEEL_STEPS, transfers.length - 1);
        const steps = Math.min(
            maxSteps,
            Math.floor(transferWheelDeltaRef.current / TRANSFER_WHEEL_THRESHOLD),
        );
        transferWheelDeltaRef.current %= TRANSFER_WHEEL_THRESHOLD;

        setTransferQueue((currentQueue) => {
            const currentTransfers = currentQueue.items;
            if (currentTransfers.length < 2) {
                return currentQueue;
            }

            const currentIndex = getActiveTransferIndex(
                currentTransfers,
                currentQueue.activeId,
            );
            const nextIndex =
                (currentIndex + direction * steps + currentTransfers.length) %
                currentTransfers.length;

            return {
                ...currentQueue,
                activeId: currentTransfers[nextIndex].id,
            };
        });
    }

    function getTransferCardClassName(index: number) {
        if (index === activeTransferIndex) {
            return "is-active";
        }

        if (transfers.length < 2) {
            return "is-hidden";
        }

        const previousIndex =
            (activeTransferIndex - 1 + transfers.length) % transfers.length;
        const nextIndex = (activeTransferIndex + 1) % transfers.length;

        if (index === previousIndex) {
            return "is-previous";
        }

        if (index === nextIndex) {
            return "is-next";
        }

        return "is-hidden";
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

    function handleDropFiles(files: File[]) {
        const nextPickedFiles = files.flatMap((file): PickedFile[] => {
            const filePath = window.transmit?.getPathForFile(file);
            if (!filePath) {
                return [];
            }

            return [
                {
                    id: crypto.randomUUID(),
                    name: file.name,
                    size: file.size,
                    path: filePath,
                    type: file.type || undefined,
                },
            ];
        });

        appendPickedFiles(nextPickedFiles);
    }

    async function handleSaveTargetConfig(request: UpdateTargetRequest) {
        setIsSavingTarget(true);
        setTargetConfigError(null);

        try {
            const response = await window.transmit?.updateTarget(request);
            if (!response?.ok) {
                setTargetConfigError(response?.message ?? "保存失败");
                return;
            }

            await refreshTargets();
            setEditingDevice(null);
        } catch (error) {
            console.log("保存目标配置失败", error);
            setTargetConfigError("保存失败");
        } finally {
            setIsSavingTarget(false);
        }
    }

    // 拖拽到设备卡片后，发送事件
    function handleSendToDevice(device: Device) {
        setIsDraggingFiles(false);
        setDragOverDeviceId(null);
        const nextTransfers: TransferItemData[] = pickedFiles.map(
            (file) => ({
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
                targetId: device.id,
                targetName: device.name,
                targetHost: device.host,
                targetDest: device.dest,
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
            activeId: nextTransfers[0]?.id ?? currentQueue.activeId,
        }));
        setCompletedCount(0);
        setSubmittedCount(nextTransfers.length);
        const sendFilesRequest: SendFilesRequest = {
            targetId: device.id,
            targetName: device.name,
            host: device.host,
            port: device.port,
            dest: device.dest,
            files: pickedFiles.map((file) => ({
                id: file.id,
                name: file.name,
                size: file.size,
                path: file.path,
                type: file.type || undefined,
            })),
        };
        void window.transmit?.sendFiles(sendFilesRequest);
        setPickedFiles([]);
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
                    <Sidebar active="send" />

                    <section className="content-panel">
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
                                <button
                                    className="icon-button"
                                    aria-label="更多操作"
                                >
                                    <MoreVertical size={19} />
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
                                            setEditingDevice(device);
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
                            pickedFiles={pickedFiles}
                            onRemove={(id) => {
                                setPickedFiles((currentFiles) =>
                                    currentFiles.filter(
                                        (pickedFile) => pickedFile.id !== id,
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
                        {/* 传输队列 */}
                        <section
                            className="queue-section"
                            aria-label="传输队列"
                        >
                            <div className="queue-title">
                                <h2>传输队列</h2>
                                <span>{transfers.length}</span>
                                <button
                                    type="button"
                                    className="queue-toggle-button"
                                    onClick={() => setShowQueue(!showQueue)}
                                >
                                    {showQueue ? "隐藏队列" : "显示队列"}
                                </button>
                            </div>
                            {showQueue && transfers.length > 0 && (
                                <div
                                    className="transfer-carousel"
                                    onWheel={handleTransferQueueWheel}
                                >
                                    {transfers.map((transfer, index) => {
                                        const cardClassName =
                                            getTransferCardClassName(index);

                                        return (
                                            <div
                                                key={transfer.id}
                                                className={`transfer-carousel-card ${cardClassName}`}
                                                aria-hidden={
                                                    cardClassName === "is-hidden"
                                                }
                                            >
                                                <TransferItem
                                                    transfer={transfer}
                                                    onCancel={(id) => {
                                                        removeTransfer(id);
                                                        setSubmittedCount((count) =>
                                                            Math.max(0, count - 1),
                                                        );
                                                    }}
                                                />
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                            {showQueue && transfers.length === 0 && (
                                <div className="transfer-empty">
                                    暂无传输任务
                                </div>
                            )}
                        </section>
                        <footer className="summary-bar">
                            <div>
                                <span>总速度</span>
                                <strong>{formatSize(totalSpeedBytesPerSecond)}/s</strong>
                            </div>
                            <div>
                                <span>已完成</span>
                                <strong>{completedCount} / {submittedCount}</strong>
                            </div>
                        </footer>
                    </section>
                </div>
                {editingDevice && (
                    <TargetConfigPanel
                        device={editingDevice}
                        isSaving={isSavingTarget}
                        errorMessage={targetConfigError}
                        onClose={() => {
                            setEditingDevice(null);
                            setTargetConfigError(null);
                        }}
                        onSave={handleSaveTargetConfig}
                    />
                )}
            </section>
        </main>
    );
}

export default App;
