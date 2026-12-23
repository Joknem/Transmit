import { useEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";

type InstallPrompt = Event & {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

const standalone = window.matchMedia("(display-mode: standalone)");
let installed = standalone.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
let deferred: InstallPrompt | undefined;
const changes = new EventTarget();

if (location.protocol === "https:") {
    window.addEventListener("beforeinstallprompt", event => {
        event.preventDefault();
        deferred = event as InstallPrompt;
        changes.dispatchEvent(new Event("change"));
    });
    window.addEventListener("appinstalled", () => {
        installed = true;
        deferred = undefined;
        changes.dispatchEvent(new Event("change"));
    });
    if ("serviceWorker" in navigator) {
        void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" })
            .catch(() => { /* 手动添加快捷方式仍可使用 */ });
    }
}

export function InstallApp() {
    const dialog = useRef<HTMLDialogElement>(null);
    const [hidden, setHidden] = useState(installed);
    const [ready, setReady] = useState(!!deferred);
    const [busy, setBusy] = useState(false);
    const apple = /iPhone|iPad|iPod/.test(navigator.userAgent);

    useEffect(() => {
        const refresh = () => {
            setHidden(installed || standalone.matches);
            setReady(!!deferred);
        };
        refresh();
        changes.addEventListener("change", refresh);
        standalone.addEventListener?.("change", refresh);
        return () => {
            changes.removeEventListener("change", refresh);
            standalone.removeEventListener?.("change", refresh);
        };
    }, []);

    async function install() {
        const prompt = deferred;
        if (!prompt) {
            dialog.current?.showModal();
            return;
        }
        dialog.current?.close();
        deferred = undefined;
        setReady(false);
        setBusy(true);
        try {
            await prompt.prompt();
            if ((await prompt.userChoice).outcome === "accepted") setHidden(true);
        } catch {
            dialog.current?.showModal();
        } finally {
            setBusy(false);
        }
    }

    if (hidden) return null;
    return <>
        <button className="install-button" disabled={busy} onClick={() => void install()}>
            <Download size={16} />添加到桌面
        </button>
        <dialog className="install-help" ref={dialog} aria-labelledby="install-title">
            <div className="summary">
                <img width="48" height="48" src="/assets/transmit-v1-192.png" alt="" />
                <strong id="install-title">把万事屋放到桌面</strong>
                <button aria-label="关闭" onClick={() => dialog.current?.close()}><X size={19} /></button>
            </div>
            {apple ? <p>在 Safari 中点「分享」，选择「添加到主屏幕」，再点「添加」。</p> : <>
                <p><b>Chrome</b>　点右上角 ⋮，选择「安装并创建快捷方式」或「添加到主屏幕」，再点「安装」。</p>
                <p><b>OPPO 浏览器</b>　打开浏览器菜单，查找「添加到桌面」或「添加快捷方式」。</p>
                <p>如果只有「创建快捷方式」，也可以一键打开快传。请用之前绑定的浏览器添加。</p>
            </>}
            {ready && <button className="send" onClick={() => void install()}>安装万事屋</button>}
        </dialog>
    </>;
}
