import { useEffect, useState } from "react";
import type { TaskProgress } from "../electron/ipc";
import type { TransferItemData } from "./components/TransferItem";
import type { PickedFile } from "./types";
import { queueTotals } from "./transfer-queue-model";

export function useQuickHeight(compact: boolean, picked: PickedFile[], modal: boolean) {
    useEffect(() => {
        if (!compact || !window.transmit?.layoutQuick) return;
        const line = document.querySelector<HTMLElement>(".compact-mode .target-line");
        const rows = new Set(picked.map(file => file.folderGroupId ?? file.id)).size;
        const resize = () => window.transmit?.layoutQuick({
            rows, modal, extra: Math.max(0, (line?.offsetHeight ?? 54) - 54),
        });
        resize();
        if (!line || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(resize);
        observer.observe(line);
        return () => observer.disconnect();
    }, [compact, picked, modal]);
}

export function progressState(items: TransferItemData[], error: boolean): TaskProgress {
    const { percent, pending, problems } = queueTotals(items);
    if (error || problems) return { mode: "error", value: Math.max(.01, percent / 100) };
    if (!pending) return { mode: "none", value: 0 };
    if (!items.some(item => ["running", "waiting", "verifying"].includes(item.status))) {
        return { mode: "paused", value: Math.max(.01, percent / 100) };
    }
    return percent ? { mode: "normal", value: percent / 100 } : { mode: "indeterminate", value: 0 };
}

export function useQueueFeedback(items: TransferItemData[], error: boolean, expanded: boolean) {
    const [visible, setVisible] = useState(false);
    const [settled, setSettled] = useState(false);
    const { mode, value } = progressState(items, error);
    const running = mode === "normal" || mode === "indeterminate";
    const urgent = mode === "paused" || mode === "error" || (expanded && !!items.length);
    const empty = !items.length;
    useEffect(() => {
        if (empty) setVisible(false);
        else if (urgent) setVisible(true);
        else if (running) {
            const timer = setTimeout(() => setVisible(true), 300);
            return () => clearTimeout(timer);
        }
    }, [empty, urgent, running]);
    useEffect(() => {
        if (!running) { setSettled(false); return; }
        const timer = setTimeout(() => setSettled(true), 1800);
        return () => clearTimeout(timer);
    }, [running]);
    const show = visible || urgent;
    useEffect(() => {
        window.transmit?.taskProgress?.(show ? { mode, value } : { mode: "none", value: 0 });
    }, [show, mode, value]);
    return { show, settled };
}

export function restoreSelection(original: PickedFile[], removed: Set<string>, current: PickedFile[]) {
    const kept = new Set(current.map(file => file.id));
    const present = new Set(current.map(file => file.path));
    const restored = original.filter(file => kept.has(file.id) || (removed.has(file.id) && !present.has(file.path)));
    const ids = new Set(restored.map(file => file.id));
    return [...restored, ...current.filter(file => !ids.has(file.id))];
}
