import { ArrowDownLeft, ArrowUpRight, ChevronRight, FolderOpen } from "lucide-react";
import { relayStatus } from "../transfer-home";
import type { PeerDeliveryStatus, TransferHistoryItem } from "../../electron/ipc";
import { formatSize } from "./FilePicker";

export function RecentTransfers({ entries, deliveries = [], onHistory, onReveal }: {
    entries: TransferHistoryItem[];
    deliveries?: PeerDeliveryStatus[];
    onHistory: () => void;
    onReveal: (entry: TransferHistoryItem) => void;
}) {
    if (!entries.length) return null;
    return (
        <section className="recent">
            <header className="line-heading">
                <h2>最近传输</h2>
                <button type="button" onClick={onHistory}>查看全部 <ChevronRight size={14} /></button>
            </header>
            <div className="recent-list">
                {entries.slice(0, 3).map((entry) => {
                    const received = entry.direction === "receive";
                    const reveal = !entry.missing && received && entry.status === "complete" && entry.destination;
                    const Arrow = received ? ArrowDownLeft : ArrowUpRight;
                    return (
                        <button key={entry.id} type="button" className="recent-row"
                            title={entry.fileName + (reveal ? " · 打开所在文件夹" : " · 查看历史")}
                            onClick={() => reveal ? onReveal(entry) : onHistory()}>
                            <Arrow className={entry.direction} size={26} />
                            <strong>{entry.fileName}</strong>
                            <span>{received ? "来自" : "发至"} {entry.targetName}</span>
                            <span>{formatSize(entry.totalBytes)}</span>
                            <time dateTime={entry.finishedAt}>
                                {new Date(entry.finishedAt).toLocaleString("zh-CN", {
                                    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
                                })}
                            </time>
                            <span className={entry.missing ? "missing" : reveal ? "reveal" : entry.status}>
                                {entry.missing ? "无法定位" : reveal ? <><FolderOpen size={14} /> 定位</> :
                                    entry.status === "complete" ? relayStatus(entry, deliveries) ?? "已完成" :
                                    entry.status === "failed" ? "失败" : "已取消"}
                            </span>
                        </button>
                    );
                })}
            </div>
        </section>
    );
}
