import { ArrowDownUp, Check, ChevronDown, ChevronUp, Pause, Play, TriangleAlert } from "lucide-react";
import { useMemo } from "react";
import {
    createTransferQueueEntries,
    getResumableTransferIds,
    queueTotals,
    type TransferQueueEntry,
} from "../transfer-queue-model";
import { formatSize } from "./FilePicker";
import { TransferGroupItem } from "./TransferGroupItem";
import { TransferItem, type TransferItemData } from "./TransferItem";



type TransferQueuePanelProps = {
    transfers: TransferItemData[];
    isExpanded: boolean;
    retainFinished?: boolean;
    settled?: boolean;
    showCompleted: boolean;
    errorMessage: string | null;
    onToggleExpanded: () => void;
    onToggleCompleted: () => void;
    onDismissError: () => void;
    onPrioritize?: (ids: string[]) => void;
    onPause: (target: string | string[]) => void;
    onResume: (target: string | string[]) => void;
    onCancel: (target: string | string[]) => void;
    onRemove: (target: string | string[]) => void;
    onOpenLocation: (path: string) => void;
};

export function TransferQueuePanel({
    transfers,
    isExpanded,
    retainFinished,
    settled = true,
    showCompleted,
    errorMessage,
    onToggleExpanded,
    onToggleCompleted,
    onDismissError,
    onPrioritize,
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
    const { percent, speed, eta, pauseIds, problems, pending } = queueTotals(transfers);
    const resumeIds = getResumableTransferIds(transfers);

    const renderEntry = (entry: TransferQueueEntry) =>
        entry.kind === "folder" ? (
            <TransferGroupItem
                key={entry.id}
                group={entry}
                onPrioritize={onPrioritize}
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
                onPrioritize={onPrioritize}
                onPause={onPause}
                onResume={onResume}
                onCancel={onCancel}
                onRemove={onRemove}
                onOpenLocation={onOpenLocation}
            />
        );

    const finished = pending === 0 && !errorMessage;
    if (finished && (!retainFinished || !completedEntries.length)) return null;
    const clearIds = completedEntries.flatMap(entry => entry.kind === "folder"
        ? entry.children.map(item => item.id) : [entry.transfer.id]);
    const count = entries.filter(entry => entry.status !== "complete" && entry.status !== "canceled").length;
    const Icon = problems || errorMessage ? TriangleAlert : finished ? Check : ArrowDownUp;
    const status = finished ? `已完成 ${completedEntries.length} 项`
        : problems ? `${problems} 个文件需要处理`
        : errorMessage ? "传输异常" : pending === resumeIds.length ? `${count} 项待继续` : `传输队列 · ${count} 项`;
    const destination = finished && entries.length === 1 && entries[0].direction === "receive" ? entries[0].targetDest : undefined;
    return (
        <section className={`queue-section global-queue ${isExpanded ? "is-expanded" : "is-collapsed"}`}
            aria-label="传输队列">
            <div className="queue-strip">
                <button type="button" className="queue-meter" aria-expanded={isExpanded}
                    title={isExpanded ? "收起传输队列" : "展开传输队列"} onClick={onToggleExpanded}>
                    <Icon size={16} className={errorMessage || problems ? "problem" : ""} />
                    <strong>{status}</strong>
                    {!!transfers.length && <>
                        <span className="queue-track"><i style={{ width: percent + "%" }} /></span>
                        <span>{percent}%</span>
                    </>}
                    {settled && speed > 0 && <span>{formatSize(speed)}/s</span>}
                    {settled && eta && <span className="queue-eta">约 {eta}</span>}
                    {isExpanded ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
                </button>
                {destination && <button type="button" onClick={() => onOpenLocation(destination)}>打开位置</button>}
                {isExpanded && pauseIds.length > 0 && <button type="button" onClick={() => onPause(pauseIds)}>
                    <Pause size={13} />全部暂停
                </button>}
                {resumeIds.length > 0 && <button type="button" onClick={() => onResume(resumeIds)}>
                    <Play size={13} />全部续传（{resumeIds.length}）
                </button>}
                {isExpanded && !!clearIds.length && <button type="button" onClick={() => onRemove(clearIds)}>清除完成</button>}
            </div>
            {isExpanded && errorMessage && (
                <div className="transfer-queue-error" role="alert">
                    <span>{errorMessage}</span>
                    <button type="button" onClick={onDismissError}>
                        关闭
                    </button>
                </div>
            )}

            {isExpanded && entries.length > 0 && (
                <div className="transfer-list">
                    {activeEntries.map(renderEntry)}
                    {finished && completedEntries.map(renderEntry)}
                    {!finished && completedEntries.length > 0 && (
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
