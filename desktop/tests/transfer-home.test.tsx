import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FileText } from "lucide-react";
import { relayStatus, recipientStatus, selectRecipient, transferShortcut } from "../src/transfer-home";
import { TransferQueuePanel } from "../src/components/TransferQueuePanel";
import { DeviceCard } from "../src/components/DeviceCard";
import { DirectInbox } from "../src/components/DirectInbox";
import { RecentTransfers } from "../src/components/RecentTransfers";
import type { TransferItemData } from "../src/components/TransferItem";
import type { TransferHistoryItem } from "../electron/ipc";

const mac = { id: "mac", state: "离线" } as const;
const server = { id: "server", state: "在线" } as const;
const settings = { peerId: mac.id, serverId: server.id, side: "A", inbox: "/tmp" } as const;
const devices = [mac, server];

describe("互传目标", () => {
    it("优先选择上次目标，其次为配对电脑或唯一设备", () => {
        expect(selectRecipient(devices, server.id, mac.id)).toBe(server);
        expect(selectRecipient(devices, "deleted", mac.id)).toBe(mac);
        expect(selectRecipient([server], null)).toBe(server);
        expect(selectRecipient(devices, null)).toBeUndefined();
    });

    it("设备离线不静默改发其他设备", () => {
        expect(selectRecipient(devices, mac.id)).toBe(mac);
        expect(recipientStatus(mac, devices, null, null).available).toBe(false);
    });

    it("允许离线配对电脑走中转，区分预计路线和实际可达性", () => {
        const relay = { endpointId: server.id, viaRelay: true, host: "relay" };
        expect(recipientStatus(mac, devices, settings, relay)).toEqual({ available: true, label: "云端中转" });
        expect(recipientStatus(mac, [mac], settings, relay).label).toBe("中转待检查");
        expect(recipientStatus(mac, devices, settings, null).label).toBe("发送时检测路线");
        expect(recipientStatus(mac, devices, settings, {
            endpointId: mac.id, viaRelay: false, host: "local",
        }).label).toBe("局域网直连");
    });

    it("输入、弹窗、组合键、输入法确认及按键重复均不触发发送", () => {
        const enter = { key: "Enter" } as KeyboardEvent;
        expect(transferShortcut(enter, false)).toBe("send");
        expect(transferShortcut({ ...enter, key: "Escape" }, false)).toBe("clear");
        expect(transferShortcut(enter, true)).toBeUndefined();
        for (const flag of ["repeat", "isComposing", "altKey", "metaKey", "ctrlKey", "shiftKey", "defaultPrevented"]) {
            expect(transferShortcut({ ...enter, [flag]: true }, false)).toBeUndefined();
        }
    });
});

const noop = () => {};
function queue(status?: TransferItemData["status"], errorMessage: string | null = null) {
    const transfers: TransferItemData[] = status ? [{
        id: "a", fileName: "sample.txt", targetId: "mac", targetHost: "local", targetName: "Mac", direction: "send",
        totalBytes: 10, transferredBytes: 5, speedBytesPerSecond: 0,
        size: "10 B", speed: "0 B/s", progress: 50, status, icon: FileText, color: "blue",
    }] : [];
    return renderToStaticMarkup(
        <TransferQueuePanel transfers={transfers} isExpanded showCompleted={false}
            errorMessage={errorMessage} onToggleExpanded={noop} onToggleCompleted={noop}
            onDismissError={noop} onPause={noop} onCancel={noop} onRemove={noop}
            onResume={noop} onOpenLocation={noop} />,
    );
}

describe("互传首页显示", () => {
    it("空闲、完成或取消后收起，保留错误和等待恢复的任务", () => {
        expect(queue()).toBe("");
        expect(queue("complete")).toBe("");
        expect(queue("canceled")).toBe("");
        expect(queue(undefined, "无法发送")).toContain("无法发送");
        expect(queue("interrupted")).toContain("继续中断的传输");
        expect(queue("running")).toContain("暂停传输");
    });

    it("设备卡按真实名称和类型渲染，只有选中的设备显示勾选", () => {
        const targets = [
            { id: "laptop", name: "工作电脑", type: "pc" },
            { id: "nas", name: "家庭存储", type: "nas" },
            { id: "mobile", name: "手机", type: "smartphone" },
        ] as const;
        const html = renderToStaticMarkup(<>{targets.map((target) => (
            <DeviceCard key={target.id} device={{ ...target, state: "在线", accent: "blue",
                source: "manual", detail: target.id, host: target.id }}
                selected={target.id === "nas"} available label="在线" disabled={false}
                isDraggingFiles={false} onSelect={noop} onQuickSend={noop} />
        ))}</>);
        for (const target of targets) expect(html).toContain(target.name);
        expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
        expect(html).not.toContain("Mac");
    });

    it("没有可信设备时禁用收件目录操作，保留已配置路径和重置入口", () => {
        const html = renderToStaticMarkup(<DirectInbox devices={[]} model={{
            status: { sources: [{ inbox: "/inbox", custom: true, peerId: "old-id" }], received: 0 },
            configError: "",
            busy: false, configure: async () => {},
        }} />);
        expect(html).toContain("未找到设备");
        expect(html).toContain("/inbox");
        expect(html).toMatch(/<select[^>]*disabled/);
        expect(html).toMatch(/<button[^>]*class="primary"[^>]*disabled/);
        expect(html).toContain("取消单独设置");
    });

    it("只展示三条最近记录，只有已完成的下载支持定位", () => {
        const base: TransferHistoryItem = {
            id: "a", taskId: "a", fileName: "a.pdf", direction: "receive",
            totalBytes: 12, transferredBytes: 12, targetId: "mac", targetName: "Mac",
            targetHost: "local", destination: "/inbox", status: "complete",
            startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:00:01Z",
        };
        const relay = { ...base, direction: "send" as const, destination: "/store/.transmit-relay-v1/B/key.upload" };
        const receipt = { outgoing: true, key: "key", title: "a.pdf", state: "received" as const };
        expect(relayStatus(relay, [])).toBe("已上传");
        expect(relayStatus(relay, [receipt])).toBe("对方已领取");
        expect(relayStatus(relay, [{ ...receipt, state: "held" }])).toBe("领取未完成");
        expect(relayStatus(relay, [{ ...receipt, state: "ready" }])).toBe("等待领取");
        expect(relayStatus(relay, [{ ...receipt, outgoing: false }])).toBe("已上传");
        const html = renderToStaticMarkup(<RecentTransfers deliveries={[]} onRelink={noop} onHistory={noop} onReveal={noop}
            entries={[base, { ...base, id: "b", status: "failed" },
                { ...base, id: "c", direction: "send" }, { ...base, id: "d", fileName: "d.pdf" }]} />);
        expect(html.match(/aria-label="打开所在文件夹"/g)).toHaveLength(1);
        expect(html).not.toContain("d.pdf");
    });
});
