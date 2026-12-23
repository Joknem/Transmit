import { useState } from "react";
import { Check, ChevronRight } from "lucide-react";
import type { PeerDeliveryStatus } from "../../electron/ipc";
import { deviceKey, groupHistory, type Entry } from "../history-model";
import { HistoryRows } from "./HistoryRows";

export function RecentTransfers({ entries, deliveries, recipient, onHistory, onRelink, onReveal }: {
    entries: Entry[];
    deliveries: PeerDeliveryStatus[];
    recipient?: { id: string; name: string } | null;
    onHistory: () => void;
    onRelink: (entry: Entry) => void;
    onReveal: (entry: Entry, open?: boolean) => void;
}) {
    const [only, setOnly] = useState(false);
    if (!entries.length) return null;
    const visible = only && recipient ? entries.filter(item => deviceKey(item) === recipient.id) : entries;
    const groups = groupHistory(visible, deliveries).slice(0, 3);
    return <section className="recent">
        <header className="line-heading">
            <h2>最近传输</h2>
            {recipient && <button className="filter-device" type="button" aria-pressed={only}
                onClick={() => setOnly(!only)}>{only && <Check size={13} />}<span>仅看 {recipient.name}</span></button>}
            <button type="button" onClick={onHistory}>查看全部 <ChevronRight size={14} /></button>
        </header>
        {groups.map(items => <HistoryRows key={items[0].id} items={items} compact deliveries={deliveries}
            onReveal={onReveal} onRelink={onRelink} />)}
        {!groups.length && <p className="record-empty">暂无相关记录</p>}
    </section>;
}
