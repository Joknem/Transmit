import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";

type Item = { label: string; key?: string; run: () => void; danger?: boolean };
type Menu = { x: number; y: number; items: Item[]; owner: HTMLElement };
type Tip = { text: string; owner: HTMLElement };

export function contextMenu(event: MouseEvent<HTMLElement>, items: (Item | false | undefined | null | "")[]) {
    const actions = items.filter((item): item is Item => !!item);
    if (!actions.length) return;
    event.preventDefault();
    event.stopPropagation();
    const owner = event.currentTarget;
    const rect = owner.getBoundingClientRect();
    const keyboard = !event.clientX && !event.clientY;
    window.dispatchEvent(new CustomEvent<Menu>("transmit-menu", { detail: {
        items: actions, owner, x: keyboard ? rect.left : event.clientX, y: keyboard ? rect.bottom : event.clientY,
    } }));
}

export function copyAction(label: string, text: string): Item {
    return { label, run: async () => {
        try {
            if (!await window.transmit?.copyText(text)) throw new Error();
            window.dispatchEvent(new CustomEvent("transmit-copy", { detail: true }));
        } catch {
            window.dispatchEvent(new CustomEvent("transmit-copy", { detail: false }));
        }
    } };
}

function place(box: HTMLElement, x: number, y: number) {
    box.style.left = Math.max(8, Math.min(x, innerWidth - box.offsetWidth - 8)) + "px";
    box.style.top = Math.max(8, Math.min(y, innerHeight - box.offsetHeight - 8)) + "px";
}

function MenuPanel({ menu, close }: { menu: Menu; close: () => void }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const panel = ref.current!;
        place(panel, menu.x, menu.y);
        panel.querySelector("button")?.focus({ preventScroll: true });
        const dismiss = (event: Event) => {
            if (!panel.contains(event.target as Node)) close();
        };
        document.addEventListener("pointerdown", dismiss, true);
        document.addEventListener("scroll", dismiss, true);
        window.addEventListener("blur", close);
        window.addEventListener("resize", close);
        return () => {
            document.removeEventListener("pointerdown", dismiss, true);
            document.removeEventListener("scroll", dismiss, true);
            window.removeEventListener("blur", close);
            window.removeEventListener("resize", close);
        };
    }, [menu]);
    function dismiss() {
        close();
        const target = menu.owner.matches("button") ? menu.owner : menu.owner.querySelector("button");
        target?.focus({ preventScroll: true });
    }
    return <div ref={ref} role="menu" className="desk-menu" onKeyDown={event => {
        event.stopPropagation();
        if (event.key === "Escape" || event.key === "Tab") {
            event.preventDefault();
            dismiss();
        } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            const buttons = [...event.currentTarget.querySelectorAll("button")];
            const i = buttons.findIndex(item => item === document.activeElement);
            const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
                : (i + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
            buttons[index]?.focus();
        }
    }}>
        {menu.items.map(item => <button key={item.label} type="button" role="menuitem" data-danger={item.danger}
            onClick={() => {
                dismiss();
                if (menu.owner.isConnected && !menu.owner.closest("[inert]")) item.run();
            }}>
            {item.label}{item.key && <kbd>{item.key}</kbd>}
        </button>)}
    </div>;
}

function Tooltip({ tip }: { tip: Tip }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const rect = tip.owner.getBoundingClientRect();
        const box = ref.current!;
        place(box, rect.left + (rect.width - box.offsetWidth) / 2,
            rect.bottom + box.offsetHeight + 16 > innerHeight ? rect.top - box.offsetHeight - 7 : rect.bottom + 7);
    }, [tip]);
    const [label, key] = tip.text.split(/ · (?=(?:Alt|Ctrl|F5|Enter|Esc)\b|空格|⌘|←|→)/, 2);
    return <div ref={ref} role="tooltip" className="desk-tip">{label}{key && <kbd>{key}</kbd>}</div>;
}

export function DeskOverlays() {
    const [menu, setMenu] = useState<Menu>();
    const [tip, setTip] = useState<Tip>();
    const [copied, setCopied] = useState<string>();
    useEffect(() => {
        let owner: HTMLElement | undefined;
        let title = "";
        let timer = 0;
        let feedback = 0;
        let warmUntil = 0;
        let visible = false;
        function hide() {
            window.clearTimeout(timer);
            if (owner && !owner.title) owner.title = title;
            owner = undefined;
            if (visible) {
                warmUntil = Date.now() + 350;
                visible = false;
                setTip(undefined);
            }
        }
        function hover(event: Event) {
            const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[title]") : null;
            if (target === owner) return;
            hide();
            if (!target?.title || target.closest(".desk-menu, :popover-open, dialog[open]")) return;
            owner = target;
            title = owner.title;
            owner.title = "";
            timer = window.setTimeout(() => {
                if (target.isConnected && !target.title && target.getClientRects().length) {
                    visible = true;
                    setTip({ text: title, owner: target });
                }
            }, Date.now() < warmUntil ? 60 : 450);
        }
        const open = (event: Event) => { hide(); setMenu((event as CustomEvent<Menu>).detail); };
        const copy = (event: Event) => {
            setCopied((event as CustomEvent<boolean>).detail ? "✓ 已复制" : "无法复制");
            window.clearTimeout(feedback);
            feedback = window.setTimeout(() => setCopied(undefined), 1500);
        };
        document.addEventListener("pointerover", hover);
        document.addEventListener("pointerdown", hide, true);
        document.addEventListener("scroll", hide, true);
        document.documentElement.addEventListener("pointerleave", hide);
        window.addEventListener("keydown", hide, true);
        window.addEventListener("blur", hide);
        window.addEventListener("transmit-menu", open);
        window.addEventListener("transmit-copy", copy);
        return () => {
            hide();
            window.clearTimeout(feedback);
            document.removeEventListener("pointerover", hover);
            document.removeEventListener("pointerdown", hide, true);
            document.removeEventListener("scroll", hide, true);
            document.documentElement.removeEventListener("pointerleave", hide);
            window.removeEventListener("keydown", hide, true);
            window.removeEventListener("blur", hide);
            window.removeEventListener("transmit-menu", open);
            window.removeEventListener("transmit-copy", copy);
        };
    }, []);
    return <>
        {tip && !menu && <Tooltip tip={tip} />}
        {menu && <MenuPanel menu={menu} close={() => setMenu(undefined)} />}
        {copied && <div role="status" className="copy-feedback">{copied}</div>}
    </>;
}
