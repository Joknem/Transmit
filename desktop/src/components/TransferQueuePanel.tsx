import { FileText } from "lucide-react";
import { formatSize } from "./FilePicker";
import { TransferItem, type TransferItemData } from "./TransferItem";

type TransferQueuePanelProps = {
    transfers: TransferItemData[];
    isExpanded: boolean;
    showCompleted: boolean;
    errorMessage: string | null;
    onToggleExpanded: () => void;
    onToggleCompleted: () => void;
    onDismissError: () => void;
    onPause: (id: string) => void;
    onResume: (id: string) => void;
    onCancel: (id: string) => void;
    onRemove: (id: string) => void;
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
    const activeTransfers = transfers.filter(
        (transfer) => transfer.status !== "complete",
    );
    const completedTransfers = transfers.filter(
        (transfer) => transfer.status === "complete",
    );
    const runningCount = activeTransfers.filter(
        (transfer) => transfer.status === "running",
    ).length;
    const totalSpeed = transfers.reduce(
        (total, transfer) =>
            transfer.status === "running"
                ? total + transfer.speedBytesPerSecond
                : total,
        0,
    );
    const featuredTransfer =
        activeTransfers.find((transfer) => transfer.status === "running") ??
        activeTransfers[0] ??
        completedTransfers[completedTransfers.length - 1] ??
        null;

    const renderTransfer = (transfer: TransferItemData) => (
        <TransferItem
            key={transfer.id}
            transfer={transfer}
            onPause={onPause}
            onResume={onResume}
            onCancel={onCancel}
            onRemove={onRemove}
            onOpenLocation={onOpenLocation}
        />
    );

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
                    <span>{transfers.length}</span>
                </div>
                <div className="queue-summary">
                    <span>
                        <i className="running-dot" />
                        {runningCount} 个传输中
                    </span>
                    <span>
                        总速度
                        <strong>{formatSize(totalSpeed)}/s</strong>
                    </span>
                    <span>
                        已完成
                        <strong>
                            {completedTransfers.length} / {transfers.length}
                        </strong>
                    </span>
                </div>
                <button
                    type="button"
                    className="queue-toggle-button"
                    onClick={onToggleExpanded}
                >
                    {isExpanded ? "收起" : "展开"}
                </button>
            </div>

            {!isExpanded && featuredTransfer && (
                <div className="queue-collapsed-summary">
                    <span className="queue-collapsed-icon">
                        <FileText size={18} />
                    </span>
                    <div className="queue-collapsed-copy">
                        <strong>{featuredTransfer.fileName}</strong>
                        <span>
                            {featuredTransfer.direction === "receive"
                                ? `从 ${featuredTransfer.targetName} 接收`
                                : `发送到 ${featuredTransfer.targetName}`}
                            {" · "}
                            {featuredTransfer.speed}
                        </span>
                    </div>
                    <div className="queue-collapsed-progress">
                        <span>{featuredTransfer.progress}%</span>
                        <div className="mini-progress-track">
                            <i
                                style={{
                                    width: `${featuredTransfer.progress}%`,
                                }}
                            />
                        </div>
                    </div>
                </div>
            )}

            {!isExpanded && !featuredTransfer && (
                <div className="queue-collapsed-empty">暂无传输任务</div>
            )}

            {isExpanded && errorMessage && (
                <div className="transfer-queue-error" role="alert">
                    <span>{errorMessage}</span>
                    <button type="button" onClick={onDismissError}>
                        关闭
                    </button>
                </div>
            )}

            {isExpanded && activeTransfers.length > 0 && (
                <div className="transfer-list">
                    {activeTransfers.map(renderTransfer)}
                    {completedTransfers.length > 0 && (
                        <div className="completed-transfer-group">
                            <button
                                className="completed-transfer-toggle"
                                type="button"
                                onClick={onToggleCompleted}
                            >
                                <span>已完成 {completedTransfers.length} 个</span>
                                <strong>{showCompleted ? "收起" : "展开"}</strong>
                            </button>
                            {showCompleted && completedTransfers.map(renderTransfer)}
                        </div>
                    )}
                </div>
            )}

            {isExpanded &&
                activeTransfers.length === 0 &&
                completedTransfers.length > 0 && (
                    <div className="transfer-list completed-only-list">
                        <div className="completed-transfer-group">
                            <button
                                className="completed-transfer-toggle"
                                type="button"
                                onClick={onToggleCompleted}
                            >
                                <span>已完成 {completedTransfers.length} 个</span>
                                <strong>
                                    {showCompleted ? "收起" : "查看记录"}
                                </strong>
                            </button>
                            {showCompleted && completedTransfers.map(renderTransfer)}
                        </div>
                    </div>
                )}

            {isExpanded && transfers.length === 0 && (
                <div className="transfer-empty">暂无传输任务</div>
            )}
        </section>
    );
}
