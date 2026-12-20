// 主进程与录入控件使用同一套 Electron Accelerator 语法。
export function normalizeShortcut(value: unknown): string | null {
    if (value === "") return "";
    if (value === "U" || value === "Y") return "CommandOrControl+Shift+" + value;
    if (typeof value !== "string" || value.length > 64) return null;
    if (!/^(?:(?:CommandOrControl|Control)\+(?:Alt\+)?|Alt\+)(?:Shift\+)?(?:[A-Z0-9]|F[1-9]|F1[0-2]|Space)$/.test(value))
        return null;
    return value;
}

type ShortcutInput = {
    code: string;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
};

export function recordShortcut(event: ShortcutInput, mac: boolean) {
    if ((!mac && event.metaKey) || (mac && event.metaKey && event.ctrlKey)) return null;
    const keys = [];
    if (mac ? event.metaKey : event.ctrlKey) keys.push("CommandOrControl");
    else if (event.ctrlKey) keys.push("Control");
    if (event.altKey) keys.push("Alt");
    if (event.shiftKey) keys.push("Shift");
    if (!keys.length) return null;
    const key = event.code.replace(/^(Key|Digit)/, "");
    return normalizeShortcut([...keys, key].join("+"));
}

export function shortcutLabel(key: string, mac: boolean) {
    return key.replace("CommandOrControl", mac ? "⌘" : "Ctrl")
        .replace("Control", "Ctrl").replace("Alt", mac ? "Option" : "Alt")
        .replace("Space", "空格").split("+").join(" + ");
}
