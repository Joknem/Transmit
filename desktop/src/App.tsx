import { Activity, useEffect, useEffectEvent, useRef, useState } from "react";
import {
    FileText, Inbox, SunMoon,
    Pencil, Power, Server, ShieldCheck,
    Minimize2,
    Maximize2,
    Import,
    Plus,
    RefreshCw,
    QrCode,
} from "lucide-react";
import { useQuickHeight, useQueueFeedback, restoreSelection } from "./workspace-feedback";
import { useAppearance, appearances } from "./appearance";
import { DeskOverlays } from "./components/DeskOverlays";
import { PhoneTransfer } from "./components/PhoneTransfer";
import { DeviceCard, deviceIcons } from "./components/DeviceCard";
import {
    AppNotice,
    ConfirmDialog,
    PassphraseDialog,
    type AppNoticeModel,
    type ConfirmDialogModel,
} from "./components/AppFeedback";
import { HistoryPanel } from "./components/HistoryPanel";
import { ReceivePanel } from "./components/ReceivePanel";
import { PeerInbox, usePeerInbox } from "./components/PeerInbox";
import { RecentTransfers } from "./components/RecentTransfers";
import { DirectInbox, useDirectInbox } from "./components/DirectInbox";
import { ShortcutSetting } from "./components/ShortcutSetting";
import { SoftwareUpdate, useSoftwareUpdate } from "./components/SoftwareUpdate";
import { normalizeShortcut } from "../electron/shortcut";
import { TopNav, type AppSection } from "./components/TopNav";
import { recipientStatus, selectRecipient, transferShortcut } from "./transfer-home";
import { SshImportPanel } from "./components/SshImportPanel";
import type { TransferItemData } from "./components/TransferItem";
import { TransferQueuePanel } from "./components/TransferQueuePanel";
import { canResumeTransfer } from "./transfer-queue-model";
import { FilePickerArea, formatSize } from "./components/FilePicker";
import { WindowControls } from "./components/WindowControls";
import { listenForPaste } from "./clipboard-paste";
import {
    TargetConfigPanel,
    type TargetConfigMode,
} from "./components/TargetConfigPanel";
import type { Device, PickedFile } from "./types";
import type {
    CloudStatus,
    CreateTargetRequest,
    DownloadFilesRequest,
    FilePickerLocation,
    ListRecoverableTransfersResponse,
    RecoverableTransferItem,
    PeerRoute,
    QuickShortcut,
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

type IdentityUnlockModel = {
    identityFile: string;
    targetName: string;
};

function getIdentityDisplayName(identityFile: string) {
    const segments = identityFile.split(/[\\/]/);
    return segments[segments.length - 1] || identityFile;
}

function isEditablePasteTarget(target: EventTarget | null) {
    if (!(target instanceof Element)) {
        return false;
    }

    return Boolean(
        target.closest(
            'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
        ) ||
            (target instanceof HTMLElement && target.isContentEditable),
    );
}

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
        identityFile: item.identityFile,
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
    const speed = update.status === "running" && transfer.status === "running" &&
        transfer.speedBytesPerSecond > 0 && update.speedBytesPerSecond > 0
        ? Math.round(transfer.speedBytesPerSecond * .65 + update.speedBytesPerSecond * .35)
        : update.speedBytesPerSecond;
    return {
        ...transfer,
        totalBytes: update.totalBytes,
        transferredBytes: update.transferredBytes,
        speedBytesPerSecond: speed,
        progress:
            update.totalBytes === 0
                ? update.status === "complete"
                    ? 100
                    : 0
                : Math.min(
                      100,
                      Math.max(
                          0,
                          Math.floor(
                              (update.transferredBytes /
                                  update.totalBytes) *
                                  100,
                          ),
                      ),
                  ),
        speed: getTransferSpeedText({ ...update, speedBytesPerSecond: speed }),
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
    const update = useSoftwareUpdate();
    const updateDot = update?.phase === "available" || update?.phase === "ready";
    const [appearance, setAppearance] = useAppearance();
    const [fullSection, setActiveSection] = useState<AppSection>("send");
    const [receipt, setReceipt] = useState({ id: "", serial: 0 });
    const [devices, setDevices] = useState<Device[]>([]);
    const peerInbox = usePeerInbox();
    const [phoneTargets, setPhoneTargets] = useState<Device[]>([]);
    const [phoneOpen, setPhoneOpen] = useState(false);
    const [compact, setCompact] = useState(false);
    // 快速发送只临时展示互传页，完整窗口的导航位置保持不变。
    const activeSection = compact ? "send" : fullSection;
    const [shortcut, setShortcut] = useState<QuickShortcut>("");
    const [bindingKey, setBindingKey] = useState(false);
    const direct = useDirectInbox(peerInbox.settings?.peerId, peerInbox.settings?.inbox, (count) => {
        void refreshHistory();
        showNotice("已接收 " + count + " 项");
    });

    async function changeShortcut(key: QuickShortcut) {
        setBindingKey(true);
        try {
            if (!await window.transmit?.setQuickShortcut(key)) {
                showNotice("快捷键已被占用或不可用，请换一个组合", "error");
                return;
            }
            localStorage.setItem("transmit:quick-key", key);
            setShortcut(key);
        } catch {
            showNotice("无法设置全局快捷键", "error");
        } finally {
            setBindingKey(false);
        }
    }

    async function changeMode(value: boolean, fromReceipt = false) {
        if (!fromReceipt && document.querySelector('[aria-modal="true"], .target-config-layer')) return;
        minimizeAfterStart.current = null;
        const mode = await window.transmit?.setCompact(value);
        if (mode === undefined) return;
        if (value && !mode) showNotice("请先退出全屏模式");
        setShowAddTargetMenu(false);
        setCompact(mode);
    }

    useEffect(() => {
        const key = normalizeShortcut(localStorage.getItem("transmit:quick-key"));
        if (key) void changeShortcut(key);
        void changeMode(false);
        const offMode = window.transmit?.onRequestMode((value) => void changeMode(value));
        const offHistory = window.transmit?.onShowHistory(({ id }) => {
            void changeMode(false, true);
            setReceipt(previous => ({ id, serial: previous.serial + 1 }));
            setActiveSection("history");
            void refreshHistory();
        });
        return () => {
            offMode?.();
            offHistory?.();
        };
    }, []);
    useEffect(() => {
        if (fullSection !== "history" && receipt.id) setReceipt({ ...receipt, id: "" });
    }, [fullSection, receipt]);
    useEffect(() => window.transmit?.onPeerIncoming(registerDownload), []);
    useEffect(() => {
        let count = 0;
        let receipts = 0;
        let active = true;
        function update(status: CloudStatus) {
            if (!active) return;
            setPhoneTargets(status.phones.filter(phone => !phone.code).map(phone => ({
                id: "phone:" + phone.id, phoneId: phone.id, name: phone.name, state: status.online ? "在线" : "离线",
                host: status.origin ?? "", type: "smartphone", accent: "blue", source: "manual",
                detail: "手机云端快传 · 暂存 24 小时 · 服务器可读取文件",
            })));
            if (receipts !== (status.receipts ?? 0)) {
                receipts = status.receipts ?? 0;
                void refreshHistory();
            }
            if (status.completed > count) {
                count = status.completed;
                void refreshHistory();
                showNotice("已收到手机文件");
            }
        }
        const off = window.transmit?.onCloud(update);
        void window.transmit?.cloud({ type: "status" }).then(update).catch(() => undefined);
        return () => { active = false; off?.(); };
    }, []);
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
    const knownTransferIdsRef = useRef(new Set<string>());
    const removedTransferIdsRef = useRef(new Set<string>());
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
    const [preferred, setPreferred] = useState(() => localStorage.getItem("transmit:recipient"));
    const [hideRelay, setHideRelay] = useState(() => localStorage.getItem("transmit:hide-relay") === "true");
    const [routeHint, setRouteHint] = useState<PeerRoute | null>(null);
    const [preparing, setPreparing] = useState(false);
    const peer = peerInbox.settings;
    const recipients = [...devices.filter((item) => !hideRelay || item.id !== peer?.serverId), ...phoneTargets];
    const recipient = preferred?.startsWith("phone:")
        ? phoneTargets.find(item => item.id === preferred)
        : selectRecipient(recipients, preferred, peer?.peerId);
    const ready = recipient && recipientStatus(recipient, devices, peer, routeHint).available;
    const busy = isInspectingDroppedPaths || preparing;

    function addDevice() {
        setShowAddTargetMenu(false);
        setTargetPanel({ mode: "create" });
        setTargetConfigError(null);
    }

    useEffect(() => {
        setRouteHint(null);
        if (!peer || !devices.length) return;
        let active = true;
        const check = () => window.transmit?.peerRoute(peer.peerId)
            .then((route) => { if (active) setRouteHint(route); })
            .catch(() => { if (active) setRouteHint(null); });
        void check();
        window.addEventListener("focus", check);
        return () => {
            active = false;
            window.removeEventListener("focus", check);
        };
    }, [peer, devices]);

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
    const [identityUnlock, setIdentityUnlock] =
        useState<IdentityUnlockModel | null>(null);
    const confirmResolverRef = useRef<
        ((confirmed: boolean) => void) | null
    >(null);
    const identityUnlockResolverRef = useRef<
        ((unlocked: boolean) => void) | null
    >(null);
    const identityEnsurePromisesRef = useRef(
        new Map<string, Promise<boolean>>(),
    );
    const preparingRef = useRef(false);
    const minimizeAfterStart = useRef<Set<string> | null>(null);
    const sendButton = useRef<HTMLButtonElement>(null);
    const isCapturingClipboardRef = useRef(false);
    const noticeTimerRef = useRef<number | null>(null);
    const addTargetMenuRef = useRef<HTMLDivElement>(null);
    const transfers = transferQueue.items;
    const feedback = useQueueFeedback(transfers, !!transferQueueError, showQueue);
    useQuickHeight(compact, pickedFiles, !!(confirmDialog || identityUnlock || targetPanel || sshImportCandidates || phoneOpen || showAddTargetMenu));
    // 一组文件全部结束后再清理，保留活动文件夹的完整进度。
    useEffect(() => {
        if (!transfers.length) {
            setShowQueue(false);
            setShowCompletedTransfers(false);
            return;
        }
        if (transfers.some(item => item.status !== "complete" && item.status !== "canceled")) return;
        const finished = new Set(transfers.map(item => item.id));
        const timer = window.setTimeout(() => {
            for (const id of finished) {
                knownTransferIdsRef.current.delete(id);
                transferSnapshotsRef.current.delete(id);
            }
            setShowCompletedTransfers(false);
            setShowQueue(false);
            setTransferQueue(queue => removeTransferFromQueue(queue, finished));
        }, 4500);
        return () => clearTimeout(timer);
    }, [transfers]);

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

    const [inboxFolder, setInboxFolder] = useState("");
    const [scanning, setScanning] = useState(false);
    const historyRequest = useRef(0);
    useEffect(() => {
        void window.transmit?.inbox("status").then(result => setInboxFolder(result.folder)).catch(() => undefined);
        return window.transmit?.onHistoryChanged(() => { void refreshHistory(); });
    }, []);

    async function scanInbox(action: "scan" | "choose" | "stop") {
        if (!window.transmit || scanning) return;
        setScanning(true);
        try {
            const result = await window.transmit.inbox(action === "scan" && !inboxFolder ? "choose" : action);
            setInboxFolder(result.folder);
            if (result.error) showNotice(result.error, "error");
            else if (result.added !== undefined)
                showNotice("补录 " + result.added + " 项 · 更新路径 " + result.moved + " 项" +
                    (result.skipped ? " · 待复查 " + result.skipped + " 项" : ""));
            await refreshHistory();
        } catch { showNotice("未能读取收件目录", "error"); }
        finally { setScanning(false); }
    }

    async function relinkEntry(entry: TransferHistoryItem) {
        try {
            const ok = await window.transmit?.relink(entry.id);
            if (ok === false) showNotice("文件与原记录不匹配，请检查文件大小", "error");
            if (ok) await refreshHistory();
        } catch { showNotice("无法重新关联文件", "error"); }
    }

    const refreshHistory = async () => {
        const request = ++historyRequest.current;
        setIsLoadingHistory(true);
        setHistoryError(null);
        try {
            const entries = await window.transmit?.listTransferHistory();
            if (request === historyRequest.current) setHistoryEntries(entries ?? []);
        } catch (error) {
            if (request !== historyRequest.current) return;
            console.log("读取传输历史失败", error);
            setHistoryError("无法读取传输历史");
        } finally {
            if (request === historyRequest.current) setIsLoadingHistory(false);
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

    function removePicked(ids: string[]) {
        if (busy || !ids.length) return;
        const removed = new Set(ids);
        setPickedFiles(files => files.filter(file => !removed.has(file.id)));
        showNotice(`已移除 ${ids.length} 项`, "info", () => {
            setPickedFiles(current => restoreSelection(pickedFiles, removed, current));
            dismissNotice();
        });
    }

    function showNotice(
        message: string,
        tone: AppNoticeModel["tone"] = "info",
        undo?: () => void,
    ) {
        if (noticeTimerRef.current !== null) {
            window.clearTimeout(noticeTimerRef.current);
        }
        setNotice({ id: Date.now(), message, tone, undo });
        if (tone === "error") {
            noticeTimerRef.current = null;
            return;
        }
        noticeTimerRef.current = window.setTimeout(() => {
            setNotice(null);
            noticeTimerRef.current = null;
        }, undo ? 4000 : 4600);
    }

    function requestIdentityUnlock(model: IdentityUnlockModel) {
        identityUnlockResolverRef.current?.(false);
        setIdentityUnlock(model);
        return new Promise<boolean>((resolve) => {
            identityUnlockResolverRef.current = resolve;
        });
    }

    function resolveIdentityUnlock(unlocked: boolean) {
        const resolve = identityUnlockResolverRef.current;
        identityUnlockResolverRef.current = null;
        setIdentityUnlock(null);
        resolve?.(unlocked);
    }

    async function unlockIdentityForSession(passphrase: string) {
        const request = identityUnlock;
        const transmit = window.transmit;
        if (!request || !transmit) {
            return "私钥解锁服务不可用";
        }

        try {
            const response = await transmit.unlockSshIdentity({
                identityFile: request.identityFile,
                passphrase,
            });
            if (!response.ok || response.status !== "ready") {
                return response.message ?? "私钥口令不正确";
            }
            resolveIdentityUnlock(true);
            return null;
        } catch (error) {
            console.log("解锁 SSH 私钥失败", error);
            return "无法解锁私钥，请重试";
        }
    }

    async function ensureDeviceIdentity(
        target: Pick<Device, "name" | "identityFile">,
    ) {
        const identityFile = target.identityFile?.trim();
        const identityKey = identityFile ?? "__default-identity__";

        const pendingEnsure = identityEnsurePromisesRef.current.get(
            identityKey,
        );
        if (pendingEnsure) {
            return pendingEnsure;
        }

        const ensurePromise = (async () => {
            const transmit = window.transmit;
            if (!transmit) {
                showNotice("私钥状态服务不可用", "error");
                return false;
            }

            try {
                const response = await transmit.getSshIdentityStatus(
                    identityFile ? { identityFile } : {},
                );
                if (response.ok && response.status === "ready") {
                    return true;
                }
                if (response.status === "passphrase-required") {
                    const unlockIdentityFile =
                        response.identityFile ?? identityFile;
                    if (!unlockIdentityFile) {
                        showNotice("无法确定需要解锁的 SSH 私钥", "error");
                        return false;
                    }
                    return requestIdentityUnlock({
                        identityFile: unlockIdentityFile,
                        targetName: target.name,
                    });
                }
                showNotice(
                    response.message ?? "无法读取设备使用的 SSH 私钥",
                    "error",
                );
                return false;
            } catch (error) {
                console.log("检查 SSH 私钥失败", error);
                showNotice("无法检查设备使用的 SSH 私钥", "error");
                return false;
            }
        })().finally(() => {
            identityEnsurePromisesRef.current.delete(identityKey);
        });

        identityEnsurePromisesRef.current.set(identityKey, ensurePromise);
        return ensurePromise;
    }

    function groupTransfersByIdentity(transferIds: string[]) {
        const groupedIds = new Map<
            string,
            { ids: string[]; target: Pick<Device, "name" | "identityFile"> }
        >();

        for (const transferId of transferIds) {
            const transfer = transferSnapshotsRef.current.get(transferId);
            if (!transfer) {
                continue;
            }
            const currentDevice = devices.find(
                (device) => device.id === transfer.targetId,
            );
            const identityFile =
                transfer.identityFile ?? currentDevice?.identityFile;
            const key = identityFile ?? "__default-identity__";
            const group = groupedIds.get(key);
            if (group) {
                group.ids.push(transferId);
                continue;
            }
            groupedIds.set(key, {
                ids: [transferId],
                target: {
                    name:
                        transfer.targetName ||
                        currentDevice?.name ||
                        "远程设备",
                    identityFile,
                },
            });
        }

        return groupedIds.values();
    }

    useEffect(() => {
        void refreshTargets();
    }, []);

    useEffect(() => {
        window.localStorage.setItem("transmit:verification", verificationMode);
    }, [verificationMode]);

    useEffect(() => {
        if (activeSection === "send" || activeSection === "history") {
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
            identityUnlockResolverRef.current?.(false);
        },
        [],
    );

    useEffect(() => {
        const transmit = window.transmit;
        if (!transmit) {
            return;
        }

        let disposed = false;
        let historyTimer: number | undefined;
        let completedDownloads = 0;
        const refreshTransferHistory = () => {
            if (historyTimer !== undefined) return;
            historyTimer = window.setTimeout(() => {
                historyTimer = undefined;
                if (disposed) return;
                if (completedDownloads) {
                    showNotice("已接收 " + completedDownloads + " 个文件，可在历史中打开");
                    completedDownloads = 0;
                }
                void refreshHistory();
            }, 350);
        };
        const handleTransferUpdate = (update: TransferProgressEvent) => {
            if (minimizeAfterStart.current?.has(update.id) && update.status !== "waiting") {
                minimizeAfterStart.current = null;
                if (update.status === "running" || update.status === "complete") {
                    void window.transmit?.minimizeWindow();
                }
            }
            if (isTerminalTransferStatus(update.status)) {
                if (update.status === "complete" && transferSnapshotsRef.current.get(update.id)?.direction === "receive") completedDownloads++;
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
            window.clearTimeout(historyTimer);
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

    function setTransfersIdentityFile(
        transferIds: Iterable<string>,
        identityFile: string | undefined,
    ) {
        if (!identityFile) {
            return;
        }
        const ids = new Set(transferIds);
        ids.forEach((transferId) => {
            const transfer = transferSnapshotsRef.current.get(transferId);
            if (transfer) {
                transferSnapshotsRef.current.set(transferId, {
                    ...transfer,
                    identityFile,
                });
            }
        });
        setTransferQueue((currentQueue) => ({
            ...currentQueue,
            items: currentQueue.items.map((transfer) =>
                ids.has(transfer.id)
                    ? { ...transfer, identityFile }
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

        setPickedFiles((currentFiles) => {
            const knownIds = new Set(currentFiles.map((file) => file.id));
            const newFiles = files.filter((file) => {
                if (knownIds.has(file.id)) {
                    return false;
                }
                knownIds.add(file.id);
                return true;
            });

            return newFiles.length > 0
                ? [...currentFiles, ...newFiles]
                : currentFiles;
        });
    }

    const pasteContent = useEffectEvent(async (files: File[]) => {
        const transmit = window.transmit;
        if (!transmit || isCapturingClipboardRef.current || busy) return;
        isCapturingClipboardRef.current = true;
        try {
            const paths = files.map(file => transmit.getPathForFile(file)).filter(Boolean);
            if (paths.length) {
                await inspectPaths(paths);
                return;
            }
            const response = await transmit.captureClipboard();
            if (!response.ok) {
                showNotice(response.message || "无法读取剪贴板", "error");
                return;
            }
            appendPickedFiles([{ ...response.file, preview: response.preview }]);
            requestAnimationFrame(() => sendButton.current?.focus());
            showNotice(`已添加 ${response.file.name}`);
        } catch {
            showNotice("无法读取剪贴板", "error");
        } finally {
            isCapturingClipboardRef.current = false;
        }
    });

    useEffect(() => {
        if (activeSection !== "send") return;
        return listenForPaste(target => isEditablePasteTarget(target) ||
            !!document.querySelector('[aria-modal="true"], .add-target-menu, .desk-menu, :popover-open'), pasteContent);
    }, [activeSection]);

    async function handleOpenFilePicker(location?: FilePickerLocation) {
        try {
            const files = await window.transmit?.pickFiles(
                location ? { location } : undefined,
            );
            appendPickedFiles(files ?? []);
            if (files?.length) requestAnimationFrame(() => sendButton.current?.focus());
        } catch (error) {
            console.log("打开文件选择器失败", error);
            showNotice("无法打开文件选择器", "error");
        }
    }

    async function handleOpenFolder() {
        try {
            const paths = await window.transmit?.pickFolders();
            if (paths?.length) await inspectPaths(paths);
        } catch {
            showNotice("无法打开文件夹选择器", "error");
        }
    }

    async function handleDropFiles(files: File[], quickTarget?: Device) {
        const paths = files.map((file) => window.transmit?.getPathForFile(file) ?? "").filter(Boolean);
        await inspectPaths(paths, quickTarget);
    }

    async function inspectPaths(paths: string[], quickTarget?: Device) {
        if (!window.transmit || busy) return;
        if (paths.length === 0) {
            return;
        }

        setIsInspectingDroppedPaths(true);
        try {
            const response = await window.transmit.inspectDroppedPaths({
                paths,
                reservedFolderNames: quickTarget ? [] : pickedFiles.flatMap((file) => {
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
                    title: quickTarget ? "将本次拖入的所有项目发送到 " + quickTarget.name + "？" : "添加文件夹中的全部文件？",
                    description: `检测到 ${response.folders.length} 个文件夹，共 ${folderFileCount} 个文件（${formatSize(folderTotalSize)}）。` +
                        (quickTarget && response.directFiles.length ? "另有 " + response.directFiles.length + " 个单独文件。" : ""),
                    detail: `确认后递归加入文件。发送到手机时仅保留文件名，其他设备保留目录结构。${skippedHint}`,
                    confirmLabel: quickTarget ? "确认发送" : "添加全部文件",
                    icon: "folder",
                });
            }

            if (quickTarget && !includeFolderFiles) return;
            const files = [...response.directFiles, ...(includeFolderFiles ? response.folderFiles : [])];
            if (quickTarget && files.length) {
                await handleSendToDevice(quickTarget, files);
            } else {
                appendPickedFiles(files);
                if (files.length) requestAnimationFrame(() => sendButton.current?.focus());
            }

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

    async function prioritizeTransfer(ids: string[]) {
        try {
            const result = await window.transmit?.prioritizeTransfer({ ids });
            if (!result?.ok) {
                showNotice(result?.message ?? "无法调整顺序");
                return;
            }
            const first = new Set(ids);
            setTransferQueue(queue => ({ items: [
                ...queue.items.filter(item => first.has(item.id)),
                ...queue.items.filter(item => !first.has(item.id)),
            ] }));
            showNotice("已移到等待队列最前");
        } catch {
            showNotice("无法调整顺序", "error");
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

        const liveIds: string[] = [];
        const interruptedIds: string[] = [];
        for (const id of getTransferIds(target)) {
            const transfer = transferSnapshotsRef.current.get(id);
            if (
                !transfer || !canResumeTransfer(transfer) ||
                recoveringTransferIdsRef.current.has(id) ||
                discardingTransferIdsRef.current.has(id)
            ) {
                continue;
            }
            if (transfer.status === "paused") liveIds.push(id);
            else interruptedIds.push(id);
        }

        const ids = [...liveIds, ...interruptedIds];
        if (!ids.length) return;
        setTransferQueueError(null);
        setShowQueue(true);

        // 检查私钥前就标记整批任务，避免连续点击时重复提交。
        const attempt = Symbol("transfer-recovery");
        for (const id of ids) recoveringTransferIdsRef.current.set(id, attempt);
        setTransfersRecovering(ids, true);

        const pending = (groupIds: string[]) => groupIds.filter(
            (id) => recoveringTransferIdsRef.current.get(id) === attempt,
        );
        function release(groupIds: string[]) {
            const remaining = pending(groupIds);
            for (const id of remaining) recoveringTransferIdsRef.current.delete(id);
            setTransfersRecovering(remaining, false);
        }

        const operations: Promise<string | null>[] = [];
        if (liveIds.length > 0) {
            operations.push(
                transmit.resumeTransfer({ ids: liveIds })
                    .then((response) => response.ok ? null : (response.message ?? "继续传输失败"))
                    .catch((error) => {
                        console.log("继续传输失败", error);
                        return "继续传输失败";
                    })
                    .finally(() => release(liveIds)),
            );
        }

        // 先逐个确认私钥，再按私钥分组提交，避免解锁弹窗互相覆盖。
        const readyGroups = [];
        for (const group of groupTransfersByIdentity(interruptedIds)) {
            if (await ensureDeviceIdentity(group.target)) readyGroups.push(group);
            else release(group.ids);
        }
        for (const group of readyGroups) {
            const readyIds = pending(group.ids);
            if (!readyIds.length) continue;
            operations.push(
                transmit.recoverTransfers({ ids: readyIds })
                    .then(async (response) => {
                        if (
                            !response.ok &&
                            response.errorCode === "PRIVATE_KEY_PASSPHRASE_REQUIRED" &&
                            response.identityFile
                        ) {
                            const retryIds = pending(readyIds);
                            if (!retryIds.length) return response.message ?? "恢复传输失败";
                            setTransfersIdentityFile(retryIds, response.identityFile);
                            const unlocked = await requestIdentityUnlock({
                                identityFile: response.identityFile,
                                targetName: group.target.name,
                            });
                            if (!unlocked) return null;
                            const remaining = pending(retryIds);
                            if (!remaining.length) return null;
                            response = await transmit.recoverTransfers({ ids: remaining });
                        }
                        return response.ok ? null : (response.message ?? "恢复传输失败");
                    })
                    .catch((error) => {
                        console.log("恢复传输失败", error);
                        return "恢复传输失败";
                    })
                    .finally(() => release(group.ids)),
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
            historyRequest.current++;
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

    useEffect(() => {
        if (activeSection !== "send" || busy) return;
        function onKey(event: KeyboardEvent) {
            const blocked = isEditablePasteTarget(event.target) || isCapturingClipboardRef.current ||
                !!document.querySelector('[aria-modal="true"], .add-target-menu, .desk-menu, :popover-open');
            if (!blocked && notice?.undo && !event.repeat && !event.isComposing && !event.defaultPrevented &&
                (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") {
                event.preventDefault();
                notice.undo();
                return;
            }
            const action = transferShortcut(event, blocked);
            if (compact && action === "recipient") {
                const device = recipients[Number(event.key) - 1];
                if (!device) return;
                event.preventDefault();
                setPreferred(device.id);
                if (recipientStatus(device, devices, peer, routeHint).available) {
                    requestAnimationFrame(() => sendButton.current?.focus());
                } else {
                    showNotice(device.name + " 暂不可用");
                }
                return;
            }
            if (!pickedFiles.length) return;
            if (action === "clear") {
                event.preventDefault();
                removePicked(pickedFiles.map(file => file.id));
            }
            if (action === "send" && ready && recipient &&
                !(event.target instanceof Element && event.target.closest("button, a, summary"))) {
                event.preventDefault();
                void handleSendToDevice(recipient);
            }
        }
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    });

    async function handleSendToDevice(device: Device, quickFiles?: PickedFile[]) {
        const filesToSend = quickFiles ?? pickedFiles;
        if (!filesToSend.length || preparingRef.current || !window.transmit) return;
        if (notice?.undo) dismissNotice();
        preparingRef.current = true;
        setPreparing(true);
        setIsDraggingFiles(false);
        try {
            const started = await startSend(device, filesToSend, !!quickFiles);
            if (!started && quickFiles) showNotice("未发送，请重新拖入文件");
        } finally {
            preparingRef.current = false;
            setPreparing(false);
        }
    }

    async function startSend(device: Device, filesToSend: PickedFile[], quick: boolean) {
        setTransferQueueError(null);
        let route: PeerRoute | null = null;
        let endpoint = device;
        try {
            if (!device.phoneId && device.id === peerInbox.settings?.peerId) {
                route = await window.transmit!.peerRoute(device.id);
                if (!route) throw new Error("配对已变更，请刷新后重试");
                setRouteHint(route);
                const { endpointId } = route;
                const configured = devices.find((item) => item.id === endpointId);
                if (!configured?.hostKeyFingerprint) throw new Error("请先确认设备的 SSH 指纹");
                endpoint = configured;
            }
        } catch (error) {
            setTransferQueueError(error instanceof Error ? error.message : "无法选择传输路线");
            setShowQueue(true);
            return false;
        }
        const targetName = route ? device.name + (route.viaRelay ? "（云端中转）" : "（局域网直传）") : device.name;
        if (!device.phoneId && !(await ensureDeviceIdentity(endpoint))) {
            return false;
        }

        const nextTransfers: TransferItemData[] = filesToSend.map(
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
                targetId: endpoint.id,
                targetName,
                targetHost: route?.host ?? device.host,
                targetDest: endpoint.dest,
                identityFile: endpoint.identityFile,
                direction: "send",
                folderGroupId: file.folderGroupId,
                folderName: file.folderName,
            }),
        );
        nextTransfers.forEach((transfer) => {
            knownTransferIdsRef.current.add(transfer.id);
            removedTransferIdsRef.current.delete(transfer.id);
            transferSnapshotsRef.current.set(transfer.id, transfer);
        });
        setTransferQueue((currentQueue) => ({
            items: [...currentQueue.items, ...nextTransfers],
        }));
        const sendFilesRequest: SendFilesRequest = {
            targetId: device.id,
            targetName,
            host: route?.host ?? device.host,
            port: device.port,
            username: device.username,
            identityFile: device.identityFile,
            hostKeyFingerprint: device.hostKeyFingerprint,
            dest: device.dest,
            verification: verificationMode,
            files: filesToSend.map((file) => ({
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
        if (compact && (!quick || !pickedFiles.length)) {
            minimizeAfterStart.current = new Set(filesToSend.map((file) => file.id));
        }
        const send = route?.viaRelay ? window.transmit!.relayFiles : window.transmit!.sendFiles;
        const transfer = device.phoneId
            ? window.transmit!.sendPhone({ phone: device.phoneId, ids: filesToSend.map(file => file.id) })
            : send(sendFilesRequest);
        void transfer
            .then((response) => {
                setTransfersIdentityFile(
                    response.taskIds,
                    response.identityFile,
                );
                if (response.ok) {
                    showNotice(response.receiptWarning ? "文件已发送，但收件回执写入失败" : (device.phoneId || route?.viaRelay)
                        ? "已投递至云端，等待 " + device.name + " 领取"
                        : "已发送 " + filesToSend.length + " 个文件至 " + device.name);
                    if (route?.viaRelay) void peerInbox.refresh();
                }
                if (!response.ok) {
                    if (response.taskIds.length === 0) {
                        const rejectedIds = nextTransfers.map(
                            (transfer) => transfer.id,
                        );
                        removeTransfersLocally(rejectedIds);
                        // 快发失败不把另一台设备的文件混入已有清单。
                        if (!quick) appendPickedFiles(filesToSend);
                    }
                    setShowQueue(true);
                    setTransferQueueError(
                        response.message ?? "部分文件传输失败",
                    );
                }
            })
            .catch((error) => {
                console.log("发送文件失败", error);
                const waiting = nextTransfers.filter((item) =>
                    transferSnapshotsRef.current.get(item.id)?.status === "waiting");
                removeTransfersLocally(waiting.map((item) => item.id));
                setShowQueue(true);
                setTransferQueueError("无法启动传输任务");
            });
        const sentFileIds = new Set(filesToSend.map((file) => file.id));
        setPickedFiles((currentFiles) =>
            currentFiles.filter((file) => !sentFileIds.has(file.id)),
        );
        if (!quick || !pickedFiles.length) {
            setPreferred(device.id);
            localStorage.setItem("transmit:recipient", device.id);
        }
        return true;
    }

    function registerDownload(verifiedRequest: DownloadFilesRequest) {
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
            identityFile: verifiedRequest.identityFile,
            direction: "receive",
            folderGroupId: file.folderGroupId,
            folderName: file.folderName,
        }));
        nextTransfers.forEach((transfer) => {
            knownTransferIdsRef.current.add(transfer.id);
            removedTransferIdsRef.current.delete(transfer.id);
            transferSnapshotsRef.current.set(transfer.id, transfer);
        });
        setTransferQueue((currentQueue) => ({
            items: [...currentQueue.items, ...nextTransfers],
        }));
    }

    async function handleDownloadFiles(request: DownloadFilesRequest) {
        if (!window.transmit) return false;
        setTransferQueueError(null);
        const verifiedRequest = { ...request, verification: verificationMode };
        registerDownload(verifiedRequest);
        void window.transmit
            .downloadFiles(verifiedRequest)
            .then((response) => {
                setTransfersIdentityFile(
                    response.taskIds,
                    response.identityFile,
                );
                if (!response.ok) {
                    if (response.taskIds.length === 0) {
                        removeTransfersLocally(
                            verifiedRequest.files.map((file) => file.id),
                        );
                    }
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

    async function revealDownload(entry: TransferHistoryItem, open = false) {
        try {
            const result = await window.transmit?.accessDownload(entry.id, open);
            if (!result?.ok) showNotice(result?.message ?? "无法访问下载文件", "error");
        } catch {
            showNotice("文件可能已被移动或删除", "error");
        }
    }

    function renderTransferQueue() {
        if (!feedback.show) return null;
        return (
            <TransferQueuePanel
                transfers={transfers}
                retainFinished
                settled={feedback.settled}
                isExpanded={showQueue || !!transferQueueError}
                showCompleted={showCompletedTransfers}
                errorMessage={transferQueueError}
                onToggleExpanded={() => {
                    if (transferQueueError) setTransferQueueError(null);
                    setShowQueue(!(showQueue || transferQueueError));
                }}
                onToggleCompleted={() =>
                    setShowCompletedTransfers(!showCompletedTransfers)
                }
                onDismissError={() => setTransferQueueError(null)}
                onPrioritize={prioritizeTransfer}
                onPause={pauseTransfer}
                onResume={resumeTransfer}
                onCancel={cancelTransfer}
                onRemove={removeTransfer}
                onOpenLocation={(localPath) =>
                    void openLocalPath(localPath)
                }
            />
        );
    }

    return (
        <main
            className={[
                "app-shell",
                "yorozuya-paper",
                compact ? "compact-mode" : "",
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
                            <small>Transmit {window.transmit?.version}</small>
                        </span>
                        <span className="brand-seal" aria-hidden="true">
                            万
                        </span>
                    </div>
                    <div className="title-actions no-drag">
                        {!compact && <TopNav active={activeSection} updateDot={updateDot} onSelect={(section) => {
                            setShowAddTargetMenu(false);
                            setActiveSection(section);
                            if (section === "settings" && updateDot) {
                                requestAnimationFrame(() => document.querySelector(".software-update")?.scrollIntoView({ block: "nearest" }));
                            }
                        }} />}
                        {window.transmit && (
                            <button className="mode-switch" type="button"
                                title={compact ? "完整窗口" : "快速发送"}
                                aria-label={compact ? "完整窗口" : "快速发送"}
                                onClick={() => void changeMode(!compact)}>
                                {compact ? <><Maximize2 size={15} /> 完整窗口</> : <Minimize2 size={16} />}
                            </button>
                        )}
                    </div>
                    <WindowControls />
                </header>

                <div
                    className={[
                        "workspace",
                        `workspace-${activeSection}`,
                        showQueue ? "queue-expanded" : "queue-collapsed",
                    ].join(" ")}
                >
                    {(activeSection === "send" || activeSection === "settings") && (
                        <section className="content-panel home">
                            <header className="line-heading target-line">
                                {activeSection === "settings" ? <h2>设备管理</h2> : <>
                                    {recipients.length > 0 && <span className="target-label">发给</span>}
                                    <div className="recipient-strip" role="group" aria-label="发送目标">
                                        {recipients.map((device, index) => (
                                            <DeviceCard key={device.id} device={device}
                                                onEdit={device.phoneId ? undefined : () => {
                                                    setTargetConfigError(null);
                                                    setTargetPanel({ mode: "edit", device });
                                                }}
                                                shortcut={compact && index < 9 ? index + 1 : undefined}
                                                selected={device.id === recipient?.id}
                                                {...recipientStatus(device, devices, peer, routeHint)}
                                                disabled={busy}
                                                isDraggingFiles={isDraggingFiles}
                                                dragCount={isDraggingFiles ? pickedFiles.length : 0}
                                                onSelect={() => {
                                                    setPreferred(device.id);
                                                    requestAnimationFrame(() => sendButton.current?.focus());
                                                }}
                                                onQuickSend={(files) => files
                                                    ? void handleDropFiles(files, device)
                                                    : void handleSendToDevice(device)}
                                            />
                                        ))}
                                    </div>
                                </>}
                                <div className="toolbar">
                                    <div ref={addTargetMenuRef} className="add-target-menu-wrap">
                                        <button className="add-target-button" type="button" aria-haspopup="true"
                                            aria-label="添加设备" title="添加设备 · 手机快传" aria-expanded={showAddTargetMenu}
                                            onClick={() => setShowAddTargetMenu(!showAddTargetMenu)}>
                                            <Plus size={18} />{(activeSection === "settings" || !recipients.length) && "添加设备"}
                                        </button>
                                        {showAddTargetMenu && <div className="add-target-menu">
                                            {window.transmit && <button type="button" onClick={() => {
                                                setShowAddTargetMenu(false);
                                                setPhoneOpen(true);
                                            }}><QrCode size={17} />手机快传</button>}
                                            <button type="button" onClick={async () => {
                                                if (compact) await changeMode(false);
                                                addDevice();
                                            }}><Plus size={16} />手动添加</button>
                                            <button type="button" disabled={isLoadingSshCandidates} onClick={async () => {
                                                setShowAddTargetMenu(false);
                                                if (compact) await changeMode(false);
                                                void handleOpenSshImport();
                                            }}><Import size={16} />从 SSH 导入</button>
                                        </div>}
                                    </div>
                                    <button className={"icon-button refresh-button" + (isCheckingTargets ? " is-loading" : "")}
                                        aria-label="刷新设备" title="刷新设备" aria-busy={isCheckingTargets}
                                        onClick={refreshTargets} disabled={isCheckingTargets}><RefreshCw size={16} /></button>
                                </div>
                            </header>
                            {activeSection === "settings" ? (
                                <>
                                    <div className="settings-group manage-list">
                                        {devices.map((device) => {
                                            const Icon = deviceIcons[device.type];
                                            return (
                                                <button key={device.id} type="button" className="preference" title={device.name + " · " + device.detail} onClick={() => {
                                                    setTargetPanel({ mode: "edit", device });
                                                    setTargetConfigError(null);
                                                }}>
                                                    <span className="device-icon"><Icon size={20} /></span>
                                                    <span className="setting-copy">
                                                        <strong>{device.name}</strong>
                                                        <small>{device.detail}</small>
                                                    </span>
                                                    <span className="edit-device"><Pencil size={14} />编辑</span>
                                                </button>
                                            );
                                        })}
                                        {!devices.length && <p>暂无设备</p>}
                                    </div>
                                    <div className="settings-group">
                                        <div className="preference">
                                            <span className="setting-icon"><Inbox size={19} /></span>
                                            <div className="setting-copy">
                                                <strong>自动补录收件目录</strong>
                                                <small>{inboxFolder || "未启用"}{inboxFolder && " · 含子目录"}</small>
                                            </div>
                                            {inboxFolder && <button type="button" disabled={scanning}
                                                onClick={() => void scanInbox("stop")}>停用</button>}
                                            <button type="button" disabled={scanning}
                                                onClick={() => void scanInbox("choose")}>{inboxFolder ? "更改目录" : "选择目录"}</button>
                                        </div>
                                        <DirectInbox model={direct} devices={devices} />
                                        <PeerInbox model={peerInbox} devices={devices} ensureIdentity={ensureDeviceIdentity} />
                                        {peer && (
                                            <label className="preference">
                                                <span className="setting-icon"><Server size={18} /></span>
                                                <strong className="setting-copy">在互传页隐藏中转服务器</strong>
                                                <input type="checkbox" role="switch" checked={hideRelay} onChange={(event) => {
                                                    setHideRelay(event.target.checked);
                                                    localStorage.setItem("transmit:hide-relay", String(event.target.checked));
                                                }} />
                                            </label>
                                        )}
                                    </div>
                                    <div className="settings-group">
                                        <div className="preference">
                                            <span className="setting-icon"><SunMoon size={19} /></span>
                                            <div className="setting-copy"><strong>外观</strong></div>
                                            <div className="verification" role="group" aria-label="外观">
                                                {(["light", "dark", "system"] as const).map(mode => (
                                                    <button key={mode} type="button" aria-pressed={appearance === mode}
                                                        onClick={() => setAppearance(mode)}>{appearances[mode]}</button>
                                                ))}
                                            </div>
                                        </div>
                                        <ShortcutSetting shortcut={shortcut} busy={bindingKey} onChange={changeShortcut} />
                                        <div className="preference">
                                            <span className="setting-icon"><ShieldCheck size={19} /></span>
                                            <div className="setting-copy">
                                                <strong>新任务完整性校验</strong>
                                                <small>云端中转始终使用 SHA-256</small>
                                            </div>
                                            <div className="verification" role="group" aria-label="新任务完整性校验">
                                                {(["size", "sha256"] as const).map((mode) => (
                                                    <button key={mode} type="button" aria-pressed={verificationMode === mode}
                                                        onClick={() => setVerificationMode(mode)}>
                                                        {mode === "size" ? "文件大小" : "SHA-256"}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    </div>
                                    {update && update.platform !== "unsupported" &&
                                        <SoftwareUpdate state={update} hasSelection={pickedFiles.length > 0 || busy} />}
                                    {window.transmit && (
                                        <footer className="settings-footer">
                                            关闭窗口后，传输和收件会在后台继续。
                                            <button type="button" onClick={() => void window.transmit?.quitApp()}>
                                                <Power size={15} />退出应用
                                            </button>
                                        </footer>
                                    )}
                                </>
                            ) : (
                                <>
                                    {!compact && peer && (peerInbox.error || peerInbox.deliveries.some((item) => item.state === "held")) && (
                                        <button type="button" className="delivery-link" onClick={() => setActiveSection("history")}>
                                            {peerInbox.error ? "云端收件需要处理" : "有云端文件未完成领取"} ›
                                        </button>
                                    )}
                                    <FilePickerArea
                                        onDropFiles={handleDropFiles}
                                        onOpenFilePicker={handleOpenFilePicker}
                                        onOpenFolder={handleOpenFolder}
                                        recipient={ready ? recipient?.name : undefined}
                                        needsRecipient={!recipient && recipients.length > 1}
                                        isInspecting={isInspectingDroppedPaths}
                                        pickedFiles={pickedFiles}
                                        onRemove={removePicked}
                                        onFilesDragStart={() => setIsDraggingFiles(true)}
                                        onFilesDragEnd={() => setIsDraggingFiles(false)}
                                    />
                                    {pickedFiles.length > 0 && (
                                        <div className="submit-bar">
                                            <button className="primary" type="button" ref={sendButton}
                                                disabled={!ready || busy}
                                                onClick={() => recipient && void handleSendToDevice(recipient)}>
                                                {preparing ? "准备发送…" : ready ? "发送至 " + recipient?.name + "  ↵" : "请选择可用设备"}
                                            </button>
                                        </div>
                                    )}
                                    {!compact && (
                                        <RecentTransfers recipient={recipient} onRelink={relinkEntry} entries={historyEntries} deliveries={peerInbox.deliveries}
                                            onHistory={() => setActiveSection("history")} onReveal={revealDownload} />
                                    )}
                                </>
                            )}
                        </section>
                    )}

                    <Activity mode={activeSection === "receive" ? "visible" : "hidden"}>
                        <section className="content-panel receive-panel">
                            <ReceivePanel
                                active={activeSection === "receive"}
                                devices={devices}
                                isCheckingTargets={isCheckingTargets}
                                onRefreshTargets={() => void refreshTargets()}
                                onEnsureIdentity={ensureDeviceIdentity}
                                onDownload={handleDownloadFiles}
                            />
                        </section>
                    </Activity>
                    <Activity mode={compact ? "hidden" : "visible"}>
                        {fullSection === "history" && (
                            <HistoryPanel key={receipt.serial} receiptId={receipt.id}
                                scanning={scanning} onScan={() => void scanInbox("scan")} onRelink={relinkEntry}
                                deliveries={peerInbox.deliveries}
                                onReveal={revealDownload}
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
                            >
                                <PeerInbox history model={peerInbox} devices={devices} ensureIdentity={ensureDeviceIdentity} />
                            </HistoryPanel>
                        )}
                    </Activity>

                    {compact ? (
                        <button className="quick-status" type="button" onClick={() => {
                            if (transfers.length || transferQueueError) setShowQueue(true);
                            void changeMode(false);
                        }}>
                            {transferQueueError || (transfers.some((item) => item.status === "failed" || item.status === "interrupted")
                                ? "未完成任务 · 查看队列"
                                : transfers.some((item) => !isTerminalTransferStatus(item.status))
                                    ? "正在传输 · 查看队列"
                                    : "打开完整窗口")}
                        </button>
                    ) : renderTransferQueue()}
                </div>
                {phoneOpen && <PhoneTransfer onClose={() => setPhoneOpen(false)} onReceived={() => void refreshHistory()} />}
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
                {identityUnlock && (
                    <PassphraseDialog
                        identityLabel={`${identityUnlock.targetName} · ${getIdentityDisplayName(identityUnlock.identityFile)}`}
                        onCancel={() => resolveIdentityUnlock(false)}
                        onUnlock={unlockIdentityForSession}
                    />
                )}
                {confirmDialog && (
                    <ConfirmDialog
                        {...confirmDialog}
                        onCancel={() => resolveConfirmation(false)}
                        onConfirm={() => resolveConfirmation(true)}
                    />
                )}
                <DeskOverlays />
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
