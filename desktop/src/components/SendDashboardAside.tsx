import { useState, type CSSProperties } from "react";
import {
    ArrowDownLeft,
    ArrowUpRight,
    CheckCircle2,
    ChevronRight,
    Clock3,
    FileText,
    FolderOpen,
    Image,
    Laptop,
    LoaderCircle,
    Monitor,
    RefreshCw,
    XCircle,
} from "lucide-react";
import type {
    FilePickerLocation,
    TransferHistoryItem,
} from "../../electron/ipc";
import type { Device } from "../types";
import { formatSize } from "./FilePicker";

type SendDashboardAsideProps = {
    historyEntries: TransferHistoryItem[];
    isLoadingHistory: boolean;
    historyError: string | null;
    devices: Device[];
    isCheckingTargets: boolean;
    onViewHistory: () => void;
    onPickLocation: (location: FilePickerLocation) => Promise<void>;
    onRefreshTargets: () => void;
};

const locationOptions = [
    { location: "desktop", label: "桌面", Icon: Monitor },
    { location: "documents", label: "文档", Icon: FileText },
    { location: "pictures", label: "图片", Icon: Image },
] as const;

function formatRecentTime(value: string) {
    const date = new Date(value);
    const elapsed = Date.now() - date.getTime();

    if (!Number.isFinite(date.getTime())) {
        return "刚刚";
    }
    if (elapsed >= 0 && elapsed < 60_000) {
        return "刚刚";
    }
    if (elapsed >= 0 && elapsed < 60 * 60_000) {
        return `${Math.max(1, Math.floor(elapsed / 60_000))} 分钟前`;
    }

    const today = new Date();
    if (date.toDateString() === today.toDateString()) {
        return date.toLocaleTimeString("zh-CN", {
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
        });
    }

    return date.toLocaleDateString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
    });
}

function getRecentStatus(status: TransferHistoryItem["status"]) {
    if (status === "complete") {
        return { label: "已完成", Icon: CheckCircle2 };
    }
    if (status === "failed") {
        return { label: "失败", Icon: XCircle };
    }
    return { label: "已取消", Icon: Clock3 };
}

export function SendDashboardAside({
    historyEntries,
    isLoadingHistory,
    historyError,
    devices,
    isCheckingTargets,
    onViewHistory,
    onPickLocation,
    onRefreshTargets,
}: SendDashboardAsideProps) {
    const [pickingLocation, setPickingLocation] =
        useState<FilePickerLocation | null>(null);
    const recentEntries = historyEntries.slice(0, 3);
    const onlineCount = devices.filter(
        (device) => device.state === "在线",
    ).length;
    const offlineCount = devices.length - onlineCount;
    const onlineRatio =
        devices.length === 0 ? 0 : Math.round((onlineCount / devices.length) * 100);

    async function handlePickLocation(location: FilePickerLocation) {
        if (pickingLocation) {
            return;
        }
        setPickingLocation(location);
        try {
            await onPickLocation(location);
        } finally {
            setPickingLocation(null);
        }
    }

    return (
        <aside className="send-dashboard-aside" aria-label="发送概览">
            <section className="dashboard-card recent-transfers-card">
                <header className="dashboard-card-header">
                    <span>
                        <Clock3 size={16} />
                        <strong>最近传输</strong>
                    </span>
                    <button type="button" onClick={onViewHistory}>
                        查看全部
                        <ChevronRight size={13} />
                    </button>
                </header>

                <div className="recent-transfer-list">
                    {isLoadingHistory && recentEntries.length === 0 && (
                        <div className="dashboard-card-state">
                            <LoaderCircle className="is-spinning" size={18} />
                            正在读取记录
                        </div>
                    )}
                    {!isLoadingHistory &&
                        historyError &&
                        recentEntries.length === 0 && (
                        <div className="dashboard-card-state is-error">
                            暂时无法读取记录
                        </div>
                        )}
                    {!isLoadingHistory &&
                        !historyError &&
                        recentEntries.length === 0 && (
                            <div className="dashboard-card-state">
                                <Clock3 size={18} />
                                <span>
                                    <strong>还没有传输记录</strong>
                                    <small>完成的任务会出现在这里</small>
                                </span>
                            </div>
                        )}
                    {recentEntries.map((entry) => {
                        const DirectionIcon =
                            entry.direction === "receive"
                                ? ArrowDownLeft
                                : ArrowUpRight;
                        const { label, Icon: StatusIcon } = getRecentStatus(
                            entry.status,
                        );
                        return (
                            <button
                                className={`recent-transfer-row ${entry.status}`}
                                type="button"
                                key={entry.id}
                                onClick={onViewHistory}
                                title={`${entry.fileName} · ${label}`}
                            >
                                <span className="recent-transfer-icon">
                                    <DirectionIcon size={17} />
                                </span>
                                <span className="recent-transfer-copy">
                                    <strong>{entry.fileName}</strong>
                                    <small>
                                        {formatSize(entry.totalBytes)}
                                        <i>·</i>
                                        {entry.direction === "receive"
                                            ? `来自 ${entry.targetName}`
                                            : `发送到 ${entry.targetName}`}
                                    </small>
                                </span>
                                <span className="recent-transfer-meta">
                                    <StatusIcon size={14} />
                                    <time dateTime={entry.finishedAt}>
                                        {formatRecentTime(entry.finishedAt)}
                                    </time>
                                </span>
                            </button>
                        );
                    })}
                </div>
            </section>

            <section className="dashboard-card quick-locations-card">
                <header className="dashboard-card-header">
                    <span>
                        <FolderOpen size={16} />
                        <strong>常用位置</strong>
                    </span>
                </header>
                <div className="quick-location-grid">
                    {locationOptions.map(({ location, label, Icon }) => (
                        <button
                            type="button"
                            key={location}
                            disabled={pickingLocation !== null}
                            onClick={() => void handlePickLocation(location)}
                        >
                            <span>
                                {pickingLocation === location ? (
                                    <LoaderCircle
                                        className="is-spinning"
                                        size={18}
                                    />
                                ) : (
                                    <Icon size={18} />
                                )}
                            </span>
                            {label}
                        </button>
                    ))}
                </div>
            </section>

            <section className="dashboard-card device-overview-card">
                <header className="dashboard-card-header">
                    <span>
                        <Laptop size={16} />
                        <strong>设备概览</strong>
                    </span>
                    <button
                        type="button"
                        onClick={onRefreshTargets}
                        disabled={isCheckingTargets}
                        aria-label="刷新设备状态"
                        title="刷新设备状态"
                    >
                        <RefreshCw
                            className={isCheckingTargets ? "is-spinning" : ""}
                            size={14}
                        />
                    </button>
                </header>
                <div className="device-overview-body">
                    <div className="device-count online">
                        <span>在线</span>
                        <strong>{onlineCount}</strong>
                    </div>
                    <div className="device-count offline">
                        <span>离线</span>
                        <strong>{offlineCount}</strong>
                    </div>
                    <div
                        className="device-ratio"
                        role="img"
                        aria-label={`在线设备占 ${onlineRatio}%`}
                        style={
                            {
                                "--online-ratio": `${onlineRatio}%`,
                            } as CSSProperties
                        }
                    >
                        <span>{devices.length}</span>
                        <small>台设备</small>
                    </div>
                </div>
            </section>
        </aside>
    );
}
