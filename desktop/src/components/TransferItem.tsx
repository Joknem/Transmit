import { contextMenu, copyAction } from "./DeskOverlays";
import { FileLabel, FileGlyph } from "./FileLabel";
import type { LucideIcon } from "lucide-react";
import {
    AlertTriangle,
    ArrowUpToLine,
    Check,
    FolderOpen,
    LoaderCircle,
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
    identityFile?: string;
    errorMessage?: string;
    retryable?: boolean;
    direction: "send" | "receive";
    folderGroupId?: string;
    folderName?: string;
    isRecovering?: boolean;
    isDiscarding?: boolean;
};

type TransferItemProps = {
    transfer: TransferItemData;
    onPrioritize?: (ids: string[]) => void;
    onPause: (id: string) => void;
    onResume: (id: string) => void;
    onCancel: (id: string) => void;
    onRemove: (id: string) => void;
    onOpenLocation?: (path: string) => void;
};

export function TransferItem({
    transfer,
    onPrioritize,
    onPause,
    onResume,
    onCancel,
    onRemove,
    onOpenLocation,
}: TransferItemProps) {
    const isComplete = transfer.status === "complete";
    const isFailed = transfer.status === "failed";
    const isCanceled = transfer.status === "canceled";
    const isPaused = transfer.status === "paused";
    const isInterrupted = transfer.status === "interrupted";
    const isVerifying = transfer.status === "verifying";
    const isRecovering = Boolean(transfer.isRecovering);
    const isDiscarding = Boolean(transfer.isDiscarding);
    const canRecover = transfer.retryable !== false;
    const hasStatusMessage =
        Boolean(transfer.errorMessage) && (isFailed || isInterrupted);
    let progressDetail = `${transfer.progress}% · ${transfer.speed}`;
    if (isDiscarding) {
        progressDetail = `${transfer.progress}% · 正在清理恢复记录`;
    } else if (isRecovering) {
        progressDetail = `${transfer.progress}% · 正在准备恢复`;
    } else if (isInterrupted) {
        progressDetail = canRecover
            ? `${transfer.progress}% · 可从此处继续`
            : `${transfer.progress}% · 无法从断点继续`;
    } else if (isVerifying) {
        progressDetail = `${transfer.progress}% · 正在校验文件`;
    } else if (transfer.status === "waiting" || isComplete) {
        progressDetail = transfer.speed;
    }
    const statusText = isDiscarding
        ? "移除中"
        : isRecovering
          ? "恢复中"
          : isInterrupted && !canRecover
            ? "无法恢复"
            : ({
                  waiting: "等待中",
                  running: "传输中",
                  verifying: "校验中",
                  interrupted: "待恢复",
                  paused: "已暂停",
                  complete: "已完成",
                  failed: "失败待处理",
                  canceled: "已取消",
              }[transfer.status]);
    const directionText =
        transfer.direction === "receive"
            ? `从 ${transfer.targetName} 接收`
            : `发送到 ${transfer.targetName}`;

    return (
        <article
            onContextMenu={event => contextMenu(event, [
                !isRecovering && !isDiscarding && transfer.status === "waiting" && !!onPrioritize &&
                    { label: "优先传输", run: () => onPrioritize([transfer.id]) },
                transfer.status === "running" && { label: "暂停", run: () => onPause(transfer.id) },
                (isPaused || isInterrupted && canRecover) && !isRecovering && !isDiscarding &&
                    { label: "继续传输", run: () => onResume(transfer.id) },
                isComplete && transfer.direction === "receive" && transfer.targetDest &&
                    { label: "打开保存位置", run: () => onOpenLocation?.(transfer.targetDest!) },
                copyAction("复制文件名", transfer.fileName),
                (isFailed || isCanceled || isComplete) && { label: "从队列移除", run: () => onRemove(transfer.id) },
            ])}
            className={`transfer-item ${transfer.status}${
                isRecovering ? " is-recovering" : ""
            }${
                isDiscarding ? " is-discarding" : ""
            }`}
        >
            <span className={`file-icon ${transfer.color}`}>
                <FileGlyph name={transfer.fileName} size={22} />
            </span>

            <div className="transfer-content">
                <div className="file-meta">
                    <strong title={transfer.fileName}>
                        <FileLabel name={transfer.fileName} />
                    </strong>
                    <span
                        className={
                            isFailed
                                ? "file-error-message"
                                : isInterrupted && transfer.errorMessage
                                  ? "file-recovery-message"
                                  : undefined
                        }
                        title={transfer.errorMessage}
                    >
                        {hasStatusMessage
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
                    {onPrioritize && transfer.status === "waiting" && !isRecovering && !isDiscarding && (
                        <button className="round-button" type="button" title="优先传输" aria-label="优先传输"
                            onClick={() => onPrioritize([transfer.id])}>
                            <ArrowUpToLine size={16} />
                        </button>
                    )}
                    {isDiscarding ? (
                        <span
                            className="recovery-indicator discarding-indicator"
                            role="status"
                            aria-label="正在移除恢复任务"
                        >
                            <LoaderCircle
                                className="recovery-spinner"
                                size={18}
                            />
                        </span>
                    ) : isComplete ? (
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
                    ) : isRecovering ? (
                        <span
                            className="recovery-indicator"
                            role="status"
                            aria-label="正在恢复传输"
                        >
                            <LoaderCircle
                                className="recovery-spinner"
                                size={18}
                            />
                        </span>
                    ) : isInterrupted ? (
                        <>
                            {canRecover && (
                                <button
                                    className="round-button"
                                    type="button"
                                    aria-label="继续中断的传输"
                                    title="从上次进度继续"
                                    onClick={() => onResume(transfer.id)}
                                >
                                    <Play size={17} />
                                </button>
                            )}
                            <button
                                className="round-button danger"
                                type="button"
                                aria-label="移除中断任务"
                                title="移除中断任务"
                                onClick={() => onRemove(transfer.id)}
                            >
                                <X size={18} />
                            </button>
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
                                    title="暂停传输"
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
                                    title="继续传输"
                                    aria-label="继续传输"
                                    onClick={() => onResume(transfer.id)}
                                >
                                    <Play size={17} />
                                </button>
                            )}
                            <button
                                className="round-button danger"
                                type="button"
                                title="取消传输"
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
