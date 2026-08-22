import { useEffect, useRef, useState } from "react";
import {
    ChevronDown,
    FileText,
    Import,
    Plus,
    RefreshCw,
} from "lucide-react";
import { DeviceCard } from "./components/DeviceCard";
import {
    AppNotice,
    ConfirmDialog,
    type AppNoticeModel,
    type ConfirmDialogModel,
} from "./components/AppFeedback";
import { HistoryPanel } from "./components/HistoryPanel";
import { ReceivePanel } from "./components/ReceivePanel";
import { Sidebar, type AppSection } from "./components/Sidebar";
import { SshImportPanel } from "./components/SshImportPanel";
import type { TransferItemData } from "./components/TransferItem";
import { TransferQueuePanel } from "./components/TransferQueuePanel";
import { FilePickerArea, formatSize } from "./components/FilePicker";
import { WindowControls } from "./components/WindowControls";
import {
    TargetConfigPanel,
    type TargetConfigMode,
} from "./components/TargetConfigPanel";
import type { Device, PickedFile } from "./types";
import type {
    CreateTargetRequest,
    DownloadFilesRequest,
    ListRecoverableTransfersResponse,
    RecoverableTransferItem,
    SendFilesRequest,
    TransferControlRequest,
    TransferHistoryItem,
    TransferProgressEvent,
    TransferVerification,
} from "../electron/ipc";

type TransferQueueState = {
    items: TransferItemData[];
};

type TargetPanelState =
    | { mode: "create" }
    | { mode: Exclude<TargetConfigMode, "create">; device: Device };

function removeTransferFromQueue(
    queue: TransferQueueState,
    transferIds: Set<string>,
): TransferQueueState {
    const hasTransfer = queue.items.some(
        (transfer) => transferIds.has(transfer.id),
    );

    if (!hasTransfer) {
        return queue;
    }

    return {
        items: queue.items.filter((transfer) => !transferIds.has(transfer.id)),
    };
}

type TransferControlTarget = string | string[];

function createTransferControlRequest(
    target: TransferControlTarget,
): TransferControlRequest {
    return Array.isArray(target) ? { ids: target } : { id: target };
}

function getTransferIds(target: TransferControlTarget) {
    return [...new Set(Array.isArray(target) ? target : [target])];
}

function getHydratedTransferSpeed(status: RecoverableTransferItem["status"]) {
    return {
        waiting: "等待中",
        running: "传输中",
        paused: "已暂停",
        verifying: "校验中",
        interrupted: "等待恢复",
    }[status];
}

function createHydratedTransfer(
    item: RecoverableTransferItem,
): TransferItemData {
    const progress =
        item.totalBytes <= 0
            ? 0
            : Math.min(
                  100,
                  Math.max(
                      0,
                      Math.round(
                          (item.transferredBytes / item.totalBytes) * 100,
                      ),
                  ),
              );

    return {
        id: item.id,
        fileName: item.fileName,
        size: formatSize(item.totalBytes),
        progress,
        speed: getHydratedTransferSpeed(item.status),
        icon: FileText,
        color:
            item.status === "interrupted" || item.status === "paused"
                ? "amber"
                : "blue",
        totalBytes: item.totalBytes,
        transferredBytes: item.transferredBytes,
        speedBytesPerSecond: 0,
        status: item.status,
        targetId: item.targetId,
        targetName: item.targetName,
        targetHost: item.targetHost,
        targetDest: item.destination,
        errorMessage: item.errorMessage,
        retryable: item.retryable,
        direction: item.direction,
        folderGroupId: item.folderGroupId,
        folderName: item.folderName,
    };
}

function getTransferSpeedText(update: TransferProgressEvent) {
    if (update.status === "waiting") {
        return "等待中";
    }

    if (update.status === "paused") {
        return "已暂停";
    }

    if (update.status === "interrupted") {
        return "等待恢复";
    }

    if (update.status === "verifying") {
        return "校验中";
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
        retryable:
            update.status === "interrupted"
                ? (update.retryable ?? transfer.retryable ?? true)
                : update.retryable,
        isRecovering: false,
    };
}

function isTerminalTransferStatus(status: TransferProgressEvent["status"]) {
    return (
        status === "complete" ||
        status === "failed" ||
        status === "canceled"
    );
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
    const [verificationMode, setVerificationMode] =
        useState<TransferVerification>(() =>
            window.localStorage.getItem("transmit:verification") === "sha256"
                ? "sha256"
                : "size",
        );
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
    const pendingTransferUpdatesRef = useRef(
        new Map<string, TransferProgressEvent>(),
    );
    const recoveryHydrationPromiseRef = useRef<
        Promise<ListRecoverableTransfersResponse> | undefined
    >(undefined);
    const recoveryHydratedRef = useRef(false);
    const recoveringTransferIdsRef = useRef(new Map<string, symbol>());
    const discardingTransferIdsRef = useRef(new Set<string>());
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
    const [confirmDialog, setConfirmDialog] =
        useState<ConfirmDialogModel | null>(null);
    const [notice, setNotice] = useState<AppNoticeModel | null>(null);
    const confirmResolverRef = useRef<
        ((confirmed: boolean) => void) | null
    >(null);
    const noticeTimerRef = useRef<number | null>(null);
    const addTargetMenuRef = useRef<HTMLDivElement>(null);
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

    function requestConfirmation(model: ConfirmDialogModel) {
        confirmResolverRef.current?.(false);
        setConfirmDialog(model);
        return new Promise<boolean>((resolve) => {
            confirmResolverRef.current = resolve;
        });
    }

    function resolveConfirmation(confirmed: boolean) {
        const resolve = confirmResolverRef.current;
        confirmResolverRef.current = null;
        setConfirmDialog(null);
        resolve?.(confirmed);
    }

    function dismissNotice() {
        if (noticeTimerRef.current !== null) {
            window.clearTimeout(noticeTimerRef.current);
            noticeTimerRef.current = null;
        }
        setNotice(null);
    }

    function showNotice(
        message: string,
        tone: AppNoticeModel["tone"] = "info",
    ) {
        if (noticeTimerRef.current !== null) {
            window.clearTimeout(noticeTimerRef.current);
        }
        setNotice({ id: Date.now(), message, tone });
        if (tone === "error") {
            noticeTimerRef.current = null;
            return;
        }
        noticeTimerRef.current = window.setTimeout(() => {
            setNotice(null);
            noticeTimerRef.current = null;
        }, 4600);
    }

    useEffect(() => {
        void refreshTargets();
    }, []);

    useEffect(() => {
        window.localStorage.setItem("transmit:verification", verificationMode);
    }, [verificationMode]);

    useEffect(() => {
        if (activeSection === "history") {
            void refreshHistory();
        }
    }, [activeSection]);

    useEffect(() => {
        if (!showAddTargetMenu) {
            return;
        }

        const closeWhenOutside = (event: PointerEvent | FocusEvent) => {
            const target = event.target;
            if (
                target instanceof Node &&
                !addTargetMenuRef.current?.contains(target)
            ) {
                setShowAddTargetMenu(false);
            }
        };
        const closeWithEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                setShowAddTargetMenu(false);
                addTargetMenuRef.current
                    ?.querySelector<HTMLButtonElement>(
                        ".add-target-button",
                    )
                    ?.focus();
            }
        };

        document.addEventListener("pointerdown", closeWhenOutside);
        document.addEventListener("focusin", closeWhenOutside);
        document.addEventListener("keydown", closeWithEscape);
        return () => {
            document.removeEventListener("pointerdown", closeWhenOutside);
            document.removeEventListener("focusin", closeWhenOutside);
            document.removeEventListener("keydown", closeWithEscape);
        };
    }, [showAddTargetMenu]);

    useEffect(
        () => () => {
            if (noticeTimerRef.current !== null) {
                window.clearTimeout(noticeTimerRef.current);
            }
            confirmResolverRef.current?.(false);
        },
        [],
    );

    useEffect(() => {
        const transmit = window.transmit;
        if (!transmit) {
            return;
        }

        let disposed = false;
        const refreshTransferHistory = () => {
            void transmit
                .listTransferHistory()
                .then((entries) => {
                    if (!disposed) {
                        setHistoryEntries(entries);
                    }
                })
                .catch((error) =>
                    console.log("刷新传输历史失败", error),
                );
        };
        const handleTransferUpdate = (update: TransferProgressEvent) => {
            if (isTerminalTransferStatus(update.status)) {
                refreshTransferHistory();
            }

            if (removedTransferIdsRef.current.has(update.id)) {
                return;
            }

            if (!knownTransferIdsRef.current.has(update.id)) {
                const pendingUpdates = pendingTransferUpdatesRef.current;
                if (
                    !pendingUpdates.has(update.id) &&
                    pendingUpdates.size >= 500
                ) {
                    const oldestId = pendingUpdates.keys().next().value;
                    if (typeof oldestId === "string") {
                        pendingUpdates.delete(oldestId);
                    }
                }
                pendingUpdates.set(update.id, update);
                return;
            }

            recoveringTransferIdsRef.current.delete(update.id);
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
                    items: currentQueue.items.map((transfer) =>
                        transfer.id === update.id
                            ? applyTransferUpdate(transfer, update)
                            : transfer,
                    ),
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
        };

        const unsubscribe = transmit.onTransferUpdate(handleTransferUpdate);
        recoveryHydrationPromiseRef.current ??=
            transmit.listRecoverableTransfers();
        void recoveryHydrationPromiseRef.current
            .then((response) => {
                if (disposed || recoveryHydratedRef.current) {
                    return;
                }
                recoveryHydratedRef.current = true;

                const recoveredTransfers = response.items.map(
                    createHydratedTransfer,
                );
                recoveredTransfers.forEach((transfer) => {
                    knownTransferIdsRef.current.add(transfer.id);
                    removedTransferIdsRef.current.delete(transfer.id);
                    completedTransferIdsRef.current.delete(transfer.id);
                    transferSnapshotsRef.current.set(transfer.id, transfer);
                });

                if (recoveredTransfers.length > 0) {
                    setTransferQueue((currentQueue) => ({
                        ...currentQueue,
                        items: recoveredTransfers.reduce(
                            (items, transfer) =>
                                upsertTransfer(items, transfer),
                            currentQueue.items,
                        ),
                    }));
                    setShowQueue(true);
                }

                recoveredTransfers.forEach((transfer) => {
                    const pendingUpdate =
                        pendingTransferUpdatesRef.current.get(transfer.id);
                    if (!pendingUpdate) {
                        return;
                    }
                    pendingTransferUpdatesRef.current.delete(transfer.id);
                    handleTransferUpdate(pendingUpdate);
                });

                pendingTransferUpdatesRef.current.forEach((update, id) => {
                    if (
                        !knownTransferIdsRef.current.has(id) &&
                        isTerminalTransferStatus(update.status)
                    ) {
                        pendingTransferUpdatesRef.current.delete(id);
                    }
                });
            })
            .catch((error) => {
                if (disposed) {
                    return;
                }
                console.log("读取可恢复传输失败", error);
                setShowQueue(true);
                setTransferQueueError("无法读取上次未完成的传输任务");
            });

        return () => {
            disposed = true;
            unsubscribe();
        };
    }, []);

    function setTransfersRecovering(
        transferIds: string[],
        isRecovering: boolean,
    ) {
        if (transferIds.length === 0) {
            return;
        }
        const ids = new Set(transferIds);
        transferIds.forEach((transferId) => {
            const transfer = transferSnapshotsRef.current.get(transferId);
            if (!transfer) {
                return;
            }
            transferSnapshotsRef.current.set(transferId, {
                ...transfer,
                isRecovering,
            });
        });
        setTransferQueue((currentQueue) => ({
            ...currentQueue,
            items: currentQueue.items.map((transfer) =>
                ids.has(transfer.id)
                    ? {
                          ...transfer,
                          isRecovering,
                      }
                    : transfer,
            ),
        }));
    }

    function setTransfersDiscarding(
        transferIds: string[],
        isDiscarding: boolean,
    ) {
        if (transferIds.length === 0) {
            return;
        }
        const ids = new Set(transferIds);
        transferIds.forEach((transferId) => {
            const transfer = transferSnapshotsRef.current.get(transferId);
            if (!transfer) {
                return;
            }
            transferSnapshotsRef.current.set(transferId, {
                ...transfer,
                isDiscarding,
            });
        });
        setTransferQueue((currentQueue) => ({
            ...currentQueue,
            items: currentQueue.items.map((transfer) =>
                ids.has(transfer.id)
                    ? {
                          ...transfer,
                          isDiscarding,
                      }
                    : transfer,
            ),
        }));
    }

    function removeTransfersLocally(transferIds: Iterable<string>) {
        const ids = new Set(transferIds);
        if (ids.size === 0) {
            return;
        }

        ids.forEach((transferId) => {
            removedTransferIdsRef.current.add(transferId);
            transferSnapshotsRef.current.delete(transferId);
            pendingTransferUpdatesRef.current.delete(transferId);
        });
        setCompletedTransfers((currentTransfers) =>
            currentTransfers.filter((transfer) => !ids.has(transfer.id)),
        );
        setTransferQueue((currentQueue) =>
            removeTransferFromQueue(currentQueue, ids),
        );
    }

    async function removeTransfer(target: TransferControlTarget) {
        const transferIds = getTransferIds(target);
        const allInterruptedIds = transferIds.filter(
            (transferId) =>
                transferSnapshotsRef.current.get(transferId)?.status ===
                "interrupted",
        );
        const interruptedIds = allInterruptedIds.filter(
            (transferId) =>
                !discardingTransferIdsRef.current.has(transferId),
        );
        const interruptedIdSet = new Set(allInterruptedIds);
        removeTransfersLocally(
            transferIds.filter(
                (transferId) => !interruptedIdSet.has(transferId),
            ),
        );

        if (interruptedIds.length === 0) {
            return;
        }

        interruptedIds.forEach((transferId) =>
            discardingTransferIdsRef.current.add(transferId),
        );
        setTransfersDiscarding(interruptedIds, true);
        setTransferQueueError(null);
        setShowQueue(true);
        try {
            const response = await window.transmit?.discardRecoverableTransfers(
                { ids: interruptedIds },
            );
            if (!response?.ok) {
                setTransfersDiscarding(interruptedIds, false);
                setTransferQueueError(
                    response?.message ?? "移除待恢复任务失败",
                );
                return;
            }
            removeTransfersLocally(interruptedIds);
        } catch (error) {
            console.log("移除待恢复任务失败", error);
            setTransfersDiscarding(interruptedIds, false);
            setTransferQueueError("移除待恢复任务失败");
        } finally {
            interruptedIds.forEach((transferId) =>
                discardingTransferIdsRef.current.delete(transferId),
            );
        }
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
                showNotice(
                    response.message ?? "无法读取拖入的文件夹",
                    "error",
                );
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
                        ? ` 已忽略 ${response.skippedCount} 个无法读取、非普通文件或符号链接。`
                        : "";
                includeFolderFiles = await requestConfirmation({
                    title: "添加文件夹中的全部文件？",
                    description: `检测到 ${response.folders.length} 个文件夹，共 ${folderFileCount} 个文件（${formatSize(folderTotalSize)}）。`,
                    detail: `确认后会递归加入，并在远端保留原有目录结构。${skippedHint}`,
                    confirmLabel: "添加全部文件",
                    icon: "folder",
                });
            }

            appendPickedFiles([
                ...response.directFiles,
                ...(includeFolderFiles ? response.folderFiles : []),
            ]);

            if (
                response.folders.length === 0 &&
                response.skippedCount > 0
            ) {
                showNotice(
                    `已忽略 ${response.skippedCount} 个无法读取、非普通文件或符号链接。`,
                );
            }
        } catch (error) {
            console.log("读取拖入内容失败", error);
            showNotice("无法读取拖入的文件或文件夹", "error");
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

    async function pauseTransfer(target: TransferControlTarget) {
        try {
            const response = await window.transmit?.pauseTransfer(
                createTransferControlRequest(target),
            );
            if (!response?.ok) {
                setTransferQueueError(response?.message ?? "暂停传输失败");
            }
        } catch (error) {
            console.log("暂停传输失败", error);
            setTransferQueueError("暂停传输失败");
        }
    }

    async function resumeTransfer(target: TransferControlTarget) {
        const transmit = window.transmit;
        if (!transmit) {
            return;
        }

        const transferIds = getTransferIds(target);
        const allInterruptedIds = transferIds.filter(
            (transferId) =>
                transferSnapshotsRef.current.get(transferId)?.status ===
                "interrupted",
        );
        const interruptedIds = allInterruptedIds.filter(
            (transferId) =>
                transferSnapshotsRef.current.get(transferId)?.retryable !==
                    false &&
                !recoveringTransferIdsRef.current.has(transferId) &&
                !discardingTransferIdsRef.current.has(transferId),
        );
        const interruptedIdSet = new Set(allInterruptedIds);
        const liveIds = transferIds.filter(
            (transferId) =>
                !interruptedIdSet.has(transferId) &&
                !recoveringTransferIdsRef.current.has(transferId) &&
                transferSnapshotsRef.current.get(transferId)?.status ===
                    "paused",
        );
        setTransferQueueError(null);
        setShowQueue(true);

        const operations: Promise<string | null>[] = [];
        if (liveIds.length > 0) {
            operations.push(
                transmit
                    .resumeTransfer(createTransferControlRequest(liveIds))
                    .then((response) =>
                        response.ok
                            ? null
                            : (response.message ?? "继续传输失败"),
                    )
                    .catch((error) => {
                        console.log("继续传输失败", error);
                        return "继续传输失败";
                    }),
            );
        }

        if (interruptedIds.length > 0) {
            const recoveryAttempt = Symbol("transfer-recovery");
            interruptedIds.forEach((transferId) =>
                recoveringTransferIdsRef.current.set(
                    transferId,
                    recoveryAttempt,
                ),
            );
            setTransfersRecovering(interruptedIds, true);
            operations.push(
                transmit
                    .recoverTransfers({ ids: interruptedIds })
                    .then((response) => {
                        if (response.ok) {
                            return null;
                        }
                        const stalledIds = interruptedIds.filter(
                            (transferId) =>
                                recoveringTransferIdsRef.current.get(
                                    transferId,
                                ) === recoveryAttempt &&
                                transferSnapshotsRef.current.get(transferId)
                                    ?.status === "interrupted",
                        );
                        stalledIds.forEach((transferId) =>
                            recoveringTransferIdsRef.current.delete(
                                transferId,
                            ),
                        );
                        setTransfersRecovering(stalledIds, false);
                        return response.message ?? "恢复传输失败";
                    })
                    .catch((error) => {
                        console.log("恢复传输失败", error);
                        const stalledIds = interruptedIds.filter(
                            (transferId) =>
                                recoveringTransferIdsRef.current.get(
                                    transferId,
                                ) === recoveryAttempt &&
                                transferSnapshotsRef.current.get(transferId)
                                    ?.status === "interrupted",
                        );
                        stalledIds.forEach((transferId) =>
                            recoveringTransferIdsRef.current.delete(
                                transferId,
                            ),
                        );
                        setTransfersRecovering(stalledIds, false);
                        return "恢复传输失败";
                    })
                    .finally(() => {
                        const pendingIds = interruptedIds.filter(
                            (transferId) =>
                                recoveringTransferIdsRef.current.get(
                                    transferId,
                                ) === recoveryAttempt,
                        );
                        pendingIds.forEach((transferId) =>
                            recoveringTransferIdsRef.current.delete(
                                transferId,
                            ),
                        );
                        setTransfersRecovering(pendingIds, false);
                    }),
            );
        }

        const errors = (await Promise.all(operations)).filter(
            (message): message is string => Boolean(message),
        );
        if (errors.length > 0) {
            setTransferQueueError([...new Set(errors)].join("；"));
        }
    }

    async function cancelTransfer(target: TransferControlTarget) {
        try {
            const response = await window.transmit?.cancelTransfer(
                createTransferControlRequest(target),
            );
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
        const confirmed = await requestConfirmation({
            title: `删除“${device.name}”？`,
            description: "该设备会从 Transmit 配置中永久移除。",
            detail: "你的 SSH config 和远端设备不会被修改。",
            confirmLabel: "删除设备",
            tone: "danger",
            icon: "danger",
        });
        if (!confirmed) {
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
        const confirmed = await requestConfirmation({
            title: "清空全部传输记录？",
            description: "发送、接收、失败和取消记录都会被清空。",
            detail: "正在运行的任务不会受到影响，此操作无法撤销。",
            confirmLabel: "清空记录",
            tone: "danger",
            icon: "danger",
        });
        if (!confirmed) {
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
                folderGroupId: file.folderGroupId,
                folderName: file.folderName,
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
            verification: verificationMode,
            files: pickedFiles.map((file) => ({
                id: file.id,
                name: file.name,
                size: file.size,
                path: file.path,
                type: file.type || undefined,
                relativePath: file.relativePath,
                folderGroupId: file.folderGroupId,
                folderName: file.folderName,
                modifiedAt: file.modifiedAt,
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
        const verifiedRequest: DownloadFilesRequest = {
            ...request,
            verification: verificationMode,
        };
        const nextTransfers: TransferItemData[] = verifiedRequest.files.map((file) => ({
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
            targetId: verifiedRequest.targetId,
            targetName: verifiedRequest.targetName,
            targetHost: verifiedRequest.host,
            targetDest: verifiedRequest.localDirectory,
            direction: "receive",
            folderGroupId: file.folderGroupId,
            folderName: file.folderName,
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
            .downloadFiles(verifiedRequest)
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
            className={[
                "app-shell",
                "yorozuya-paper",
                `page-${activeSection}`,
                `platform-${window.transmit?.platform ?? "web"}`,
                isDraggingFiles ? "dragging-files" : "",
            ]
                .filter(Boolean)
                .join(" ")}
        >
            <section className="window">
                <header className="titlebar">
                    <div className="brand">
                        <span className="brand-copy">
                            <strong>万事屋</strong>
                            <small>よろずや · Transmit</small>
                        </span>
                        <span className="brand-seal" aria-hidden="true">
                            万
                        </span>
                    </div>
                    <WindowControls />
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
                                <p className="eyebrow">远程目标</p>
                                <h1 className="page-title">发送文件</h1>
                            </div>
                            <div className="toolbar">
                                {isCheckingTargets && (
                                    <span className="toolbar-status">
                                        <i />
                                        检测中
                                    </span>
                                )}
                                <div
                                    ref={addTargetMenuRef}
                                    className="add-target-menu-wrap"
                                >
                                    <button
                                        className="add-target-button"
                                        type="button"
                                        aria-haspopup={true}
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
                                        <div
                                            className="add-target-menu"
                                        >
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
                                    <span className="default-copy">
                                        还没有远程目标
                                    </span>
                                    <span className="yorozuya-copy">
                                        今天还没有远程委托
                                    </span>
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
                            onOpenLogs={() =>
                                void window.transmit
                                    ?.openDiagnosticLogs()
                                    .then((response) => {
                                        if (!response.ok) {
                                            showNotice(
                                                response.message ??
                                                    "无法打开日志目录",
                                                "error",
                                            );
                                        }
                                    })
                                    .catch((error) => {
                                        console.log("打开日志目录失败", error);
                                        showNotice("无法打开日志目录", "error");
                                    })
                            }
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
                        verificationMode={verificationMode}
                        onVerificationModeChange={setVerificationMode}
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
                {confirmDialog && (
                    <ConfirmDialog
                        {...confirmDialog}
                        onCancel={() => resolveConfirmation(false)}
                        onConfirm={() => resolveConfirmation(true)}
                    />
                )}
                {notice && (
                    <AppNotice
                        key={notice.id}
                        {...notice}
                        onClose={dismissNotice}
                    />
                )}
            </section>
        </main>
    );
}

export default App;
