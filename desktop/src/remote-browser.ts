import type { RemoteDirectoryEntry as Entry } from "../electron/ipc";

export type SortKey = "name" | "size" | "modifiedAt";
export type Order = { key: SortKey; descending: boolean };
export type View = { query: string; kind: string; hidden: boolean; order: Order };
export const initialView: View = {
    query: "", kind: "", hidden: false, order: { key: "name", descending: false },
};

const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

function kindOf(file: Entry) {
    if (file.type === "directory") return "文件夹";
    if (/\.(png|jpe?g|bmp|gif|webp|heic|tiff?|svg)$/i.test(file.name)) return "图片";
    if (/\.(docx?|pptx?|xlsx?|pdf|txt|md|rtf)$/i.test(file.name)) return "文档";
    if (/\.(zip|rar|7z|gz|tar|xz|bz2)$/i.test(file.name)) return "压缩包";
    if (/\.(csv|json|py|m|mat|ipynb|npy|npz|dat|xml|ya?ml|toml|ts|js|cpp|c|h)$/i.test(file.name)) return "代码与数据";
    return "其他";
}

export function visibleEntries(entries: Entry[], { order, query, hidden, kind }: View) {
    const search = query.trim().normalize().toLowerCase();
    return entries.filter(entry => {
        if (!hidden && /^(\.|~\$)|\.transmit-[\da-f-]+\.part$/i.test(entry.name)) return false;
        if (kind && kind !== kindOf(entry)) return false;
        return !search || entry.name.normalize().toLowerCase().includes(search);
    }).sort((a, b) => {
        if (order.key === "name" && a.type !== b.type) return a.type === "directory" ? -1 : 1;
        if (order.key === "size" && a.type !== b.type) return a.type === "directory" ? 1 : -1;
        const names = collator.compare(a.name, b.name);
        const diff = order.key === "modifiedAt"
            ? (Date.parse(a.modifiedAt ?? "") || 0) - (Date.parse(b.modifiedAt ?? "") || 0)
            : order.key === "size" ? a.size - b.size : names;
        return (order.descending ? -diff : diff) || names;
    });
}

export type Visit = { path: string; top: number };
export type Trail = { back: Visit[]; forward: Visit[] };
export const initialTrail: Trail = { back: [], forward: [] };

export function leaveDirectory(trail: Trail, from: Visit, move?: keyof Trail): Trail {
    const next = (list: Visit[]) => [from, ...list.slice(0, 49)];
    if (move === "back") return { back: trail.back.slice(1), forward: next(trail.forward) };
    if (move === "forward") return { back: next(trail.back), forward: trail.forward.slice(1) };
    return { back: next(trail.back), forward: [] };
}

export function selectRange(entries: Entry[], selected: Set<string>, from: string | undefined, to: string) {
    const start = entries.findIndex(entry => entry.path === from);
    const end = entries.findIndex(entry => entry.path === to);
    const next = new Set(selected);
    if (start < 0 || end < 0) {
        if (next.has(to)) next.delete(to);
        else next.add(to);
    } else {
        entries.slice(Math.min(start, end), Math.max(start, end) + 1).forEach(entry => next.add(entry.path));
    }
    return next;
}
