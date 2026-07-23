import { HardDrive, Laptop, Smartphone, UploadCloud } from "lucide-react";
import type { Device } from "../types";

type DeviceCardProps = {
    device: Device;
    canReceiveFiles: boolean;
    isDraggingFiles: boolean;
    onOpenConfig: () => void;
    onSendToDevice: () => void;
    isDragOver: boolean;
    isDimmed: boolean;
    onDragEnter: () => void;
    onDragLeave: () => void;
};

export function DeviceCard({
    device,
    canReceiveFiles,
    isDraggingFiles,
    onOpenConfig,
    onSendToDevice,
    isDragOver,
    isDimmed,
    onDragEnter,
    onDragLeave,
}: DeviceCardProps) {
    const iconMap = {
        pc: Laptop,
        nas: HardDrive,
        smartphone: Smartphone,
    };
    const Icon = isDragOver ? UploadCloud : iconMap[device.type];
    const stateText = isDragOver
        ? "释放发送"
        : isDraggingFiles && canReceiveFiles
          ? "可接收文件"
          : canReceiveFiles
            ? "点击发送"
          : device.state;
    const stateClassName =
        isDragOver || canReceiveFiles
            ? "available"
            : device.state === "在线"
              ? "online"
              : "offline";

    return (
        <article
            className={[
                "device-card",
                !isDraggingFiles ? "is-clickable" : "",
                !isDraggingFiles && canReceiveFiles ? "ready-to-send" : "",
                isDraggingFiles && canReceiveFiles ? "can-receive-files" : "",
                isDragOver ? "drag-over" : "",
                isDimmed ? "drag-dimmed" : "",
            ]
                .filter(Boolean)
                .join(" ")}
            role="button"
            tabIndex={isDraggingFiles ? -1 : 0}
            onClick={() => {
                if (!isDraggingFiles) {
                    if (canReceiveFiles) {
                        onSendToDevice();
                    } else {
                        onOpenConfig();
                    }
                }
            }}
            onKeyDown={(event) => {
                if (isDraggingFiles) {
                    return;
                }

                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    if (canReceiveFiles) {
                        onSendToDevice();
                    } else {
                        onOpenConfig();
                    }
                }
            }}
            onDragOver={(event) => {
                if (canReceiveFiles) {
                    event.preventDefault();
                }
            }}
            onDrop={(event) => {
                event.preventDefault();
                if (canReceiveFiles) {
                    onSendToDevice();
                }
            }}
            onDragEnter={() => {
                if (canReceiveFiles) {
                    onDragEnter();
                }
            }}
            onDragLeave={(event) => {
                if (!canReceiveFiles) {
                    return;
                }

                const nextTarget = event.relatedTarget;
                if (
                    nextTarget instanceof Node &&
                    event.currentTarget.contains(nextTarget)
                ) {
                    return;
                }

                onDragLeave();
            }}
        >
            <span className={`device-source ${device.source}`}>
                {device.source === "ssh-import" ? "SSH 导入" : "手动"}
            </span>
            <span className={`device-icon ${device.accent}`}>
                <Icon size={33} strokeWidth={1.8} />
            </span>
            <strong>{device.name}</strong>
            <small>
                {device.location
                    ? `${device.location}·${device.detail}`
                    : device.detail}
            </small>
            <span className="device-state">
                <i className={stateClassName} />
                {stateText}
            </span>
        </article>
    );
}
