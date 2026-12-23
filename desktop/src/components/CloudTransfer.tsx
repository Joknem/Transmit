import { useEffect, useRef, useState } from "react";
import { Check, CircleCheck, FolderOpen, Laptop, Plus, QrCode, RefreshCw, Smartphone, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import type { CloudAction, CloudStatus } from "../../electron/ipc";
import { formatSize } from "./FilePicker";

export function CloudTransfer({ onClose, onLocal }: { onClose: () => void; onLocal: () => void }) {
    const modal = useRef<HTMLDialogElement>(null);
    const [state, setState] = useState<CloudStatus>();
    const [invitation, setInvitation] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [now, setNow] = useState(Date.now);
    const [remove, setRemove] = useState("");
    const pending = state?.phones.find(phone => phone.code);
    const paired = state?.phones.filter(phone => !phone.code) ?? [];
    const seconds = Math.ceil(((state?.expires ?? 0) - now) / 1000);
    const file = state?.progress;
    const cancel = useRef(false);

    async function act(action: CloudAction) {
        setError("");
        setBusy(true);
        if (action.type === "invite") cancel.current = true;
        try {
            const status = await window.transmit?.cloud(action);
            if (status) setState(status);
            if (action.type === "approve" || action.type === "remove" || action.type === "cancel")
                cancel.current = false;
        } catch {
            setError(action.type === "register" ? "绑定失败，请检查一次性邀请码和网络" : "请求未完成，请检查网络后重试");
        } finally {
            setBusy(false);
        }
    }

    useEffect(() => {
        const element = modal.current!;
        let active = true;
        element.showModal();
        const off = window.transmit?.onCloud(setState);
        void window.transmit?.cloud({ type: "status" }).then(status => {
            if (!active) return;
            setState(status);
            if (status.enrolled && !status.phones.length && !status.url) void act({ type: "invite" });
            else if (status.enrolled) void act({ type: "sync" });
        }).catch(() => setError("无法读取云端设置"));
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => {
            active = false;
            off?.();
            window.clearInterval(timer);
            element.close();
            if (cancel.current) void window.transmit?.cloud({ type: "cancel" }).catch(() => undefined);
        };
    }, []);

    return (
        <dialog ref={modal} className="phone-dialog cloud-dialog" aria-modal="true" aria-labelledby="cloud-title"
            onCancel={e => { e.preventDefault(); onClose(); }}>
            <header>
                <QrCode size={19} /><strong id="cloud-title">手机快传</strong>
                <button type="button" aria-label="关闭手机快传" onClick={onClose}><X size={18} /></button>
            </header>
            <div className="phone-tabs">
                <button aria-pressed="true">云端 · 支持流量</button>
                <button aria-pressed="false" onClick={onLocal}>局域网直传</button>
            </div>
            {!state && !error && <p>正在读取云端设置…</p>}
            {state && !state.enrolled && (
                <form className="phone-center" onSubmit={e => {
                    e.preventDefault();
                    void act({ type: "register", invitation });
                }}>
                    <Laptop size={24} />
                    <strong>绑定这台电脑</strong>
                    <p>输入服务器生成的电脑邀请码，绑定后即可用手机扫码。</p>
                    <input aria-label="电脑邀请码" placeholder="一次性电脑邀请码" type="password"
                        autoComplete="off" value={invitation} onChange={e => setInvitation(e.target.value)} />
                    <button className="allow" disabled={busy || !invitation.trim()}>绑定电脑</button>
                </form>
            )}
            {state?.enrolled && <>
                <div className="cloud-line">
                    <Laptop size={17} /><strong>{state.name || "本机"}</strong>
                    <small className={state.online ? "connected" : ""}>{state.online ? "云端在线" : "等待连接"}</small>
                    <button disabled={busy} title="刷新云端状态" aria-label="刷新云端状态" onClick={() => void act({ type: "sync" })}><RefreshCw size={14} /></button>
                </div>
                {pending && <div className="phone-center">
                    <Smartphone size={26} />
                    <strong>{pending.name} 请求绑定</strong>
                    <p>核对手机确认码后允许双向传输。</p>
                    <b>{pending.code}</b>
                    <div className="phone-actions">
                        <button disabled={busy} onClick={() => void act({ type: "remove", id: pending.id })}>拒绝</button>
                        <button disabled={busy} className="allow" onClick={() =>
                            void act({ type: "approve", id: pending.id, code: pending.code! })}><Check size={16} />允许绑定</button>
                    </div>
                </div>}
                {!pending && state.url && seconds > 0 && <div className="phone-pair">
                    <QRCodeSVG value={state.url} size={186} marginSize={4} level="M" fgColor="#172b40" title="手机扫码绑定" />
                    <div>
                        <strong>手机扫码绑定</strong>
                        <p>用手机浏览器扫码，支持移动网络。</p>
                        <small>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} 后失效</small>
                        {paired.length > 0 && <button disabled={busy} onClick={() => void act({ type: "cancel" })}>取消添加</button>}
                    </div>
                </div>}
                {!pending && (!state.url || seconds <= 0) && <>
                    {paired.map(phone => (
                        <div className="cloud-line cloud-phone" key={phone.id}>
                            <CircleCheck size={17} /><strong title={phone.name}>{phone.name}</strong><small>已绑定</small>
                            {remove === phone.id ? <>
                                <small>将删除待领取文件</small>
                                <button onClick={() => setRemove("")}>取消</button>
                                <button className="danger" disabled={busy} onClick={() => void act({ type: "remove", id: phone.id })}>确认解绑</button>
                            </> : <button onClick={() => setRemove(phone.id)}>解绑</button>}
                        </div>
                    ))}
                    <button className="add-cloud-phone" disabled={busy} onClick={() => void act({ type: "invite" })}>
                        <Plus size={15} />{busy ? "正在连接…" : paired.length ? "绑定其他手机" : "生成绑定二维码"}
                    </button>
                    {paired.length > 0 && <p className="cloud-address">手机端<strong>{state.origin}</strong></p>}
                </>}
                {file && <div className="phone-center">
                    <span className="phone-filename">{file.name}</span>
                    <progress value={file.bytes} max={file.total || 1} />
                    <small>{formatSize(file.bytes)} / {formatSize(file.total)}</small>
                </div>}
                <footer>
                    <FolderOpen size={16} /><span>{state.folder}</span>
                    <button disabled={busy || !!file} onClick={() => void act({ type: "folder" })}>更改目录</button>
                </footer>
            </>}
            {(error || state?.error) && <p role="alert">{error || state?.error}</p>}
            <small className="phone-warning">绑定后关闭面板仍可收件 · 服务器可读取暂存文件 · 24 小时过期</small>
        </dialog>
    );
}
