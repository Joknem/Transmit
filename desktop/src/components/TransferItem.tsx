import type { LucideIcon } from "lucide-react";
import { AlertTriangle, Check, Pause, X } from "lucide-react";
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
};

type TransferItemProps = {
    transfer: TransferItemData;
    onCancel: (id: string) => void;
};

export function TransferItem({ transfer, onCancel }: TransferItemProps) {
    const Icon = transfer.icon;
    const isComplete = transfer.status === "complete";
    const isFailed = transfer.status === "failed";
    const statusText = {
        waiting: "等待中",
        running: "传输中",
        complete: "已完成",
        failed: "失败待处理",
    }[transfer.status];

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
                    <span>
                        {transfer.size} · 发送到 {transfer.targetName}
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
                    {transfer.speed}
                </span>
                <div className="row-actions">
                    {isComplete ? (
                        <span className="complete-mark" aria-label="已完成">
                            <Check size={19} />
                        </span>
                    ) : isFailed ? (
                        <>
                            <span
                                className="failed-mark"
                                aria-label="失败待处理"
                            >
                                <AlertTriangle size={18} />
                            </span>
                            <button
                                className="round-button danger"
                                type="button"
                                aria-label="移除失败任务"
                                onClick={() => onCancel(transfer.id)}
                            >
                                <X size={18} />
                            </button>
                        </>
                    ) : (
                        <>
                            <button
                                className="round-button"
                                type="button"
                                aria-label="暂停"
                            >
                                <Pause size={17} />
                            </button>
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
