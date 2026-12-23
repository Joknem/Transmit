import type { PeerDeliveryStatus, TransferHistoryItem, PeerRoute, PeerSettings, TargetPayload } from "../electron/ipc";

type Target = Pick<TargetPayload, "id" | "state"> & { phoneId?: string };

export function selectRecipient<T extends Target>(
    devices: T[], preferred: string | null, peerId?: string,
) {
    // 离线时保留原目标，避免静默改发到其他在线设备。
    return devices.find((item) => item.id === preferred)
        ?? devices.find((item) => item.id === peerId)
        ?? (devices.length === 1 ? devices[0] : undefined);
}

export function recipientStatus(
    device: Target, devices: Target[], settings: PeerSettings | null, route: PeerRoute | null,
) {
    if (device.phoneId) return { label: device.state === "在线" ? "云端投递" : "云端离线", available: device.state === "在线" };
    if (device.id !== settings?.peerId) {
        return { label: device.state, available: device.state === "在线" };
    }
    if (route?.endpointId === device.id && !route.viaRelay) {
        return { label: "局域网直连", available: true };
    }
    if (route?.viaRelay && route.endpointId === settings.serverId) {
        const server = devices.find((item) => item.id === settings.serverId);
        return { label: server?.state === "在线" ? "云端中转" : "中转待检查", available: true };
    }
    return { label: "发送时检测路线", available: true };
}

export function transferShortcut(event: KeyboardEvent, blocked: boolean) {
    if (blocked || event.defaultPrevented || event.repeat || event.isComposing ||
        event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (/^[1-9]$/.test(event.key)) return "recipient";
    if (event.key === "Escape") return "clear";
    if (event.key === "Enter") return "send";
}

export function relayStatus(
    entry: TransferHistoryItem, deliveries: PeerDeliveryStatus[],
) {
    if (entry.direction !== "send" || entry.status !== "complete") return;
    if (entry.destination === "phone://pending") return "等待领取";
    if (entry.destination === "phone://received") return "已领取";
    if (entry.destination === "phone://expired") return "回执已过期";
    const match = entry.destination?.match(/\/\.transmit-relay-v1\/[AB]\/([^/]+)\.upload$/);
    if (!match) return;
    const receipt = deliveries.find((item) => item.outgoing && item.key === match[1]);
    if (!receipt) return "已上传";
    if (receipt.state === "received") return "对方已领取";
    return receipt.state === "held" ? "领取未完成" : "等待领取";
}
