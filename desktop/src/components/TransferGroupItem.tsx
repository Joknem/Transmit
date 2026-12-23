import { contextMenu, copyAction } from "./DeskOverlays";
import { FileLabel, FileGlyph } from "./FileLabel";
import {
    AlertTriangle,
    ArrowUpToLine,
    Check,
    ChevronDown,
    ChevronRight,
    FolderOpen,
    LoaderCircle,
    Pause,
    Play,
    X,
} from "lucide-react";
import { useState } from "react";
import {
    getTransferGroupActions,
    type TransferFolderEntry,
} from "../transfer-queue-model";
import { formatSize } from "./FilePicker";
import type { TransferStatus } from "./TransferItem";

type TransferGroupItemProps = {
    group: TransferFolderEntry;
    onPrioritize?: (ids: string[]) => void;
    onPause: (target: string | string[]) => void;
    onResume: (target: string | string[]) => void;
    onCancel: (target: string | string[]) => void;
    onRemove: (target: string | string[]) => void;
    onOpenLocation?: (path: string) => void;
};

const statusText: Record<TransferStatus, string> = {
    waiting: "等待中",
    running: "传输中",
    verifying: "校验中",
    interrupted: "待恢复",
    paused: "已暂停",
    complete: "已完成",
    failed: "失败待处理",
    canceled: "已取消",
};

function isTerminalStatus(status: TransferStatus) {
    return (
        status === "complete" ||
        status === "failed" ||
        status === "canceled"
    );
}

export function TransferGroupItem({
    group,
    onPrioritize,
    onPause,
    onResume,
    onCancel,
    onRemove,
    onOpenLocation,
}: TransferGroupItemProps) {
    const [isExpanded, setIsExpanded] = useState(false);
    const isComplete = group.status === "complete";
    const isFailed = group.status === "failed";
    const isCanceled = group.status === "canceled";
    const isTerminal = group.children.every((child) =>
        isTerminalStatus(child.status),
    );
    const groupActions = getTransferGroupActions(group.children);
    const isRecovering = group.recoveringCount > 0;
    const isDiscarding = group.discardingCount > 0;
    const isBusy = isRecovering || isDiscarding;
    const unrecoverableCount = group.children.filter(
        (child) =>
            child.status === "interrupted" && child.retryable === false,
    ).length;
    const recoverableInterruptedCount =
        group.interruptedCount - unrecoverableCount;
    const isUnrecoverable =
        group.status === "interrupted" &&
        group.interruptedCount > 0 &&
        recoverableInterruptedCount === 0;
    const directionText =
        group.direction === "receive"
            ? `从 ${group.targetName} 接收`
            : `发送到 ${group.targetName}`;
    const speedText =
        group.status === "running"
            ? `${formatSize(group.speedBytesPerSecond)}/s`
            : statusText[group.status];
    const detailParts = [
        `${group.completedCount} / ${group.fileCount} 个文件`,
        `${group.progress}%`,
        speedText,
    ];

    if (group.failedCount > 0) {
        detailParts.push(`${group.failedCount} 个失败`);
    }
    if (group.canceledCount > 0) {
        detailParts.push(`${group.canceledCount} 个取消`);
    }
    if (recoverableInterruptedCount > 0) {
        detailParts.push(`${recoverableInterruptedCount} 个待恢复`);
    }
    if (unrecoverableCount > 0) {
        detailParts.push(`${unrecoverableCount} 个无法恢复`);
    }
    if (group.verifyingCount > 0) {
        detailParts.push(`${group.verifyingCount} 个校验中`);
    }
    if (group.recoveringCount > 0) {
        detailParts.push(`${group.recoveringCount} 个恢复中`);
    }
    if (group.discardingCount > 0) {
        detailParts.push(`${group.discardingCount} 个移除中`);
    }
    const visibleChildren = isExpanded
        ? [
              ...group.children.filter((child) => child.status === "failed"),
              ...group.children.filter((child) => child.status !== "failed"),
          ].slice(0, 200)
        : [];

    return (
        <article
            onContextMenu={event => contextMenu(event, [
                { label: isExpanded ? "收起文件夹" : "展开文件夹", run: () => setIsExpanded(!isExpanded) },
                !isBusy && groupActions.primaryAction === "pause" && { label: "暂停文件夹", run: () => onPause(groupActions.pauseIds) },
                !isBusy && groupActions.primaryAction === "resume" && { label: "继续传输", run: () => onResume(groupActions.resumeIds) },
                copyAction("复制文件夹名称", group.folderName),
            ])}
            className={`transfer-group-item ${group.status}${
                isRecovering ? " is-recovering" : ""
            }${
                isDiscarding ? " is-discarding" : ""
            }`}
        >
            <div className="transfer-group-summary">
                <button
                    className="transfer-group-toggle"
                    type="button"
                    aria-expanded={isExpanded}
                    aria-label={`${isExpanded ? "收起" : "展开"}${group.folderName}中的文件`}
                    onClick={() => setIsExpanded((current) => !current)}
                >
                    {isExpanded ? (
                        <ChevronDown size={17} />
                    ) : (
                        <ChevronRight size={17} />
                    )}
                </button>

                <span className="transfer-group-icon">
                    <FileGlyph name={group.folderName} folder size={22} />
                </span>

                <div className="transfer-group-content">
                    <div className="transfer-group-meta">
                        <strong title={group.folderName}>
                            <FileLabel name={group.folderName} />
                        </strong>
                        <span>
                            {group.fileCount} 个文件 ·{" "}
                            {formatSize(group.totalBytes)} · {directionText}
                        </span>
                    </div>
                    <div
                        className="progress-track"
                        aria-label={`${group.folderName}整体进度 ${group.progress}%`}
                    >
                        <span
                            className={`progress-fill ${group.status}`}
                            style={{ width: `${group.progress}%` }}
                        />
                    </div>
                </div>

                <div className="transfer-group-side">
                    <span className={`transfer-status ${group.status}`}>
                        {isDiscarding
                            ? "移除中"
                            : isRecovering
                              ? "恢复中"
                              : isUnrecoverable
                                ? "无法恢复"
                                : statusText[group.status]}
                    </span>
                    <span
                        className={`transfer-group-detail ${group.status}`}
                        title={detailParts.join(" · ")}
                    >
                        {detailParts.join(" · ")}
                    </span>
                    <div className="row-actions">
                        {onPrioritize && !isBusy && group.status === "waiting" && (
                            <button className="round-button" type="button" title="优先传输" aria-label="优先传输"
                                onClick={() => onPrioritize(group.children.filter(item => item.status === "waiting").map(item => item.id))}>
                                <ArrowUpToLine size={16} />
                            </button>
                        )}
                        {isBusy ? (
                            <span
                                className={`recovery-indicator${
                                    isDiscarding
                                        ? " discarding-indicator"
                                        : ""
                                }`}
                                role="status"
                                aria-label={
                                    isDiscarding
                                        ? "正在移除文件夹恢复任务"
                                        : "正在恢复文件夹传输"
                                }
                            >
                                <LoaderCircle
                                    className="recovery-spinner"
                                    size={18}
                                />
                            </span>
                        ) : isTerminal ? (
                            <>
                                {isComplete &&
                                    group.direction === "receive" &&
                                    group.targetDest && (
                                        <button
                                            className="round-button"
                                            type="button"
                                            aria-label="打开保存位置"
                                            title="打开保存位置"
                                            onClick={() =>
                                                onOpenLocation?.(
                                                    group.targetDest as string,
                                                )
                                            }
                                        >
                                            <FolderOpen size={17} />
                                        </button>
                                    )}
                                {isComplete && (
                                    <span
                                        className="complete-mark"
                                        aria-label="已完成"
                                    >
                                        <Check size={19} />
                                    </span>
                                )}
                                {isFailed && (
                                    <span
                                        className="failed-mark"
                                        aria-label="包含失败文件"
                                    >
                                        <AlertTriangle size={18} />
                                    </span>
                                )}
                                <button
                                    className="round-button danger"
                                    type="button"
                                    aria-label={
                                        isCanceled
                                            ? "移除已取消文件夹任务"
                                            : "移除文件夹任务"
                                    }
                                    onClick={() =>
                                        onRemove(
                                            group.children.map(
                                                (child) => child.id,
                                            ),
                                        )
                                    }
                                >
                                    <X size={18} />
                                </button>
                            </>
                        ) : (
                            <>
                                {groupActions.primaryAction === "pause" ? (
                                    <button
                                        className="round-button"
                                        type="button"
                                        aria-label="暂停文件夹传输"
                                        onClick={() =>
                                            onPause(groupActions.pauseIds)
                                        }
                                    >
                                        <Pause size={17} />
                                    </button>
                                ) : groupActions.primaryAction === "resume" ? (
                                    <button
                                        className="round-button"
                                        type="button"
                                        aria-label="继续文件夹传输"
                                        onClick={() =>
                                            onResume(groupActions.resumeIds)
                                        }
                                    >
                                        <Play size={17} />
                                    </button>
                                ) : null}
                                {!groupActions.isDisabled &&
                                groupActions.cancelIds.length > 0 ? (
                                    <button
                                        className="round-button danger"
                                        type="button"
                                        aria-label="取消文件夹传输"
                                        onClick={() =>
                                            onCancel(groupActions.cancelIds)
                                        }
                                    >
                                        <X size={18} />
                                    </button>
                                ) : !groupActions.isDisabled &&
                                  groupActions.removeIds.length > 0 ? (
                                    <button
                                        className="round-button danger"
                                        type="button"
                                        aria-label="移除中断的文件夹任务"
                                        onClick={() =>
                                            onRemove(groupActions.removeIds)
                                        }
                                    >
                                        <X size={18} />
                                    </button>
                                ) : null}
                            </>
                        )}
                    </div>
                </div>
            </div>

            {isExpanded && (
                <div
                    className="transfer-group-children"
                    role="list"
                    aria-label={`${group.folderName}中的文件`}
                >
                    {visibleChildren.map((child) => (
                        <div
                            className={`transfer-group-child ${child.status}`}
                            role="listitem"
                            key={child.id}
                            onContextMenu={event => contextMenu(event, [copyAction("复制文件名", child.fileName)])}
                        >
                            <FileGlyph name={child.fileName} size={15} />
                            <div className="transfer-group-child-meta">
                                <strong title={child.fileName}>
                                    <FileLabel name={child.fileName} />
                                </strong>
                                <span
                                    className={
                                        child.status === "failed"
                                            ? "file-error-message"
                                            : child.status === "interrupted" &&
                                                child.errorMessage
                                              ? "file-recovery-message"
                                            : undefined
                                    }
                                    title={child.errorMessage}
                                >
                                    {(child.status === "failed" ||
                                        child.status === "interrupted") &&
                                    child.errorMessage
                                        ? child.errorMessage
                                        : child.size}
                                </span>
                            </div>
                            <div className="transfer-group-child-progress">
                                <div className="mini-progress-track">
                                    <i
                                        className={child.status}
                                        style={{ width: `${child.progress}%` }}
                                    />
                                </div>
                                <span>{child.progress}%</span>
                            </div>
                            <span
                                className={`transfer-group-child-status ${child.status}`}
                            >
                                {child.isDiscarding
                                    ? "移除中"
                                    : child.isRecovering
                                      ? "恢复中"
                                      : child.status === "interrupted" &&
                                          child.retryable === false
                                        ? "无法恢复"
                                        : statusText[child.status]}
                            </span>
                        </div>
                    ))}
                    {group.children.length > visibleChildren.length && (
                        <p className="transfer-group-child-limit">
                            已优先显示前 {visibleChildren.length} 个文件，其余{" "}
                            {group.children.length - visibleChildren.length} 个任务未展开显示
                        </p>
                    )}
                </div>
            )}
        </article>
    );
}
