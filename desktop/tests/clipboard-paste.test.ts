import { describe, expect, it } from "vitest";
import { isClipboardPasteShortcut } from "../src/clipboard-paste";

function shortcutEvent(
    overrides: Partial<Parameters<typeof isClipboardPasteShortcut>[0]> = {},
) {
    return {
        altKey: false,
        ctrlKey: false,
        isComposing: false,
        key: "v",
        metaKey: false,
        repeat: false,
        ...overrides,
    };
}

describe("clipboard image paste shortcut", () => {
    it("accepts Windows/Linux Ctrl+V", () => {
        expect(
            isClipboardPasteShortcut(shortcutEvent({ ctrlKey: true })),
        ).toBe(true);
    });

    it("accepts macOS Command+V and an uppercase key", () => {
        expect(
            isClipboardPasteShortcut(
                shortcutEvent({ key: "V", metaKey: true }),
            ),
        ).toBe(true);
    });

    it("ignores unrelated, repeated, composing, and Alt-modified input", () => {
        expect(isClipboardPasteShortcut(shortcutEvent())).toBe(false);
        expect(
            isClipboardPasteShortcut(
                shortcutEvent({ ctrlKey: true, key: "c" }),
            ),
        ).toBe(false);
        expect(
            isClipboardPasteShortcut(
                shortcutEvent({ ctrlKey: true, repeat: true }),
            ),
        ).toBe(false);
        expect(
            isClipboardPasteShortcut(
                shortcutEvent({ ctrlKey: true, isComposing: true }),
            ),
        ).toBe(false);
        expect(
            isClipboardPasteShortcut(
                shortcutEvent({ altKey: true, ctrlKey: true }),
            ),
        ).toBe(false);
    });
});
