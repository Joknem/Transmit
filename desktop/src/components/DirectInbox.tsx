import { useEffect, useState } from "react";
import { FolderOpen, Inbox } from "lucide-react";
import type { Device } from "../types";
import type { DirectInboxStatus } from "../../electron/ipc";

export function useDirectInbox(peerId: string | undefined, inbox: string | undefined, onReceive: (count: number) => void) {
    const [status, setStatus] = useState<DirectInboxStatus>({ sources: [], received: 0 });
    const [configError, setConfigError] = useState("");
    const [busy, setBusy] = useState(false);

    function apply(result?: DirectInboxStatus | null) {
        if (!result) return;
        if (result.received) onReceive(result.received);
        setStatus((previous) => previous.error === result.error &&
            JSON.stringify(previous.sources) === JSON.stringify(result.sources) ? previous : result);
    }

    useEffect(() => {
        let active = true;
        const off = window.transmit?.onDirectStatus(apply);
        void window.transmit?.scanDirectInbox().then((result) => {
            if (active) apply(result);
            else if (result?.received) onReceive(result.received);
        }).catch(() => {
            if (active) setStatus((old) => ({ ...old, error: "无法读取直传收件设置" }));
        });
        return () => {
            active = false;
            off?.();
        };
    }, [peerId, inbox]);

    async function configure(id: string, remove = false) {
        setBusy(true);
        setConfigError("");
        try {
            const result = await window.transmit?.configureDirectInbox(id, remove);
            if (result?.error) setConfigError(result.error);
            apply(result);
        } catch {
            setConfigError("请确认设备指纹并选择可读写的专用目录");
        } finally {
            setBusy(false);
        }
    }

    return { status, busy, configure, configError };
}

export function DirectInbox({ model, devices }: {
    model: ReturnType<typeof useDirectInbox>;
    devices: Device[];
}) {
    const { status, busy, configure, configError } = model;
    const trusted = devices.filter((item) => item.hostKeyFingerprint);
    const [choice, setChoice] = useState("");
    const selected = trusted.find((item) => item.id === choice)?.id
        ?? (trusted.length === 1 ? trusted[0].id : "");
    const configured = status.sources.some((item) => item.peerId === selected);
    return (
        <section className="direct-inbox" aria-label="直传接收历史">
            <div className="preference">
                <span className="setting-icon"><Inbox size={19} /></span>
                <div className="setting-copy">
                    <strong>直传接收历史</strong>
                    <small>{trusted.length
                        ? "每台设备使用独立目录，对方的上传路径需指向对应目录"
                        : "请先添加设备并确认主机指纹"}</small>
                </div>
                <select aria-label="直传来源设备" title={trusted.find(item => item.id === selected)?.name} value={selected} disabled={busy || !trusted.length}
                    onChange={(event) => setChoice(event.target.value)}>
                    <option value="" disabled>选择设备</option>
                    {trusted.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
                <button className="primary" type="button" disabled={!selected || busy}
                    onClick={() => void configure(selected)}>
                    <FolderOpen size={16} />{configured ? "更改目录" : "选择收件目录"}
                </button>
            </div>
            {status.sources.map((source) => {
                const device = devices.find((item) => item.id === source.peerId);
                return (
                    <div className="inbox-path" key={source.peerId}>
                        <div>
                            <strong>{device?.name ?? "未找到设备"}</strong>
                            <span>{source.custom ? "专用目录" : "沿用配对目录"} · {source.inbox}</span>
                            {source.error && <small role="alert">{source.error}</small>}
                        </div>
                        {source.custom && <button type="button" disabled={busy}
                            aria-label={"取消单独设置 · " + (device?.name ?? source.inbox)}
                            onClick={() => void configure(source.peerId, true)}>取消单独设置</button>}
                    </div>
                );
            })}
            {(configError || status.error) && <p role="alert">{configError || status.error}</p>}
        </section>
    );
}
