import {
    AlertTriangle,
    Check,
    ChevronDown,
    ChevronRight,
    FileText,
    Folder,
    FolderOpen,
    Pause,
    Play,
    X,
} from "lucide-react";
import { useState } from "react";
import type { TransferFolderEntry } from "../transfer-queue-model";
import { formatSize } from "./FilePicker";
import type { TransferStatus } from "./TransferItem";

type TransferGroupItemProps = {
    group: TransferFolderEntry;
    onPause: (target: string | string[]) => void;
    onResume: (target: string | string[]) => void;
    onCancel: (target: string | string[]) => void;
    onRemove: (target: string | string[]) => void;
    onOpenLocation?: (path: string) => void;
};

const statusText: Record<TransferStatus, string> = {
    waiting: "等待中",
    running: "传输中",
    paused: "已暂停",
    complete: "已完成",
    failed: "失败待处理",
    canceled: "已取消",
};

function isActiveStatus(status: TransferStatus) {
    return status === "waiting" || status === "running" || status === "paused";
}

export function TransferGroupItem({
    group,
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
    const isTerminal = group.children.every(
        (child) => !isActiveStatus(child.status),
    );
    const canPause = group.children.some(
        (child) => child.status === "waiting" || child.status === "running",
    );
    const canResume = group.children.some(
        (child) => child.status === "paused",
    );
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
    const visibleChildren = isExpanded
        ? [
              ...group.children.filter((child) => child.status === "failed"),
              ...group.children.filter((child) => child.status !== "failed"),
          ].slice(0, 200)
        : [];

    return (
        <article className={`transfer-group-item ${group.status}`}>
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
                    <Folder size={23} strokeWidth={2} />
                </span>

                <div className="transfer-group-content">
                    <div className="transfer-group-meta">
                        <strong title={group.folderName}>{group.folderName}</strong>
                        <span>
                            {group.fileCount} 个文件 · {formatSize(group.totalBytes)} · {directionText}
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
                        {statusText[group.status]}
                    </span>
                    <span
                        className={`transfer-group-detail ${group.status}`}
                        title={detailParts.join(" · ")}
                    >
                        {detailParts.join(" · ")}
                    </span>
                    <div className="row-actions">
                        {isTerminal ? (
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
                                {canResume ? (
                                    <button
                                        className="round-button"
                                        type="button"
                                        aria-label="继续文件夹传输"
                                        onClick={() =>
                                            onResume(
                                                group.children
                                                    .filter(
                                                        (child) =>
                                                            child.status ===
                                                            "paused",
                                                    )
                                                    .map((child) => child.id),
                                            )
                                        }
                                    >
                                        <Play size={17} />
                                    </button>
                                ) : (
                                    canPause && (
                                        <button
                                            className="round-button"
                                            type="button"
                                            aria-label="暂停文件夹传输"
                                            onClick={() =>
                                                onPause(
                                                    group.children
                                                        .filter(
                                                            (child) =>
                                                                child.status ===
                                                                    "waiting" ||
                                                                child.status ===
                                                                    "running",
                                                        )
                                                        .map(
                                                            (child) => child.id,
                                                        ),
                                                )
                                            }
                                        >
                                            <Pause size={17} />
                                        </button>
                                    )
                                )}
                                <button
                                    className="round-button danger"
                                    type="button"
                                    aria-label="取消文件夹传输"
                                    onClick={() =>
                                        onCancel(
                                            group.children
                                                .filter((child) =>
                                                    isActiveStatus(child.status),
                                                )
                                                .map((child) => child.id),
                                        )
                                    }
                                >
                                    <X size={18} />
                                </button>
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
                        >
                            <FileText size={15} />
                            <div className="transfer-group-child-meta">
                                <strong title={child.fileName}>
                                    {child.fileName}
                                </strong>
                                <span
                                    className={
                                        child.status === "failed"
                                            ? "file-error-message"
                                            : undefined
                                    }
                                    title={child.errorMessage}
                                >
                                    {child.status === "failed" &&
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
                                {statusText[child.status]}
                            </span>
                        </div>
                    ))}
                    {group.children.length > visibleChildren.length && (
                        <p className="transfer-group-child-limit">
                            已优先显示前 {visibleChildren.length} 个文件，其余{" "}
                            {group.children.length - visibleChildren.length} 个仍在后台正常传输
                        </p>
                    )}
                </div>
            )}
        </article>
    );
}
