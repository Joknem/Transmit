import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, CloudDownload, FolderOpen, Link2 } from "lucide-react";
import type { PeerDeliveryStatus, PeerSettings } from "../../electron/ipc";
import type { Device } from "../types";

export function usePeerInbox() {
    const [settings, setSettings] = useState<PeerSettings | null>(null);
    const [deliveries, setDeliveries] = useState<PeerDeliveryStatus[]>([]);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const generation = useRef(0);
    const refresh = useCallback(async (key?: string) => {
        const request = ++generation.current;
        setBusy(true);
        try {
            const result = await window.transmit?.syncPeer(key);
            if (result && request === generation.current) {
                setDeliveries(result.deliveries);
                setError(result.message || "");
            }
        } catch (cause) {
            if (request === generation.current)
                setError(cause instanceof Error ? cause.message : "中转服务器不可用");
        } finally {
            if (request === generation.current) setBusy(false);
        }
    }, []);

    useEffect(() => {
        let active = true;
        window.transmit
            ?.peerSettings()
            .then((value) => {
                if (active) setSettings(value);
            })
            .catch(() => {
                if (active) setError("无法读取配对设置");
            });
        return () => {
            active = false;
        };
    }, []);
    useEffect(() => {
        if (!settings) return;
        let active = true;
        let timer: number;
        const poll = async () => {
            await refresh();
            if (active) timer = window.setTimeout(poll, 30_000);
        };
        void poll();
        return () => {
            active = false;
            window.clearTimeout(timer);
            ++generation.current;
        };
    }, [settings, refresh]);

    async function configure(value: Omit<PeerSettings, "inbox"> | null) {
        try {
            const result = await window.transmit?.configurePeer(value);
            if (result === undefined) return;
            ++generation.current;
            setDeliveries([]);
            setError("");
            setBusy(false);
            setSettings(result);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "保存配对失败");
        }
    }
    return { settings, deliveries, error, busy, configure, refresh };
}

type Props = {
    history?: boolean;
    model: ReturnType<typeof usePeerInbox>;
    devices: Device[];
    ensureIdentity: (device: Device) => Promise<boolean>;
};

export function PeerInbox({ model, devices, ensureIdentity, history }: Props) {
    const settings = model.settings;
    const [peer, setPeer] = useState("");
    const [server, setServer] = useState("");
    const [side, setSide] = useState<PeerSettings["side"]>("A");
    useEffect(() => {
        setPeer(settings?.peerId || "");
        setServer(settings?.serverId || "");
        setSide(settings?.side || "A");
    }, [settings]);
    const serverDevice = devices.find((item) => item.id === settings?.serverId);
    const trusted = devices.filter((device) => device.hostKeyFingerprint);
    async function refresh(key?: string) {
        if (serverDevice && (await ensureIdentity(serverDevice))) await model.refresh(key);
    }
    if (history && !settings) return null;
    return (
        <section className="peer-inbox" aria-label="双机互传">
            {history && <div className="peer-heading">
                <strong>云端收件与投递</strong>
                <button type="button" disabled={model.busy} onClick={() => void refresh()}>
                    <CloudDownload size={16} />{model.busy ? "同步中…" : "立即领取"}
                </button>
            </div>}
            {!history && <details>
                <summary className="preference">
                    <span className="setting-icon"><Link2 size={19} /></span>
                    <span className="setting-copy">
                        <strong>双机互传</strong>
                        <small>{settings ? "已配对 · 本机 " + settings.side : "配置局域网直传与云端中转"}</small>
                    </span>
                    <ChevronRight className="disclosure" size={17} />
                </summary>
                <div className="peer-config">
                    <p>
                        两台电脑分别选 A、B，共用同一中转目录。仅列出已信任的设备，中转服务器可读取暂存文件。
                    </p>
                    <div className="peer-fields">
                        <label>
                            本机编号
                            <select
                                value={side}
                                onChange={(e) => setSide(e.target.value as PeerSettings["side"])}
                            >
                                <option>A</option>
                                <option>B</option>
                            </select>
                        </label>
                        <label>
                            对方电脑
                            <select title={trusted.find(item => item.id === peer)?.name} value={peer} onChange={(e) => setPeer(e.target.value)}>
                                <option value="">选择设备</option>
                                {trusted
                                    .filter((d) => d.id !== server)
                                    .map((d) => (
                                        <option key={d.id} value={d.id}>
                                            {d.name}
                                        </option>
                                    ))}
                            </select>
                        </label>
                        <label>
                            中转服务器
                            <select title={trusted.find(item => item.id === server)?.name} value={server} onChange={(e) => setServer(e.target.value)}>
                                <option value="">选择设备</option>
                                {trusted
                                    .filter((d) => d.id !== peer)
                                    .map((d) => (
                                        <option key={d.id} value={d.id}>
                                            {d.name}
                                        </option>
                                    ))}
                            </select>
                        </label>
                    </div>
                    {settings && <p>本机收件目录：{settings.inbox}</p>}
                    <button
                        type="button" className="primary"
                        disabled={!peer || !server || model.busy}
                        onClick={() =>
                            void model.configure({ peerId: peer, serverId: server, side })
                        }
                    >
                        <FolderOpen size={16} />选择收件目录并保存
                    </button>
                    {settings && (
                        <button
                            type="button"
                            disabled={model.busy}
                            onClick={() => void model.configure(null)}
                        >
                            停用配对
                        </button>
                    )}
                    {settings && <button type="button" disabled={model.busy} onClick={() => void refresh()}>
                        <CloudDownload size={16} />{model.busy ? "同步中…" : "立即领取"}
                    </button>}
                </div>
            </details>}
            {model.error && <p role="alert">{model.error}</p>}
            {history && model.deliveries.length > 0 && (
                <details>
                    <summary><ChevronRight className="disclosure" size={15} />云端投递记录（{model.deliveries.length}）</summary>
                    <ul>
                        {model.deliveries.map((item) => (
                            <li key={item.key}>
                                <span>
                                    {item.outgoing ? "发出" : "收到"} · {item.title}
                                </span>
                                <small>
                                    {item.state === "received"
                                        ? item.outgoing
                                            ? "对方已领取"
                                            : "已保存"
                                        : item.state === "held"
                                          ? "领取未完成"
                                          : item.outgoing
                                            ? "等待对方领取"
                                            : "等待领取"}
                                </small>
                                {!item.outgoing && item.state === "held" && (
                                    <button
                                        disabled={model.busy}
                                        onClick={() => void refresh(item.key)}
                                    >
                                        重新领取
                                    </button>
                                )}
                            </li>
                        ))}
                    </ul>
                </details>
            )}
        </section>
    );
}
