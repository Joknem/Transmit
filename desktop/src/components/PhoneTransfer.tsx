import { useEffect, useRef, useState } from "react";
import { Check, CircleCheck, FolderOpen, QrCode, RefreshCw, Smartphone, X } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import type { PhoneAction, PhoneState } from "../../electron/ipc";
import { CloudTransfer } from "./CloudTransfer";
import { formatSize } from "./FilePicker";

type Props = { onClose: () => void; onReceived: () => void };

export function PhoneTransfer(props: Props) {
    const [local, setLocal] = useState(false);
    return local ? <LocalTransfer {...props} onCloud={() => setLocal(false)} /> :
        <CloudTransfer onClose={props.onClose} onLocal={() => setLocal(true)} />;
}

function LocalTransfer({ onClose, onReceived, onCloud }: Props & { onCloud: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [state, setState] = useState<PhoneState>();
    const [busy, setBusy] = useState(false);
    const [confirmStop, setConfirmStop] = useState(false);
    const [now, setNow] = useState(Date.now);
    const [error, setError] = useState("");
    const lastCount = useRef(0);
    const phase = state?.phase;
    const client = state?.client;
    const file = state?.progress;
    const seconds = Math.max(0, Math.ceil(((state?.expiresAt ?? now) - now) / 1000));

    async function act(action: PhoneAction) {
        setBusy(true);
        setError("");
        try {
            const result = await window.transmit?.phoneTransfer(action);
            if (result) {
                lastCount.current = result.completed;
                setState(result);
            }
        } catch {
            setError("无法开启或更新手机快传，请重试");
        } finally {
            setBusy(false);
        }
    }

    useEffect(() => {
        const element = dialog.current!;
        element.showModal();
        const off = window.transmit?.onPhoneStatus((status) => {
            setState(status);
            if (!status.progress) setConfirmStop(false);
            if (status.completed > lastCount.current) onReceived();
            lastCount.current = status.completed;
        });
        void act({ type: "start" });
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => {
            window.clearInterval(timer);
            off?.();
            element.close();
            void window.transmit?.phoneTransfer({ type: "stop" }).catch(() => undefined);
        };
    }, []);

    function close() {
        if (file && !confirmStop) setConfirmStop(true);
        else onClose();
    }

    return (
        <dialog className="phone-dialog" aria-modal="true" aria-labelledby="phone-title" ref={dialog}
            onCancel={(event) => { event.preventDefault(); close(); }}>
            <header>
                <QrCode size={19} /><strong id="phone-title">手机快传</strong>
                <button type="button" aria-label="结束手机快传" onClick={close}><X size={18} /></button>
            </header>
            <div className="phone-tabs">
                <button aria-pressed="false" disabled={!!file} onClick={onCloud}>云端 · 支持流量</button>
                <button aria-pressed="true">局域网直传</button>
            </div>
            {phase === "waiting" && state?.url && (
                <div className="phone-pair">
                    <QRCodeSVG value={state.url} size={192} marginSize={4} level="M" fgColor="#172b40"
                        title="用手机相机扫码连接" />
                    <div>
                        <strong>手机扫码发送</strong>
                        <p>在同一局域网内扫码连接。</p>
                        <small>二维码 {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} 后失效</small>
                        {state.networks.length > 1 ? (
                            <select value={state.address} aria-label="选择局域网地址" disabled={busy}
                                onChange={(e) => void act({ type: "start", address: e.target.value })}>
                                {state.networks.map((network) => (
                                    <option key={network.address} value={network.address}>{network.name} · {network.address}</option>
                                ))}
                            </select>
                        ) : <p>{state.address}</p>}
                    </div>
                </div>
            )}
            {phase === "pending" && client && (
                <div className="phone-center">
                    <Smartphone size={28} />
                    <strong>{client.name} 请求连接 · {client.address}</strong>
                    <p>确认与手机上的代码一致后允许接收。</p>
                    <b>{client.code}</b>
                    <div className="phone-actions">
                        <button disabled={busy} onClick={() => void act({ type: "reject", code: client.code })}>拒绝</button>
                        <button disabled={busy} className="allow" onClick={() => void act({ type: "approve", code: client.code })}>
                            <Check size={16} />允许连接
                        </button>
                    </div>
                </div>
            )}
            {phase === "connected" && client && (
                <div className="phone-center">
                    <CircleCheck className="connected" size={30} />
                    <strong>已连接 {client.name} · {client.address}</strong>
                    {file ? <>
                        <span className="phone-filename">{file.name}</span>
                        <progress value={file.bytes} max={file.total || 1} />
                        <p>{formatSize(file.bytes)} / {formatSize(file.total)}</p>
                    </> : <>
                        <p>{state.completed ? "已收到 " + state.completed + " 个文件，可在历史中查看" : "在手机上选择照片或文件并发送"}</p>
                        {state.lastFile && <span className="phone-filename">{state.lastFile}</span>}
                        <small>空闲 15 分钟后自动断开</small>
                    </>}
                    {confirmStop && file ? <>
                        <p>断开会取消正在接收的文件。</p>
                        <div className="phone-actions">
                            <button onClick={() => setConfirmStop(false)}>继续接收</button>
                            <button className="danger" onClick={onClose}>断开连接</button>
                        </div>
                    </> : <div className="phone-actions">
                        <button onClick={close}>结束快传</button>
                        <button className="allow" onClick={() => void window.transmit?.closeWindow()}>收起到托盘</button>
                    </div>}
                </div>
            )}
            {(!phase || phase === "expired" || phase === "stopped" || phase === "error") && (
                <div className="phone-center">
                    <strong>{busy ? "正在准备…" : phase === "expired" ? "连接已过期" : "手机快传未连接"}</strong>
                    {!busy && <button onClick={() => void act({ type: "start" })}><RefreshCw size={15} />重新开启</button>}
                </div>
            )}
            {(error || state?.error) && <p role="alert">{error || state?.error}</p>}
            {state?.folder && (
                <footer>
                    <FolderOpen size={16} /><span title={state.folder}>{state.folder}</span>
                    {(phase === "waiting" || phase === "error") && (
                        <button disabled={busy} onClick={() => void act({ type: "choose-folder" })}>更改目录</button>
                    )}
                </footer>
            )}
            <small className="phone-warning">仅在可信网络使用 · HTTP 未加密 · 关闭此面板即断开</small>
        </dialog>
    );
}
