import type { LucideIcon } from "lucide-react";
import { CheckCircle2 } from "lucide-react";

export type Device = {
  id: string;
  name: string;
  detail: string;
  state: string;
  selected?: boolean;
  icon: LucideIcon;
  accent: "blue" | "green" | "teal" | "indigo";
};

type DeviceCardProps = {
  device: Device;
};

export function DeviceCard({ device }: DeviceCardProps) {
  const Icon = device.icon;

  return (
    <button className={device.selected ? "device-card selected" : "device-card"} type="button">
      {device.selected ? <CheckCircle2 className="selected-check" size={23} /> : null}
      <span className={`device-icon ${device.accent}`}>
        <Icon size={33} strokeWidth={1.8} />
      </span>
      <strong>{device.name}</strong>
      <small>{device.detail}</small>
      <span className="device-state">
        <i className={device.state === "在线" ? "online" : "available"} />
        {device.state}
      </span>
    </button>
  );
}
