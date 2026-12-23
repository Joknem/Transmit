export type ClipboardPasteShortcutEvent = Pick<
    KeyboardEvent,
    "altKey" | "ctrlKey" | "isComposing" | "key" | "metaKey" | "repeat"
>;

export function isClipboardPasteShortcut(
    event: ClipboardPasteShortcutEvent,
) {
    return (
        !event.altKey &&
        !event.isComposing &&
        !event.repeat &&
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "v"
    );
}

// Let Chromium expose native file lists first. Some screenshot tools only
// populate Electron's native clipboard, so keep a fallback for that shortcut.
export function listenForPaste(blocked: (target: EventTarget | null) => boolean, paste: (files: File[]) => void) {
    let fallback: number | undefined;
    function cancel() {
        window.clearTimeout(fallback);
        fallback = undefined;
    }
    function onKey(event: KeyboardEvent) {
        if (event.defaultPrevented || !isClipboardPasteShortcut(event) || blocked(event.target)) return;
        cancel();
        fallback = window.setTimeout(() => {
            if (!blocked(document.activeElement)) paste([]);
        }, 120);
    }
    function onPaste(event: ClipboardEvent) {
        cancel();
        if (event.defaultPrevented || blocked(event.target)) return;
        event.preventDefault();
        paste(Array.from(event.clipboardData?.files ?? []));
    }
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("paste", onPaste, true);
    window.addEventListener("blur", cancel);
    return () => {
        cancel();
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("paste", onPaste, true);
        window.removeEventListener("blur", cancel);
    };
}
