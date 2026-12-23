import type {
    TransferItemData,
    TransferStatus,
} from "./components/TransferItem";

type TransferQueueEntryBase = {
    id: string;
    status: TransferStatus;
    progress: number;
    totalBytes: number;
    transferredBytes: number;
    speedBytesPerSecond: number;
    direction: TransferItemData["direction"];
    targetId: string;
    targetName: string;
    targetDest?: string;
};

export type TransferFileEntry = TransferQueueEntryBase & {
    kind: "file";
    transfer: TransferItemData;
};

export type TransferFolderEntry = TransferQueueEntryBase & {
    kind: "folder";
    folderGroupId: string;
    folderName: string;
    children: TransferItemData[];
    fileCount: number;
    completedCount: number;
    failedCount: number;
    canceledCount: number;
    interruptedCount: number;
    verifyingCount: number;
    recoveringCount: number;
    discardingCount: number;
};

export type TransferQueueEntry = TransferFileEntry | TransferFolderEntry;

type PendingFolderEntry = {
    id: string;
    kind: "folder";
    folderGroupId: string;
    folderName: string;
    children: TransferItemData[];
};

type PendingQueueEntry = TransferFileEntry | PendingFolderEntry;

export type TransferGroupActions = {
    isDisabled: boolean;
    primaryAction: "pause" | "resume" | null;
    pauseIds: string[];
    resumeIds: string[];
    cancelIds: string[];
    removeIds: string[];
};

const activeGroupStatuses = new Set<TransferStatus>([
    "waiting",
    "running",
    "verifying",
]);

const cancelableStatuses = new Set<TransferStatus>([
    "waiting",
    "running",
    "paused",
    "verifying",
]);

export function canResumeTransfer(transfer: TransferItemData) {
    return !transfer.isRecovering && !transfer.isDiscarding && (
        transfer.status === "paused" ||
        (transfer.status === "interrupted" && transfer.retryable !== false)
    );
}

export function queueTotals(items: TransferItemData[]) {
    let bytes = 0;
    let done = 0;
    let speed = 0;
    let remaining = 0;
    let pending = 0;
    let problems = 0;
    let resumable = 0;
    const pauseIds: string[] = [];
    for (const item of items) {
        if (item.status === "canceled") continue;
        bytes += item.totalBytes;
        const sent = item.status === "complete" ? item.totalBytes
            : Math.max(0, Math.min(item.totalBytes, item.transferredBytes));
        done += sent;
        if (item.status !== "complete") pending++;
        if (item.status === "running") speed += Math.max(0, item.speedBytesPerSecond);
        if (item.status === "interrupted" || item.status === "failed") problems++;
        if (canResumeTransfer(item)) resumable++;
        if (item.status === "waiting" || item.status === "running") {
            remaining += item.totalBytes - sent;
            if (!item.isRecovering && !item.isDiscarding) pauseIds.push(item.id);
        }
    }
    const percent = bytes ? Math.floor(100 * (done / bytes)) : pending ? 0 : 100;
    const seconds = speed > 0 && remaining > 0 && !problems && !resumable ? Math.ceil(remaining / speed) : 0;
    const eta = !seconds ? "" : seconds < 60 ? seconds + " 秒"
        : seconds < 3600 ? Math.ceil(seconds / 60) + " 分钟" : (seconds / 3600).toFixed(1) + " 小时";
    return { speed, percent, eta, pauseIds, problems, pending };
}

export function getResumableTransferIds(transfers: TransferItemData[]) {
    return transfers.filter(canResumeTransfer).map((transfer) => transfer.id);
}

export function getTransferGroupActions(
    children: TransferItemData[],
): TransferGroupActions {
    const isDisabled = children.some(
        (child) => child.isRecovering || child.isDiscarding,
    );
    if (isDisabled) {
        return {
            isDisabled: true,
            primaryAction: null,
            pauseIds: [],
            resumeIds: [],
            cancelIds: [],
            removeIds: [],
        };
    }

    const hasActiveChild = children.some((child) =>
        activeGroupStatuses.has(child.status),
    );
    const pauseIds = children
        .filter(
            (child) =>
                child.status === "waiting" || child.status === "running",
        )
        .map((child) => child.id);
    const resumeIds = hasActiveChild
        ? []
        : getResumableTransferIds(children);
    const cancelIds = children
        .filter((child) => cancelableStatuses.has(child.status))
        .map((child) => child.id);
    const removeIds = children
        .filter((child) => child.status === "interrupted")
        .map((child) => child.id);

    return {
        isDisabled: false,
        primaryAction: hasActiveChild
            ? pauseIds.length > 0
                ? "pause"
                : null
            : resumeIds.length > 0
              ? "resume"
              : null,
        pauseIds,
        resumeIds,
        cancelIds,
        removeIds,
    };
}

export function isProcessingTransferStatus(status: TransferStatus) {
    return status === "running" || status === "verifying";
}

const featuredStatusPriority: TransferStatus[] = [
    "running",
    "verifying",
    "waiting",
    "paused",
    "interrupted",
    "failed",
    "canceled",
    "complete",
];

export function selectFeaturedTransferEntry(
    entries: TransferQueueEntry[],
): TransferQueueEntry | null {
    for (const status of featuredStatusPriority) {
        const matchingEntry =
            status === "complete"
                ? [...entries]
                      .reverse()
                      .find((entry) => entry.status === status)
                : entries.find((entry) => entry.status === status);
        if (matchingEntry) {
            return matchingEntry;
        }
    }
    return null;
}

function getFolderStatus(children: TransferItemData[]): TransferStatus {
    if (children.every((child) => child.status === "complete")) {
        return "complete";
    }
    if (children.some((child) => child.status === "running")) {
        return "running";
    }
    if (children.some((child) => child.status === "verifying")) {
        return "verifying";
    }
    if (children.some((child) => child.status === "interrupted")) {
        return "interrupted";
    }
    if (children.some((child) => child.status === "paused")) {
        return "paused";
    }
    if (children.some((child) => child.status === "waiting")) {
        return "waiting";
    }
    if (children.some((child) => child.status === "failed")) {
        return "failed";
    }
    return "canceled";
}

function createFileEntry(transfer: TransferItemData): TransferFileEntry {
    return {
        kind: "file",
        id: transfer.id,
        status: transfer.status,
        progress: transfer.progress,
        totalBytes: transfer.totalBytes,
        transferredBytes: transfer.transferredBytes,
        speedBytesPerSecond: transfer.speedBytesPerSecond,
        direction: transfer.direction,
        targetId: transfer.targetId,
        targetName: transfer.targetName,
        targetDest: transfer.targetDest,
        transfer,
    };
}

function createFolderEntry(
    pendingEntry: PendingFolderEntry,
): TransferFolderEntry {
    const { children } = pendingEntry;
    const totalBytes = children.reduce(
        (total, child) => total + Math.max(0, child.totalBytes),
        0,
    );
    const transferredBytes = Math.min(
        totalBytes,
        children.reduce(
            (total, child) => total + Math.max(0, child.transferredBytes),
            0,
        ),
    );
    const completedCount = children.filter(
        (child) => child.status === "complete",
    ).length;
    const progress = Math.min(
        100,
        Math.max(
            0,
            Math.round(
                totalBytes > 0
                    ? (transferredBytes / totalBytes) * 100
                    : (completedCount / children.length) * 100,
            ),
        ),
    );
    const firstChild = children[0];

    return {
        ...pendingEntry,
        status: getFolderStatus(children),
        progress,
        totalBytes,
        transferredBytes,
        speedBytesPerSecond: children.reduce(
            (total, child) =>
                child.status === "running"
                    ? total + child.speedBytesPerSecond
                    : total,
            0,
        ),
        direction: firstChild.direction,
        targetId: firstChild.targetId,
        targetName: firstChild.targetName,
        targetDest: firstChild.targetDest,
        fileCount: children.length,
        completedCount,
        failedCount: children.filter((child) => child.status === "failed")
            .length,
        canceledCount: children.filter((child) => child.status === "canceled")
            .length,
        interruptedCount: children.filter(
            (child) => child.status === "interrupted",
        ).length,
        verifyingCount: children.filter(
            (child) => child.status === "verifying",
        ).length,
        recoveringCount: children.filter((child) => child.isRecovering).length,
        discardingCount: children.filter((child) => child.isDiscarding).length,
    };
}

export function createTransferQueueEntries(
    transfers: TransferItemData[],
): TransferQueueEntry[] {
    const entries: PendingQueueEntry[] = [];
    const folders = new Map<string, PendingFolderEntry>();

    transfers.forEach((transfer) => {
        if (!transfer.folderGroupId) {
            entries.push(createFileEntry(transfer));
            return;
        }

        const folderKey = [
            transfer.folderGroupId,
            transfer.direction,
            transfer.targetId,
        ].join("\u0000");
        const existingFolder = folders.get(folderKey);
        if (existingFolder) {
            existingFolder.children.push(transfer);
            return;
        }

        const folder: PendingFolderEntry = {
            kind: "folder",
            id: `folder:${folderKey}`,
            folderGroupId: transfer.folderGroupId,
            folderName: transfer.folderName ?? "文件夹",
            children: [transfer],
        };
        folders.set(folderKey, folder);
        entries.push(folder);
    });

    return entries.map((entry) =>
        entry.kind === "folder" ? createFolderEntry(entry) : entry,
    );
}
