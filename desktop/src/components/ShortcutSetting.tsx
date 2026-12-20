import { useState } from "react";
import { Keyboard, Pencil } from "lucide-react";
import { recordShortcut, shortcutLabel } from "../../electron/shortcut";

export function ShortcutSetting({ shortcut, busy, onChange }: {
    shortcut: string;
    busy: boolean;
    onChange: (value: string) => Promise<void>;
}) {
    const [listening, setListening] = useState(false);
    const [invalid, setInvalid] = useState(false);
    const mac = window.transmit?.platform === "darwin";
    return (
        <section className="preference shortcut-setting">
            <span className="setting-icon"><Keyboard size={19} /></span>
            <div className="setting-copy">
                <strong>全局快捷键</strong>
                <small>{invalid ? "请使用组合键，主键可用字母、数字、空格或 F1–F12" :
                    listening ? "按下新组合键，Esc 取消" :
                    "按一次呼出快速发送，再按一次收起或返回原页面"}</small>
            </div>
            <button type="button" disabled={busy} className="record-shortcut"
                title="点击录制新组合键"
                aria-label={shortcut ? "录制全局快捷键，当前为 " + shortcutLabel(shortcut, mac) : "录制全局快捷键"}
                aria-pressed={listening}
                onClick={() => { setInvalid(false); setListening(!listening); }}
                onBlur={() => { setInvalid(false); setListening(false); }}
                onKeyDown={(event) => {
                    if (!listening || event.key === "Tab") return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (event.key === "Escape") {
                        setInvalid(false);
                        setListening(false);
                        return;
                    }
                    if (event.repeat || event.nativeEvent.isComposing ||
                        ["Control", "Alt", "Meta", "Shift"].includes(event.key)) return;
                    const key = recordShortcut(event, mac);
                    setInvalid(!key);
                    if (!key) return;
                    setListening(false);
                    void onChange(key);
                }}>
                {listening ? "请按下组合键…" : shortcut ? <>
                    {shortcutLabel(shortcut, mac).split(" + ").map((key) => <kbd key={key}>{key}</kbd>)}
                    <Pencil size={13} />
                </> : "设置快捷键"}
            </button>
            {shortcut && <button type="button" disabled={busy} onClick={() => void onChange("")}>停用</button>}
        </section>
    );
}
