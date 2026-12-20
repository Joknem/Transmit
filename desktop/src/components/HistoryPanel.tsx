import { useState } from "react";
import {
    ArrowDownLeft,
    ArrowUpRight,
    CheckCircle2,
    Clock3,
    FolderOpen,
    History,
    RotateCw,
    Trash2,
    XCircle,
} from "lucide-react";
import { relayStatus } from "../transfer-home";
import { canOpenDownload, type PeerDeliveryStatus, type TransferHistoryItem } from "../../electron/ipc";
import { formatSize } from "./FilePicker";

type HistoryPanelProps = {
    entries: TransferHistoryItem[];
    deliveries: PeerDeliveryStatus[];
    isLoading: boolean;
    errorMessage: string | null;
    onRefresh: () => void;
    onClear: () => void;
    onOpenLogs: () => void;
    onReveal: (entry: TransferHistoryItem, open?: boolean) => void;
    children?: React.ReactNode;
};

type HistoryFilter = "all" | "send" | "receive" | "complete" | "failed";

function formatHistoryTime(value: string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return value;
    }

    return new Intl.DateTimeFormat("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
    }).format(date);
}

function getStatusContent(status: TransferHistoryItem["status"]) {
    if (status === "complete") {
        return { label: "已完成", Icon: CheckCircle2 };
    }
    if (status === "canceled") {
        return { label: "已取消", Icon: Clock3 };
    }
    return { label: "失败", Icon: XCircle };
}

export function HistoryPanel({
    entries,
    deliveries,
    isLoading,
    errorMessage,
    onRefresh,
    onClear,
    onOpenLogs,
    onReveal,
    children,
}: HistoryPanelProps) {
    const [filter, setFilter] = useState<HistoryFilter>("all");
    const filterOptions: Array<{ id: HistoryFilter; label: string }> = [
        { id: "all", label: "全部" },
        { id: "send", label: "发送" },
        { id: "receive", label: "接收" },
        { id: "complete", label: "成功" },
        { id: "failed", label: "未完成" },
    ];
    const visibleEntries = entries.filter((entry) => {
        if (filter === "send" || filter === "receive") {
            return entry.direction === filter;
        }
        if (filter === "complete") {
            return entry.status === "complete";
        }
        if (filter === "failed") {
            return entry.status !== "complete";
        }
        return true;
    });

    return (
        <section className="content-panel history-panel">
            <div className="content-header history-header">
                <div>
                    <h1 className="page-title">传输记录</h1>
                </div>
                <div className="history-actions">
                    <button
                        className="history-log-button"
                        type="button"
                        onClick={onOpenLogs}
                    >
                        <FolderOpen size={16} />
                        日志
                    </button>
                    <button
                        className="history-refresh-button"
                        type="button"
                        onClick={onRefresh}
                        disabled={isLoading}
                    >
                        <RotateCw size={16} />
                        刷新
                    </button>
                    <button
                        className="history-clear-button"
                        type="button"
                        onClick={onClear}
                        disabled={entries.length === 0}
                    >
                        <Trash2 size={16} />
                        清空
                    </button>
                </div>
            </div>

            {children}
            <div className="history-filters" aria-label="筛选传输记录">
                {filterOptions.map((option) => (
                    <button
                        className={filter === option.id ? "active" : ""}
                        type="button"
                        key={option.id}
                        onClick={() => setFilter(option.id)}
                    >
                        {option.label}
                        {option.id === "all" && <span>{entries.length}</span>}
                    </button>
                ))}
            </div>

            {errorMessage && (
                <div className="history-error" role="alert">
                    <span>{errorMessage}</span>
                    <button type="button" onClick={onRefresh}>
                        重试
                    </button>
                </div>
            )}

            {isLoading && entries.length === 0 && (
                <div className="history-empty">
                    <RotateCw className="history-loading-icon" size={24} />
                    <strong>正在读取记录</strong>
                </div>
            )}

            {!isLoading && !errorMessage && entries.length === 0 && (
                <div className="history-empty">
                    <span className="history-empty-icon">
                        <History size={27} />
                    </span>
                    <strong className="default-copy">还没有传输记录</strong>
                    <strong className="yorozuya-copy">
                        还没有完成过传输委托
                    </strong>
                    <span className="default-copy">
                        完成、失败或取消的任务会出现在这里
                    </span>
                    <span className="yorozuya-copy">
                        每一次发送与接收，都会安静地留在这里
                    </span>
                </div>
            )}

            {!isLoading && entries.length > 0 && visibleEntries.length === 0 && (
                <div className="history-empty compact">
                    <strong>没有符合筛选条件的记录</strong>
                    <button type="button" onClick={() => setFilter("all")}>
                        查看全部
                    </button>
                </div>
            )}

            {visibleEntries.length > 0 && (
                <div className="history-list" aria-label="传输历史列表">
                    {visibleEntries.map((entry) => {
                        const { label, Icon } = getStatusContent(entry.status);
                        const receipt = relayStatus(entry, deliveries);
                        const DirectionIcon =
                            entry.direction === "receive"
                                ? ArrowDownLeft
                                : ArrowUpRight;
                        return (
                            <article
                                className={`history-item ${entry.status}`}
                                key={entry.id}
                            >
                                <span className="history-direction-icon">
                                    <DirectionIcon size={19} />
                                </span>
                                <div className="history-item-main">
                                    <div className="history-item-title">
                                        <strong title={entry.fileName}>
                                            {entry.fileName}
                                        </strong>
                                        <span>
                                            {entry.direction === "receive"
                                                ? `从 ${entry.targetName} 接收`
                                                : `发送到 ${entry.targetName}`}
                                        </span>
                                    </div>
                                    <div className="history-item-detail">
                                        <span>
                                            {entry.status === "complete"
                                                ? formatSize(entry.totalBytes)
                                                : `${formatSize(entry.transferredBytes)} / ${formatSize(entry.totalBytes)}`}
                                        </span>
                                        {entry.folderCount && <span>文件夹 · {entry.folderCount} 个文件</span>}
                                        <i />
                                        <span>{entry.targetHost}</span>
                                        {entry.destination && !receipt && (
                                            <>
                                                <i />
                                                <span>{entry.destination}</span>
                                            </>
                                        )}
                                    </div>
                                    {entry.missing && <p>文件已移动、删除或暂时无法访问</p>}
                                    {!entry.missing && entry.direction === "receive" && entry.status === "complete" && entry.destination && (
                                        <div className="received-actions">
                                            {!entry.folderCount && entry.localFile && canOpenDownload(entry.localFile) && (
                                                <button type="button" onClick={() => onReveal(entry, true)}>打开文件</button>
                                            )}
                                            <button type="button" onClick={() => onReveal(entry)}>{entry.folderCount ? "打开文件夹" : "打开所在文件夹"}</button>
                                        </div>
                                    )}
                                    {entry.errorMessage && (
                                        <p title={entry.errorMessage}>
                                            {entry.errorMessage}
                                        </p>
                                    )}
                                </div>
                                <div className="history-item-state">
                                    <span className="history-status">
                                        <Icon size={15} />
                                        {receipt ?? label}
                                    </span>
                                    <time dateTime={entry.finishedAt}>
                                        {formatHistoryTime(entry.finishedAt)}
                                    </time>
                                </div>
                            </article>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
