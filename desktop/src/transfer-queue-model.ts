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

function getFolderStatus(children: TransferItemData[]): TransferStatus {
    if (children.every((child) => child.status === "complete")) {
        return "complete";
    }
    if (children.some((child) => child.status === "running")) {
        return "running";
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
