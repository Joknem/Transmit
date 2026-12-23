import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DateFilter, monthGrid, shiftMonth } from "../src/components/DateFilter";
import { HistoryPanel } from "../src/components/HistoryPanel";
import { TargetConfigPanel } from "../src/components/TargetConfigPanel";

const noop = () => {};

describe("历史日期筛选", () => {
    it("周一开始，跨年仍是连续的本地自然日", () => {
        const grid = monthGrid(new Date(2025, 0, 1));
        expect(grid).toHaveLength(42);
        expect(grid[0]).toEqual(new Date(2024, 11, 30, 12));
        expect(grid[41]).toEqual(new Date(2025, 1, 9, 12));
        expect(monthGrid(new Date(2024, 0, 31))[0]).toEqual(new Date(2024, 0, 1, 12));
    });

    it("月末翻页时停在目标月的最后一天", () => {
        expect(shiftMonth(new Date(2024, 0, 31), 1)).toEqual(new Date(2024, 1, 29, 12));
        expect(shiftMonth(new Date(2025, 2, 31), -1)).toEqual(new Date(2025, 1, 28, 12));
        expect(shiftMonth(new Date(2024, 11, 17), 1)).toEqual(new Date(2025, 0, 17, 12));
    });

    it("选中值可读，日期网格只有一个 Tab 入口", () => {
        const html = renderToStaticMarkup(<DateFilter value="2024-02-29" onChange={noop} />);
        expect(html).toContain("2024/02/29");
        expect(html).toContain('popover="auto"');
        expect(html.match(/tabindex="0"/gi)).toHaveLength(1);
    });

    it("空历史保留筛选和禁用的重置操作", () => {
        const html = renderToStaticMarkup(<HistoryPanel entries={[]} deliveries={[]} errorMessage={null}
            isLoading={false} scanning={false} onRefresh={noop} onScan={noop} onClear={noop}
            onOpenLogs={noop} onReveal={noop} onRelink={noop} />);
        expect(html).toContain("全部日期");
        expect(html).toContain("全部设备");
        expect(html).toContain("全部类型");
        expect(html).toMatch(/aria-label="重置筛选"[^>]*disabled/);
    });
});

it("通知定位失败时，目标在分组和分页外单独置顶并展开", () => {
    const entries = Array.from({ length: 65 }, (_, i) => ({
        id: "phone-" + i, taskId: "task-" + i, fileName: "test-" + i + ".txt",
        targetId: "phone", targetHost: "test", targetName: "手机",
        direction: "receive" as const, status: "complete" as const, totalBytes: 3, transferredBytes: 3,
        destination: "inbox", localFile: "inbox/test-" + i + ".txt", missing: i === 64,
        startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:01:00Z",
    }));
    const html = renderToStaticMarkup(<HistoryPanel receiptId="phone-64" entries={entries} deliveries={[]}
        errorMessage={null} isLoading={false} scanning={false} onRefresh={noop} onScan={noop}
        onClear={noop} onOpenLogs={noop} onReveal={noop} onRelink={noop} />);
    expect(html).toMatch(/data-highlighted="true".*test-64.txt.*aria-expanded="true".*原路径不可用/);
    expect(html).toContain("64 项");
    expect(html).toContain("重新关联");
});

describe("设备配置", () => {
    it("设备名称和类型相邻，连接信息和鉴权独立", () => {
        const html = renderToStaticMarkup(<TargetConfigPanel mode="create" isSaving={false}
            errorMessage={null} onClose={noop} onSave={noop} />);
        expect(html).toMatch(/设备名称.*设备类型.*主机地址.*端口.*SSH 鉴权/);
        expect(html).toContain("NAS");
        expect(html).toContain("手机");
        expect(html).toContain('aria-modal="true"');
    });
});
