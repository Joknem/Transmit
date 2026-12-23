import { useEffect, useState } from "react";
import { ArrowDownToLine, RefreshCw, RotateCw, PackageOpen } from "lucide-react";
import type { UpdateAction, UpdateState } from "../../electron/ipc";
import { formatSize } from "./FilePicker";

export function useSoftwareUpdate() {
    const [state, setState] = useState<UpdateState>();
    useEffect(() => {
        const api = window.transmit;
        if (!api?.onUpdateState) return;
        let initial = true;
        const unsubscribe = api.onUpdateState(next => { initial = false; setState(next); });
        void api.updateApp("status").then(next => { if (initial) setState(next); }).catch(() => undefined);
        return () => { initial = false; unsubscribe(); };
    }, []);
    return state;
}

export function SoftwareUpdate({ state, hasSelection }: { state: UpdateState; hasSelection: boolean }) {
    const [failed, setFailed] = useState(false);
    const { phase, version, percent, notes, bytes, platform, current } = state;
    const mac = platform === "mac";
    const busy = phase === "checking" || phase === "installing" || phase === "downloading";
    const ready = phase === "ready";
    const available = phase === "available";
    const blocked = ready && !mac && hasSelection;
    const label = phase === "checking" ? "检查中…" : phase === "downloading" ? (percent ?? 0) + "%" :
        phase === "installing" ? (mac ? "正在打开…" : "正在重启…") :
        available ? (mac ? "下载并打开" : "下载更新") : ready ? (mac ? "打开安装包" : "重启并更新") : "检查更新";
    const Icon = available ? ArrowDownToLine : ready ? (mac ? PackageOpen : RotateCw) : RefreshCw;
    const message = failed ? "更新服务暂不可用，请重试" : blocked ? "请先发送或移除待发送文件，再重启更新" :
        state.message || (phase === "latest" ? "已是最新版本" : ready ? "下载完成，已通过校验" :
            phase === "checking" ? "正在查询正式版本" : version && bytes ? "新版本 " + version + " · " + formatSize(bytes) : "");
    async function act(action: UpdateAction) {
        setFailed(false);
        try {
            const result = await window.transmit?.updateApp(action);
            if (mac && action === "download" && result?.phase === "ready") await window.transmit?.updateApp("install");
        } catch { setFailed(true); }
    }
    return <section className="settings-group software-update" aria-label="软件更新">
        <div className="preference">
            <span className="setting-icon"><RefreshCw size={18} /></span>
            <div className="setting-copy">
                <strong>软件更新 <span>{current}</span></strong>
                {message && <small role="status">{message}</small>}
            </div>
            {available && <button type="button" className="update-skip" onClick={() => void act("skip")}>跳过此版本</button>}
            <button type="button" className="update-check" disabled={busy || blocked}
                onClick={() => void act(available ? "download" : ready ? "install" : "check")}>
                <Icon size={15} />{label}
            </button>
        </div>
        {phase === "downloading" && <progress aria-label="更新下载进度" max={100} value={percent ?? 0} />}
        {notes && version && phase !== "checking" &&
            <details className="update-details">
                <summary>{version} 更新内容</summary>
                <p>{notes}</p>
            </details>}
        <label className="preference update-auto">
            <span>自动检查更新</span>
            <input type="checkbox" role="switch" checked={state.automatic}
                onChange={event => void act(event.currentTarget.checked ? "enable" : "disable")} />
        </label>
    </section>;
}
