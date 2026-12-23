import { contextMenu, copyAction } from "./DeskOverlays";
import { FileLabel, FileGlyph, displayTime } from "./FileLabel";
import { useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Check, ChevronDown, Clock3,
    FolderOpen, FolderSearch, FolderX, X } from "lucide-react";
import { canOpenDownload, type PeerDeliveryStatus } from "../../electron/ipc";
import { batchSummary, entryState, fileKind, fromScan, groupName, type Entry } from "../history-model";
import { formatSize } from "./FilePicker";


function FileMark({ item, batch }: { item: Entry; batch: boolean }) {
    const ref = useRef<HTMLSpanElement>(null);
    const [image, setImage] = useState("");
    const kind = batch ? "文件夹" : fileKind(item);
    useEffect(() => {
        setImage("");
        if (kind !== "图片" || item.missing || item.direction !== "receive" || !ref.current ||
            !window.transmit || !item.localFile) return;
        let active = true;
        const observer = new IntersectionObserver(([entry]) => {
            if (!entry.isIntersecting) return;
            observer.disconnect();
            void window.transmit?.thumbnail(item.id).then(url => {
                if (active && url) setImage(url);
            }).catch(() => undefined);
        });
        observer.observe(ref.current);
        return () => { active = false; observer.disconnect(); };
    }, [kind, item.id, item.localFile, item.missing, item.direction]);
    return <span ref={ref} className="file-mark" data-kind={kind}>
        {image ? <img src={image} alt="" /> : <FileGlyph name={item.fileName} size={19} folder={kind === "文件夹"} />}
    </span>;
}

type Props = {
    items: Entry[];
    deliveries: PeerDeliveryStatus[];
    onReveal: (item: Entry, open?: boolean) => void;
    onRelink: (item: Entry) => void;
    compact?: boolean;
    highlighted?: boolean;
};

export function HistoryRows({ items, deliveries, onReveal, onRelink, compact, highlighted }: Props) {
    const [expanded, setExpanded] = useState(!!highlighted);
    const [limit, setLimit] = useState(40);
    const first = items[0];
    const received = first.direction === "receive";
    const batch = items.length > 1;
    const label = entryState(first, deliveries);
    const wait = ["等待领取", "已上传", "回执已过期", "领取未完成"].includes(label);
    const Status = wait ? Clock3 : first.status === "complete" ? Check : X;
    const Direction = received ? ArrowDownLeft : ArrowUpRight;
    const bytes = items.reduce((size, item) => size + item.totalBytes, 0);
    const missing = items.filter(item => item.missing).length;
    const unavailable = first.unavailable ? "路径暂不可访问" : "原路径不可用";
    const title = groupName(items);
    const source = fromScan(first) ? "来源未知" : (received ? "来自 " : "发至 ") + first.targetName;
    const canReveal = !missing && received && first.status === "complete" && first.destination && !first.missing;
    const canOpen = canReveal && !first.folderCount && first.localFile && canOpenDownload(first.localFile);
    const relink = !batch && first.missing && !first.folderCount && !fromScan(first);
    const action = batch ? "展开文件" : compact && canReveal ? "打开所在文件夹" : "查看详情";
    const time = new Date(first.finishedAt);
    const toggle = () => setExpanded(!expanded);
    return <div className="record-group" data-highlighted={highlighted || undefined}>
        <div className="record-line" onContextMenu={event => contextMenu(event, [
            !batch && !!canOpen && { label: "打开文件", run: () => onReveal(first, true) },
            !!canReveal && { label: "打开所在文件夹", run: () => onReveal(first) },
            relink && { label: "重新关联", run: () => onRelink(first) },
            !batch && copyAction("复制文件名", first.fileName),
            !batch && first.localFile && copyAction("复制完整路径", first.localFile),
            { label: expanded ? "收起" : batch ? "展开文件" : "查看详情", run: toggle },
        ])}>
            <button className="record-file" type="button" title={title + " · " + action}
                aria-expanded={!batch && compact && canReveal ? undefined : expanded}
                onClick={() => !batch && compact && canReveal ? onReveal(first) : toggle()}>
                <FileMark item={first} batch={batch} />
                <span className="record-copy">
                    <strong><FileLabel name={title} /></strong>
                    <span className="record-meta">
                        <span className={first.direction}><Direction size={13} />{source}</span>
                        <span>{first.folderCount ? first.folderCount + " 项 · " : ""}{formatSize(bytes)}</span>
                        {missing > 0 && <span className="path-issue" title={batch ? missing + " 项原路径不可用" : unavailable}>
                            <FolderX size={14} aria-label={batch ? missing + " 项原路径不可用" : unavailable} />{batch && !compact && missing + " 项不可用"}
                        </span>}
                    </span>
                </span>
            </button>
            <time dateTime={first.finishedAt} title={time.toLocaleString("zh-CN")}>
                {displayTime(first.finishedAt)}
            </time>
            <span className={"record-state " + (wait ? "waiting" : fromScan(first) ? "scanned" : first.status)}>
                <Status size={14} />{label}
            </span>
            {batch || (!canReveal && !relink) ?
                <button type="button" className="record-action" title={expanded ? "收起" : action} aria-label={expanded ? "收起" : action}
                    aria-expanded={expanded} onClick={toggle}><ChevronDown size={17} /></button> :
                <button type="button" className="record-action" onClick={() => relink ? onRelink(first) : onReveal(first)}
                    title={relink ? "重新关联" : "打开所在文件夹"} aria-label={relink ? "重新关联" : "打开所在文件夹"}>
                    {relink ? <FolderSearch size={17} /> : <FolderOpen size={17} />}
                </button>}
        </div>
        {!batch && !compact && first.errorMessage && <div className="record-error">{first.errorMessage}</div>}
        {expanded && <div className="record-detail">
            <div className="record-path">{fromScan(first) ? "目录补录" : first.targetHost}
                {first.destination && !first.destination.startsWith("phone://") && " · " + first.destination}
                {batch && " · " + batchSummary(items)}
                {first.missing && !batch && " · " + unavailable}
                {compact && first.errorMessage && " · " + first.errorMessage}
                {batch && canReveal && <button type="button" className="more-records"
                    onClick={() => onReveal(first)}>打开所在文件夹</button>}
                {canOpen && !batch && <button type="button" className="more-records"
                    onClick={() => onReveal(first, true)}>打开文件</button>}
            </div>
            {batch && items.slice(0, limit).map(item => <HistoryRows key={item.id} items={[item]}
                deliveries={deliveries} onReveal={onReveal} onRelink={onRelink} compact={compact} />)}
            {batch && items.length > limit && <button className="more-records" type="button"
                onClick={() => setLimit(limit + 40)}>显示更多</button>}
        </div>}
    </div>;
}
