import { useMemo, useState } from "react";
import { FolderOpen, RotateCcw, RotateCw, ScanSearch, Search, Trash2 } from "lucide-react";
import type { PeerDeliveryStatus, TransferHistoryItem } from "../../electron/ipc";
import { groupHistory, deviceKey, day, fileKind } from "../history-model";
import { DateFilter } from "./DateFilter";
import { HistoryRows } from "./HistoryRows";

type HistoryPanelProps = {
    entries: TransferHistoryItem[];
    deliveries: PeerDeliveryStatus[];
    isLoading: boolean;
    errorMessage: string | null;
    onScan: () => void;
    scanning: boolean;
    onRelink: (entry: TransferHistoryItem) => void;
    onRefresh: () => void;
    onClear: () => void;
    onOpenLogs: () => void;
    onReveal: (entry: TransferHistoryItem, open?: boolean) => void;
    receiptId?: string;
    children?: React.ReactNode;
};

type HistoryFilter = "all" | "send" | "receive" | "complete" | "failed";

export function HistoryPanel({
    entries, deliveries, isLoading, errorMessage, onRefresh, onClear, onOpenLogs, onReveal, children,
    onScan, scanning, onRelink, receiptId,
}: HistoryPanelProps) {
    const [focused, setFocused] = useState(receiptId);
    const [filter, setFilter] = useState<HistoryFilter>("all");
    const [query, setQuery] = useState("");
    const [date, setDate] = useState("");
    const [kind, setKind] = useState("");
    const [device, setDevice] = useState("");
    const [limit, setLimit] = useState(60);
    const filtered = !!(query || kind || date || device || filter !== "all");
    const highlighted = !filtered && focused ? entries.find(item => item.id === focused) : undefined;
    const devices = useMemo(() => new Map(entries.map(item => [deviceKey(item), item.targetName])), [entries]);
    const groups = useMemo(() => {
        const text = query.trim().toLowerCase();
        const other = groupHistory(entries.filter(item => item !== highlighted &&
            (!text || [item.fileName, item.destination, item.targetName, item.targetHost, item.localFile]
                .some(value => value?.toLowerCase().includes(text))) &&
            (!date || day(item.finishedAt) === date) && (!kind || fileKind(item) === kind) &&
            (!device || deviceKey(item) === device) &&
            (filter === "all" || item.direction === filter ||
                (filter === "failed" ? item.status !== "complete" : item.status === filter))
        ), deliveries);
        return highlighted ? [[highlighted], ...other] : other;
    }, [entries, deliveries, query, date, kind, device, filter, highlighted]);
    const filterOptions: [HistoryFilter, string][] = [
        ["all", "全部"], ["send", "发送"], ["receive", "接收"], ["complete", "成功"], ["failed", "未完成"],
    ];
    return <section className="content-panel history-panel">
        <div className="content-header history-header">
            <h1 className="page-title">传输记录</h1>
            <div className="history-actions">
                <button type="button" className="history-log-button" onClick={onScan} disabled={scanning}>
                    {scanning ? <RotateCw className="history-loading-icon" size={16} /> : <ScanSearch size={16} />}{scanning ? "扫描中…" : "扫描补录"}
                </button>
                <button type="button" className="history-log-button" title="打开日志目录" aria-label="打开日志目录" onClick={onOpenLogs}>
                    <FolderOpen size={16} /></button>
                <button type="button" className={"history-refresh-button" + (isLoading ? " is-loading" : "")} title="刷新" aria-label="刷新"
                    onClick={onRefresh} disabled={isLoading}><RotateCw size={16} /></button>
                <button type="button" className="history-clear-button" title="清空全部记录" aria-label="清空全部记录"
                    onClick={onClear} disabled={!entries.length || scanning}><Trash2 size={16} /></button>
            </div>
        </div>
        {children}
        <div className="record-tools" onChangeCapture={() => setFocused(undefined)}>
            <div className="history-filters" role="group" aria-label="筛选传输记录">
                {filterOptions.map(([id, label]) => <button type="button" key={id}
                    className={filter === id ? "active" : ""} aria-pressed={filter === id}
                    onClick={() => { setFocused(undefined); setFilter(id); }}>{label}{id === "all" && <span>{entries.length}</span>}</button>)}
            </div>
            <div className="record-search"><Search size={15} />
                <input type="search" aria-label="搜索文件、设备或路径" placeholder="搜索文件、设备或路径" value={query}
                    onChange={event => setQuery(event.target.value)} />
            </div>
            <select aria-label="设备" title={devices.get(device) ?? "全部设备"} value={device} data-selected={!!device} onChange={event => setDevice(event.target.value)}>
                <option value="">全部设备</option>
                {[...devices].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <select aria-label="类型" value={kind} data-selected={!!kind} onChange={event => setKind(event.target.value)}>
                <option value="">全部类型</option>
                {["图片", "视频", "文档", "压缩包", "文件夹", "其他"].map(type => <option key={type}>{type}</option>)}
            </select>
            <DateFilter value={date} onChange={value => { setFocused(undefined); setDate(value); }} />
            <button type="button" className="reset-records" title="重置筛选" aria-label="重置筛选"
                disabled={!filtered && !focused} onClick={() => {
                    setFocused(undefined); setQuery(""); setDate(""); setKind(""); setDevice(""); setFilter("all");
                }}><RotateCcw size={15} /></button>
        </div>
        {errorMessage && <div className="history-error" role="alert">{errorMessage}</div>}
        {focused && !isLoading && !errorMessage && !filtered && (
            <div className="receipt-context" role="status">
                {highlighted ? "无法定位文件，已置顶对应记录" : "接收记录已清除或不可用"}
                <button type="button" onClick={() => setFocused(undefined)}>返回全部</button>
            </div>
        )}
        <div className="record-list" aria-label="传输历史列表">
            {groups.slice(0, limit).map(items => <HistoryRows key={items[0].id} highlighted={items[0] === highlighted} items={items} deliveries={deliveries}
                onReveal={onReveal} onRelink={onRelink} />)}
            {groups.length > limit && <button type="button" className="more-records"
                onClick={() => setLimit(limit + 60)}>显示更多</button>}
            {!groups.length && <p className="record-empty">{isLoading ? "加载中…" : "暂无相关记录"}</p>}
        </div>
    </section>;
}
