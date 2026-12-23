import { contextMenu, copyAction } from "./DeskOverlays";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowRight, Folder, LoaderCircle, MoreHorizontal, Pencil } from "lucide-react";
import { completionParts, matchingFolders, nextOption, resolveAddress } from "../remote-path";

type Props = {
    current?: string;
    home?: string;
    parent?: string;
    busy: boolean;
    error: string | null;
    clearError: () => void;
    cancelNavigation: () => void;
    folders: (path: string) => Promise<string[]>;
    navigate: (path: string, typed?: boolean) => Promise<boolean>;
};

export function RemotePathBar({ current, home, parent, busy, error, clearError, cancelNavigation, folders, navigate }: Props) {
    const input = useRef<HTMLInputElement>(null);
    const edit = useRef<HTMLButtonElement>(null);
    const listId = useId();
    const ancestorId = useId();
    const ancestors = useRef<HTMLDivElement>(null);
    const [draft, setDraft] = useState<string | null>(null);
    const [suggest, setSuggest] = useState(false);
    const [composing, setComposing] = useState(false);
    const [selected, setSelected] = useState(-1);
    const [cycling, setCycling] = useState(false);
    const [result, setResult] = useState<{ path: string; names: string[]; message?: string }>();
    const [pending, setPending] = useState<"next" | "previous" | "up" | "down">();
    const editing = draft !== null;
    const parts = completionParts(draft ?? "", current, home);
    const showing = editing && suggest && !composing && !busy && !error;
    const directory = showing && !parts.shortcut ? parts.parent : undefined;
    const ready = directory !== undefined && result?.path === directory;
    const options = useMemo(() => ready && result
        ? matchingFolders(result.names, parts.partial) : [],
        [ready, result, parts.partial]);
    const option = options[selected];
    const visibleCount = Math.max(100, selected + 10);
    const value = cycling && option ? parts.prefix + option + "/" : draft ?? "";
    const segments = current?.split("/").filter(Boolean) ?? [];
    const collapsed = segments.length > 3 ? segments.length - 2 : 0;
    const shortcut = typeof window !== "undefined" && window.transmit?.platform === "darwin" ? "⌘ L" : "Ctrl + L";

    function resetSelection() {
        setSelected(-1);
        setCycling(false);
        setPending(undefined);
    }

    function begin() {
        if (busy) return;
        clearError();
        setDraft(current ?? "~");
        setSuggest(false);
        resetSelection();
        if (editing) requestAnimationFrame(() => input.current?.select());
    }

    function close() {
        setDraft(null);
        setSuggest(false);
        setComposing(false);
        resetSelection();
    }

    useEffect(() => {
        if (editing) {
            input.current?.focus();
            input.current?.select();
        }
    }, [editing]);

    const handleShortcut = useEffectEvent((event: globalThis.KeyboardEvent) => {
        if (busy || event.defaultPrevented || event.isComposing ||
            document.querySelector('[aria-modal="true"], :popover-open')) return;
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
            event.key.toLowerCase() === "l") {
            event.preventDefault();
            begin();
        } else if (event.altKey && event.key === "ArrowUp" && parent) {
            event.preventDefault();
            close();
            void navigate(parent);
        }
    });
    useEffect(() => {
        const listener = (event: globalThis.KeyboardEvent) => handleShortcut(event);
        window.addEventListener("keydown", listener);
        return () => window.removeEventListener("keydown", listener);
    }, []);

    const read = useEffectEvent((path: string) => folders(path));
    useEffect(() => {
        let stale = false;
        setResult(undefined);
        if (!directory) return;
        // Only a change of parent directory needs a remote lookup. Ignore
        // results from previous paths, even if the server replies out of order.
        const timer = setTimeout(() => {
            read(directory).then(names => {
                if (!stale) setResult({ path: directory, names });
            }).catch(() => {
                if (!stale) setResult({ path: directory, names: [], message: "无法读取候选目录" });
            });
        }, directory === current ? 0 : 160);
        return () => { stale = true; clearTimeout(timer); };
    }, [directory, current]);

    function update(text: string) {
        clearError();
        setDraft(text);
        setSuggest(true);
        resetSelection();
    }

    function choose(direction: NonNullable<typeof pending>) {
        const tab = direction === "next" || direction === "previous";
        if (tab && (parts.shortcut || (!suggest && draft === current && !draft?.endsWith("/")))) {
            update((draft ?? "") + "/");
            return;
        }
        if (!ready) {
            setSuggest(true);
            setPending(direction);
            return;
        }
        setPending(undefined);
        if (!options.length) return;
        const index = tab && option && !cycling ? selected :
            nextOption(selected, options.length, direction === "previous" || direction === "up");
        if (tab && options.length === 1) {
            update(parts.prefix + options[0] + "/");
        } else {
            setSelected(index);
            setCycling(tab || cycling);
        }
    }

    const applyPending = useEffectEvent(choose);
    useEffect(() => {
        if (ready && pending) applyPending(pending);
    }, [ready, pending]);
    useEffect(() => {
        if (option) document.getElementById(listId + "-" + selected)?.scrollIntoView({ block: "nearest" });
    }, [listId, option, selected]);
    useEffect(() => {
        if (cycling && input.current) input.current.setSelectionRange(value.length, value.length);
    }, [cycling, value]);

    async function submit() {
        if (busy || !value.trim()) return;
        const address = option ? parts.prefix + option + "/" : value;
        setDraft(address);
        setSuggest(false);
        resetSelection();
        if (await navigate(resolveAddress(address, current, home), true)) close();
        else input.current?.focus();
    }

    function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
        if (composing || event.nativeEvent.isComposing || (busy && event.key !== "Escape")) return;
        if (event.key === "Escape") {
            if (busy) cancelNavigation();
            clearError();
            close();
            requestAnimationFrame(() => edit.current?.focus({ preventScroll: true }));
        } else if (event.key === "Enter") {
            void submit();
        } else if (event.key === "Tab") {
            if (error || (ready && !options.length)) return;
            choose(event.shiftKey ? "previous" : "next");
        } else if (!event.altKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            if (!error && !parts.shortcut) choose(event.key === "ArrowUp" ? "up" : "down");
        } else {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
                if (cycling) setDraft(value);
                resetSelection();
            }
            return;
        }
        event.preventDefault();
    }

    if (!editing) return <div className="remote-address">
        <div className="remote-breadcrumbs" title={current} onDoubleClick={event => {
            if (event.target === event.currentTarget || (event.target as Element).tagName === "I") begin();
        }}>
            {current === "/" && <span>/</span>}
            {collapsed > 0 && <button type="button" className="ancestor-trigger" disabled={busy}
                aria-label="上级目录列表" title="上级目录列表" popoverTarget={ancestorId}>
                <MoreHorizontal size={16} />
            </button>}
            {segments.slice(collapsed).map((segment, index) => {
                const path = "/" + segments.slice(0, collapsed + index + 1).join("/");
                return <span key={path}>
                    {collapsed + index > 0 && <i>/</i>}
                    <button type="button" title={path} disabled={busy} onContextMenu={event => contextMenu(event, [copyAction("复制完整路径", path), copyAction("复制目录名", segment)])} onClick={() => void navigate(path)}>
                        {segment}
                    </button>
                </span>;
            })}
        </div>
        {collapsed > 0 && <div id={ancestorId} ref={ancestors} className="ancestor-menu" popover="auto">
            {segments.slice(0, collapsed).map((name, index) => {
                const path = "/" + segments.slice(0, index + 1).join("/");
                return <button key={path} type="button" disabled={busy} title={path} onClick={() => {
                    ancestors.current?.hidePopover?.();
                    void navigate(path);
                }}>
                    <Folder size={15} /><span>{name}</span>
                </button>;
            })}
        </div>}
        <button type="button" className="edit-address" ref={edit} disabled={busy}
            onContextMenu={event => current && contextMenu(event, [copyAction("复制完整路径", current)])}
            onClick={begin} aria-label="编辑远端路径" title={"编辑路径 · " + shortcut}>
            <Pencil size={14} />
        </button>
    </div>;

    return <div className="remote-address editing" data-error={!!error}>
        <input ref={input} role="combobox" aria-label="远端路径" autoComplete="off" spellCheck={false}
            placeholder="输入远端路径" aria-autocomplete="list" aria-expanded={!!options.length}
            aria-controls={options.length ? listId : undefined}
            aria-activedescendant={option ? listId + "-" + selected : undefined}
            aria-invalid={!!error} readOnly={busy} value={value}
            onChange={event => update(event.target.value)} onKeyDown={onKeyDown}
            onPaste={event => {
                const field = event.currentTarget;
                if (busy || field.selectionStart !== 0 || field.selectionEnd !== field.value.length) return;
                // Windows Explorer's "Copy as path" wraps the path in double quotes.
                const path = event.clipboardData.getData("text/plain").trim();
                if (/^"[^"\r\n]+"$/.test(path)) {
                    event.preventDefault();
                    update(path.slice(1, -1));
                }
            }}
            onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
            onBlur={() => { if (!busy) { clearError(); close(); } }} />
        <button type="button" className="go-address" title="前往 · Enter" aria-label="前往目录"
            disabled={busy || !value.trim()} tabIndex={-1} onMouseDown={event => event.preventDefault()}
            onClick={() => void submit()}><ArrowRight size={16} /></button>
        {options.length > 0 && <div className="address-options" role="listbox" id={listId}
            aria-label="候选目录" onMouseDown={event => event.preventDefault()}>
            {options.slice(0, visibleCount).map((name, index) => (
                <div role="option" id={listId + "-" + index} key={name} aria-selected={index === selected}
                    aria-posinset={index + 1} aria-setsize={options.length} title={name} onClick={() => { update(parts.prefix + name + "/"); input.current?.focus(); }}>
                    <Folder size={15} /><span>{name}</span>
                </div>
            ))}
        </div>}
        {(error || (directory && !options.length)) && <div className="address-tip" role="status">
            {error || (ready ? result?.message || "没有匹配的文件夹" : <><LoaderCircle size={14} className="history-loading-icon" />读取目录中</>)}
        </div>}
    </div>;
}
