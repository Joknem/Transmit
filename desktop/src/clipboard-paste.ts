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
