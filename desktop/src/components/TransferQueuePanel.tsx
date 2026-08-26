import {
    ChevronDown,
    ChevronRight,
    FileText,
    Folder,
    ShieldCheck,
} from "lucide-react";
import { useMemo } from "react";
import {
    createTransferQueueEntries,
    isProcessingTransferStatus,
    selectFeaturedTransferEntry,
    type TransferQueueEntry,
} from "../transfer-queue-model";
import { formatSize } from "./FilePicker";
import { TransferGroupItem } from "./TransferGroupItem";
import { TransferItem, type TransferItemData } from "./TransferItem";
import { JustawayAccent } from "./YorozuyaDecor";
import type { TransferVerification } from "../../electron/ipc";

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
    verificationMode: TransferVerification;
    onVerificationModeChange: (mode: TransferVerification) => void;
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
    verificationMode,
    onVerificationModeChange,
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
                    <button
                        className={`queue-verification-toggle ${
                            verificationMode === "sha256" ? "is-active" : ""
                        }`}
                        type="button"
                        aria-pressed={verificationMode === "sha256"}
                        title={
                            verificationMode === "sha256"
                                ? "新任务将进行 SHA-256 完整性校验"
                                : "新任务仅校验文件大小"
                        }
                        onClick={() =>
                            onVerificationModeChange(
                                verificationMode === "sha256"
                                    ? "size"
                                    : "sha256",
                            )
                        }
                    >
                        <ShieldCheck size={14} />
                        {verificationMode === "sha256" ? "SHA-256" : "大小校验"}
                    </button>
                </div>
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

            {!isExpanded && !featuredEntry && (
                <div className="queue-collapsed-empty">
                    <JustawayAccent compact />
                    <span className="queue-collapsed-empty-copy">
                        <strong>今天还没有新的传输委托</strong>
                        <small>添加文件后，点击上方设备即可开始</small>
                    </span>
                </div>
            )}

            {isExpanded && errorMessage && (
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

            {isExpanded &&
                activeEntries.length === 0 &&
                completedEntries.length > 0 && (
                    <div className="transfer-list completed-only-list">
                        <div className="completed-transfer-group">
                            <button
                                className="completed-transfer-toggle"
                                type="button"
                                onClick={onToggleCompleted}
                            >
                                <span>已完成 {completedEntries.length} 项</span>
                                <strong>
                                    {showCompleted ? "收起" : "查看记录"}
                                </strong>
                            </button>
                            {showCompleted && completedEntries.map(renderEntry)}
                        </div>
                    </div>
                )}

            {isExpanded && entries.length === 0 && (
                <div className="transfer-empty">
                    <JustawayAccent compact />
                    <span>今天还没有新的传输委托</span>
                </div>
            )}
        </section>
    );
}
