import type { LucideIcon } from "lucide-react";
import {
    AlertTriangle,
    Check,
    FolderOpen,
    Pause,
    Play,
    X,
} from "lucide-react";
import type { TransferStatus } from "../../electron/ipc";

export type { TransferStatus };

export type TransferItemData = {
    id: string;
    fileName: string;
    size: string;
    progress: number;
    speed: string;
    icon: LucideIcon;
    color: "blue" | "amber" | "orange";
    totalBytes: number;
    transferredBytes: number;
    speedBytesPerSecond: number;
    status: TransferStatus;
    targetId: string;
    targetName: string;
    targetHost: string;
    targetDest?: string;
    errorMessage?: string;
    direction: "send" | "receive";
    folderGroupId?: string;
    folderName?: string;
};

type TransferItemProps = {
    transfer: TransferItemData;
    onPause: (id: string) => void;
    onResume: (id: string) => void;
    onCancel: (id: string) => void;
    onRemove: (id: string) => void;
    onOpenLocation?: (path: string) => void;
};

export function TransferItem({
    transfer,
    onPause,
    onResume,
    onCancel,
    onRemove,
    onOpenLocation,
}: TransferItemProps) {
    const Icon = transfer.icon;
    const isComplete = transfer.status === "complete";
    const isFailed = transfer.status === "failed";
    const isCanceled = transfer.status === "canceled";
    const isPaused = transfer.status === "paused";
    const progressDetail =
        transfer.status === "waiting" || isComplete
            ? transfer.speed
            : `${transfer.progress}% · ${transfer.speed}`;
    const statusText = {
        waiting: "等待中",
        running: "传输中",
        paused: "已暂停",
        complete: "已完成",
        failed: "失败待处理",
        canceled: "已取消",
    }[transfer.status];
    const directionText =
        transfer.direction === "receive"
            ? `从 ${transfer.targetName} 接收`
            : `发送到 ${transfer.targetName}`;

    return (
        <article className={`transfer-item ${transfer.status}`}>
            <span className={`file-icon ${transfer.color}`}>
                <Icon size={24} strokeWidth={2} />
            </span>

            <div className="transfer-content">
                <div className="file-meta">
                    <strong title={transfer.fileName}>
                        {transfer.fileName}
                    </strong>
                    <span
                        className={isFailed ? "file-error-message" : undefined}
                        title={transfer.errorMessage}
                    >
                        {isFailed && transfer.errorMessage
                            ? transfer.errorMessage
                            : `${transfer.size} · ${directionText}`}
                    </span>
                </div>

                <div
                    className="progress-track"
                    aria-label={`${transfer.fileName} 进度 ${transfer.progress}%`}
                >
                    <span
                        className={`progress-fill ${transfer.status}`}
                        style={{ width: `${transfer.progress}%` }}
                    />
                </div>
            </div>

            <div className="transfer-side">
                <span className={`transfer-status ${transfer.status}`}>
                    {statusText}
                </span>
                <span className={`speed ${transfer.status}`}>
                    {progressDetail}
                </span>
                <div className="row-actions">
                    {isComplete ? (
                        <>
                            {transfer.direction === "receive" &&
                                transfer.targetDest && (
                                    <button
                                        className="round-button"
                                        type="button"
                                        aria-label="打开保存位置"
                                        title="打开保存位置"
                                        onClick={() =>
                                            onOpenLocation?.(
                                                transfer.targetDest as string,
                                            )
                                        }
                                    >
                                        <FolderOpen size={17} />
                                    </button>
                                )}
                            <span className="complete-mark" aria-label="已完成">
                                <Check size={19} />
                            </span>
                        </>
                    ) : isFailed || isCanceled ? (
                        <>
                            {isFailed && (
                                <span
                                    className="failed-mark"
                                    aria-label="失败待处理"
                                >
                                    <AlertTriangle size={18} />
                                </span>
                            )}
                            <button
                                className="round-button danger"
                                type="button"
                                aria-label={
                                    isFailed ? "移除失败任务" : "移除已取消任务"
                                }
                                onClick={() => onRemove(transfer.id)}
                            >
                                <X size={18} />
                            </button>
                        </>
                    ) : (
                        <>
                            {transfer.status === "running" && (
                                <button
                                    className="round-button"
                                    type="button"
                                    aria-label="暂停传输"
                                    onClick={() => onPause(transfer.id)}
                                >
                                    <Pause size={17} />
                                </button>
                            )}
                            {isPaused && (
                                <button
                                    className="round-button"
                                    type="button"
                                    aria-label="继续传输"
                                    onClick={() => onResume(transfer.id)}
                                >
                                    <Play size={17} />
                                </button>
                            )}
                            <button
                                className="round-button danger"
                                type="button"
                                aria-label="取消传输"
                                onClick={() => onCancel(transfer.id)}
                            >
                                <X size={18} />
                            </button>
                        </>
                    )}
                </div>
            </div>
        </article>
    );
}
