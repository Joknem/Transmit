import {
    ChevronDown,
    ChevronRight,
    FileText,
    Folder,
    Play,
} from "lucide-react";
import { useMemo } from "react";
import {
    createTransferQueueEntries,
    getResumableTransferIds,
    isProcessingTransferStatus,
    selectFeaturedTransferEntry,
    type TransferQueueEntry,
} from "../transfer-queue-model";
import { formatSize } from "./FilePicker";
import { TransferGroupItem } from "./TransferGroupItem";
import { TransferItem, type TransferItemData } from "./TransferItem";



type TransferQueuePanelProps = {
    transfers: TransferItemData[];
    isExpanded: boolean;
    showCompleted: boolean;
    errorMessage: string | null;
    onToggleExpanded: () => void;
    onToggleCompleted: () => void;
    onDismissError: () => void;
    onPause: (target: string | string[]) => void;
    onResume: (target: string | string[]) => void;
    onCancel: (target: string | string[]) => void;
    onRemove: (target: string | string[]) => void;
    onOpenLocation: (path: string) => void;
};

export function TransferQueuePanel({
    transfers,
    isExpanded,
    showCompleted,
    errorMessage,
    onToggleExpanded,
    onToggleCompleted,
    onDismissError,
    onPause,
    onResume,
    onCancel,
    onRemove,
    onOpenLocation,
}: TransferQueuePanelProps) {
    const entries = useMemo(
        () => createTransferQueueEntries(transfers),
        [transfers],
    );
    const activeEntries = entries.filter(
        (entry) => entry.status !== "complete",
    );
    const completedEntries = entries.filter(
        (entry) => entry.status === "complete",
    );
    const processingCount = activeEntries.filter(
        (entry) => isProcessingTransferStatus(entry.status),
    ).length;
    const totalSpeed = entries.reduce(
        (total, entry) =>
            entry.status === "running"
                ? total + entry.speedBytesPerSecond
                : total,
        0,
    );
    const featuredEntry = selectFeaturedTransferEntry(entries);
    const resumeIds = getResumableTransferIds(transfers);

    const renderEntry = (entry: TransferQueueEntry) =>
        entry.kind === "folder" ? (
            <TransferGroupItem
                key={entry.id}
                group={entry}
                onPause={onPause}
                onResume={onResume}
                onCancel={onCancel}
                onRemove={onRemove}
                onOpenLocation={onOpenLocation}
            />
        ) : (
            <TransferItem
                key={entry.id}
                transfer={entry.transfer}
                onPause={onPause}
                onResume={onResume}
                onCancel={onCancel}
                onRemove={onRemove}
                onOpenLocation={onOpenLocation}
            />
        );

    const featuredName =
        featuredEntry?.kind === "folder"
            ? featuredEntry.folderName
            : featuredEntry?.transfer.fileName;
    const featuredDetail = featuredEntry
        ? [
              featuredEntry.direction === "receive"
                  ? `从 ${featuredEntry.targetName} 接收`
                  : `发送到 ${featuredEntry.targetName}`,
              featuredEntry.kind === "folder"
                  ? featuredEntry.discardingCount > 0
                      ? "移除中"
                      : featuredEntry.recoveringCount > 0
                        ? "恢复中"
                        : `${featuredEntry.completedCount} / ${featuredEntry.fileCount} 个文件`
                  : featuredEntry.transfer.isDiscarding
                    ? "移除中"
                    : featuredEntry.transfer.isRecovering
                      ? "恢复中"
                      : featuredEntry.transfer.speed,
          ].join(" · ")
        : "";

    if (!errorMessage && entries.every((entry) => entry.status === "complete" || entry.status === "canceled")) return null;

    return (
        <section
            className={`queue-section ${
                isExpanded ? "is-expanded" : "is-collapsed"
            }`}
            aria-label="传输队列"
        >
            <div className="queue-title">
                <div className="queue-heading">
                    <h2>传输队列</h2>
                    <span title={`共 ${transfers.length} 个文件`}>
                        {entries.length}
                    </span>
                </div>
                <div className="queue-summary">
                    <span>
                        <i className="running-dot" />
                        {processingCount} 个处理中
                    </span>
                    <span>
                        总速度
                        <strong>{formatSize(totalSpeed)}/s</strong>
                    </span>
                    <span>
                        已完成
                        <strong>
                            {completedEntries.length} / {entries.length}
                        </strong>
                    </span>
                </div>
                <div className="queue-actions">
                    {resumeIds.length > 0 && (
                        <button
                            type="button"
                            className="queue-resume-button"
                            title={`继续队列中已暂停和可恢复的 ${resumeIds.length} 个文件`}
                            onClick={() => onResume(resumeIds)}
                        >
                            <Play size={14} aria-hidden="true" />
                            全部续传（{resumeIds.length}）
                        </button>
                    )}
                    <button
                        type="button"
                        className="queue-toggle-button"
                        onClick={onToggleExpanded}
                        aria-label={isExpanded ? "收起传输队列" : "展开传输队列"}
                        aria-expanded={isExpanded}
                    >
                        <span>{isExpanded ? "收起" : "展开"}</span>
                        {isExpanded ? (
                            <ChevronDown size={15} />
                        ) : (
                            <ChevronRight size={15} />
                        )}
                    </button>
                </div>
            </div>

            {!isExpanded && featuredEntry && (
                <div className="queue-collapsed-summary">
                    <span
                        className={`queue-collapsed-icon ${
                            featuredEntry.kind === "folder" ? "folder" : ""
                        }`}
                    >
                        {featuredEntry.kind === "folder" ? (
                            <Folder size={18} />
                        ) : (
                            <FileText size={18} />
                        )}
                    </span>
                    <div className="queue-collapsed-copy">
                        <strong>{featuredName}</strong>
                        <span>{featuredDetail}</span>
                    </div>
                    <div className="queue-collapsed-progress">
                        <span>{featuredEntry.progress}%</span>
                        <div className="mini-progress-track">
                            <i
                                style={{
                                    width: `${featuredEntry.progress}%`,
                                }}
                            />
                        </div>
                    </div>
                </div>
            )}

            {errorMessage && (
                <div className="transfer-queue-error" role="alert">
                    <span>{errorMessage}</span>
                    <button type="button" onClick={onDismissError}>
                        关闭
                    </button>
                </div>
            )}

            {isExpanded && activeEntries.length > 0 && (
                <div className="transfer-list">
                    {activeEntries.map(renderEntry)}
                    {completedEntries.length > 0 && (
                        <div className="completed-transfer-group">
                            <button
                                className="completed-transfer-toggle"
                                type="button"
                                onClick={onToggleCompleted}
                            >
                                <span>已完成 {completedEntries.length} 项</span>
                                <strong>{showCompleted ? "收起" : "展开"}</strong>
                            </button>
                            {showCompleted && completedEntries.map(renderEntry)}
                        </div>
                    )}
                </div>
            )}

        </section>
    );
}
