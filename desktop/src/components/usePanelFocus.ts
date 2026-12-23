import { useEffect, useRef, type KeyboardEvent } from "react";

const focusable = "button:enabled, input:enabled, select:enabled";

export function usePanelFocus(onClose: () => void, busy = false) {
    const ref = useRef<HTMLElement>(null);
    useEffect(() => {
        const previous = document.activeElement;
        const panel = ref.current;
        const initial = panel?.querySelector<HTMLElement>("input:enabled, .ssh-candidate-item")
            ?? panel?.querySelector<HTMLElement>(focusable);
        initial?.focus({ preventScroll: true });
        return () => {
            if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
        };
    }, []);

    function onKeyDown(event: KeyboardEvent<HTMLElement>) {
        if (event.defaultPrevented || event.nativeEvent.isComposing ||
            document.querySelector(".app-dialog-layer, select:open")) return;
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (!busy) onClose();
        }
        if (event.key !== "Tab") return;
        const items = event.currentTarget.querySelectorAll<HTMLElement>(focusable);
        const first = items[0];
        const last = items[items.length - 1];
        if (event.target === (event.shiftKey ? first : last)) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
        }
    }
    return { ref, onKeyDown };
}
