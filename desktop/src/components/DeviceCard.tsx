import { useEffect, useRef, useState } from "react";
import { Check, HardDrive, Laptop, Smartphone, UploadCloud } from "lucide-react";
import type { Device } from "../types";

export const deviceIcons = { pc: Laptop, nas: HardDrive, smartphone: Smartphone };

type DeviceCardProps = {
    device: Device;
    selected: boolean;
    label: string;
    available: boolean;
    disabled: boolean;
    isDraggingFiles: boolean;
    onSelect: () => void;
    onQuickSend: (files?: File[]) => void;
};

export function DeviceCard({
    device, selected, label, available, disabled, isDraggingFiles,
    onSelect, onQuickSend,
}: DeviceCardProps) {
    const card = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (selected) card.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, [selected]);
    const [hover, setHover] = useState(false);
    const Icon = hover ? UploadCloud : deviceIcons[device.type];
    return (
        <button
            type="button"
            ref={card}
            className={hover ? "recipient dropping" : "recipient"}
            aria-pressed={selected}
            aria-disabled={!available || disabled}
            title={device.detail + (available ? " · 点击选择，拖入文件直接发送" : " · 设备离线")}
            onClick={() => available && !disabled && onSelect()}
            onDragOver={(event) => {
                event.preventDefault();
                const accept = available && !disabled &&
                    (isDraggingFiles || event.dataTransfer.types.includes("Files"));
                event.dataTransfer.dropEffect = accept ? "copy" : "none";
                setHover(accept);
            }}
            onDragLeave={() => setHover(false)}
            onDrop={(event) => {
                event.preventDefault();
                setHover(false);
                if (!available || disabled) return;
                const dropped = Array.from(event.dataTransfer.files);
                if (dropped.length) onQuickSend(dropped);
                else if (isDraggingFiles) onQuickSend();
            }}
        >
            <span className="device-icon"><Icon size={22} /></span>
            <span>
                <strong>{device.name}</strong>
                <small>{hover ? "松开发送" : label}</small>
            </span>
            {selected && <span className="checked"><Check size={12} strokeWidth={3} /></span>}
        </button>
    );
}
