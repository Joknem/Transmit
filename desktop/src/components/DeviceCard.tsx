import { contextMenu, copyAction } from "./DeskOverlays";
import { useEffect, useRef, useState } from "react";
import { Check, HardDrive, Laptop, Smartphone, UploadCloud } from "lucide-react";
import type { Device } from "../types";

export const deviceIcons = { pc: Laptop, nas: HardDrive, smartphone: Smartphone };

type DeviceCardProps = {
    device: Device;
    shortcut?: number;
    selected: boolean;
    label: string;
    available: boolean;
    disabled: boolean;
    isDraggingFiles: boolean;
    dragCount?: number;
    onEdit?: () => void;
    onSelect: () => void;
    onQuickSend: (files?: File[]) => void;
};

export function DeviceCard({
    device, shortcut, selected, label, available, disabled, isDraggingFiles, dragCount,
    onSelect, onQuickSend, onEdit,
}: DeviceCardProps) {
    const card = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (selected) card.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, [selected]);
    const [count, setCount] = useState(0);
    const hover = count > 0;
    const Icon = hover ? UploadCloud : deviceIcons[device.type];
    return (
        <button
            type="button"
            ref={card}
            className={hover ? "recipient dropping" : "recipient"}
            aria-keyshortcuts={shortcut?.toString()}
            aria-pressed={selected}
            aria-disabled={!available || disabled}
            title={device.name + " · " + label + " · " + device.detail + (available ? " · 点击选择，拖入文件直接发送" : " · 设备离线")}
            onContextMenu={event => contextMenu(event, [
                available && !disabled && { label: "选择收件设备", run: onSelect },
                copyAction("复制设备名称", device.name),
                !!onEdit && copyAction("复制主机地址", device.host),
                !!onEdit && !disabled && { label: "编辑设备", run: onEdit },
            ])}
            onClick={() => available && !disabled && onSelect()}
            onDragOver={(event) => {
                event.preventDefault();
                const accept = available && !disabled &&
                    (isDraggingFiles || event.dataTransfer.types.includes("Files"));
                event.dataTransfer.dropEffect = accept ? "copy" : "none";
                setCount(accept ? (isDraggingFiles ? dragCount : event.dataTransfer.items.length) || 1 : 0);
            }}
            onDragLeave={() => setCount(0)}
            onDrop={(event) => {
                event.preventDefault();
                setCount(0);
                if (!available || disabled) return;
                const dropped = Array.from(event.dataTransfer.files);
                if (dropped.length) onQuickSend(dropped);
                else if (isDraggingFiles) onQuickSend();
            }}
        >
            <span className="device-icon">{shortcut && !hover ? <kbd>{shortcut}</kbd> : <Icon size={22} />}</span>
            <span>
                <strong>{device.name}</strong>
                <small aria-label={label}>{hover ? (count > 1 ? `松开发送 ${count} 项` : "松开发送") : !available ? label : ""}</small>
            </span>
            {selected && <span className="checked"><Check size={12} strokeWidth={3} /></span>}
        </button>
    );
}
