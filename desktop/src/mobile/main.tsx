import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Check, CircleCheck, FileText, FolderOpen, Images, Laptop, Send, X } from "lucide-react";
import mascot from "../assets/yorozuya/sadaharu.png";
import "./phone.css";
import { InboxPanel } from "./Inbox";
import { InstallApp } from "./InstallApp";
import { devices, remember, forget, uploadCloud, type CloudDevice, type Link } from "./cloud";

const cloud = location.protocol === "https:";

type Selection = { id: number; uploadId: string; file: File; saved?: string };
const qr = location.hash.slice(1);
window.addEventListener("hashchange", () => {
    if (location.hash.length > 1) location.reload();
});
let sequence = 0;
let access = "";
const size = (n: number) => n < 1024 ? n + " B" : n < 1024 ** 2 ? (n / 1024).toFixed(1) + " KB"
    : n < 1024 ** 3 ? (n / 1024 ** 2).toFixed(1) + " MB" : (n / 1024 ** 3).toFixed(2) + " GB";

function Preview({ file }: { file: File }) {
    const [url, setUrl] = useState("");
    useEffect(() => {
        if (!file.type.startsWith("image/") || file.type === "image/svg+xml") return;
        const src = URL.createObjectURL(file);
        setUrl(src);
        return () => URL.revokeObjectURL(src);
    }, [file]);
    return <span className="preview">{url ?
        <img src={url} alt="" loading="lazy" onError={() => setUrl("")} /> : <FileText size={20} />}</span>;
}

function upload(file: File, progress: (bytes: number) => void) {
    return new Promise<string>((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open("POST", "/upload");
        request.setRequestHeader("Authorization", "Bearer " + access);
        request.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
        request.responseType = "json";
        request.upload.onprogress = (event) => progress(event.loaded);
        request.onload = () => {
            if (request.status === 200 && request.response?.name) resolve(request.response.name);
            else reject(new Error(request.response?.error ?? "连接已失效，请重新扫码"));
        };
        request.onerror = () => reject(new Error("连接中断，请检查网络后重试"));
        request.send(file);
    });
}

function Mobile() {
    const [phase, setPhase] = useState<"linking" | "pending" | "connected" | "ended">("linking");
    const [receiving, setReceiving] = useState(false);
    const [computers, setComputers] = useState<CloudDevice[]>([]);
    const [selected, setSelected] = useState("");
    const [disconnected, setDisconnected] = useState(false);
    const [temporary, setTemporary] = useState(false);
    const count = computers.reduce((n, item) => n + (item.inbox?.length ?? 0), 0);
    const target = computers.find(item => item.desktop === selected);
    const [code, setCode] = useState("");
    const [files, setFiles] = useState<Selection[]>([]);
    const [current, setCurrent] = useState<number>();
    const [bytes, setBytes] = useState(0);
    const [error, setError] = useState("");
    const photos = useRef<HTMLInputElement>(null);
    const documents = useRef<HTMLInputElement>(null);
    const busy = current !== undefined;
    const pending = files.filter((item) => !item.saved);
    const complete = files.length > 0 && pending.length === 0;
    const total = files.reduce((sum, item) => sum + item.file.size, 0);
    const remaining = pending.reduce((sum, item) => sum + item.file.size, 0);
    const active = files.find((item) => item.id === current);
    const percent = Math.floor(100 * (total - remaining + bytes) / Math.max(total, 1));

    useEffect(() => {
        let timer: number;
        let failures = 0;
        let binding: Link | undefined;
        async function updateDevices() {
            const list = await devices();
            setDisconnected(false);
            setComputers(list);
            setSelected(old => old || list[0]?.desktop || "");
            setPhase(list.length ? "connected" : "ended");
        }
        async function connect() {
            try {
                if (qr) {
                    const response = await fetch("/pair", {
                        method: "POST", headers: { Authorization: "Bearer " + qr },
                    });
                    if (!response.ok) throw new Error();
                    const result = await response.json();
                    access = result.token;
                    if (cloud) binding = { desktop: result.desktop, token: result.token, name: result.name };
                    setCode(result.code);
                    setPhase("pending");
                    try {
                        if (!cloud) sessionStorage.setItem("session", access);
                        history.replaceState(null, "", "/");
                    } catch { /* 隐私浏览模式可能禁用会话存储。 */ }
                } else if (!cloud) {
                    access = sessionStorage.getItem("session") ?? "";
                    if (!access) throw new Error();
                }
                await poll();
            } catch {
                setPhase("ended");
            }
        }
        async function poll() {
            try {
                if (cloud && !binding) {
                    await updateDevices();
                    failures = 0;
                    timer = window.setTimeout(poll, 4000);
                    return;
                }
                const response = await fetch("/status", { headers: { Authorization: "Bearer " + access } });
                if (!response.ok) { setPhase("ended"); return; }
                const status = await response.json();
                setDisconnected(false);
                failures = 0;
                if (binding && status.phase === "connected") {
                    setTemporary(!remember(binding));
                    setSelected(binding.desktop);
                    binding = undefined;
                    await updateDevices();
                }
                setPhase(status.phase);
                setCode(status.code);
                timer = window.setTimeout(poll, status.phase === "pending" ? 1000 : 6000);
            } catch {
                if (cloud) setDisconnected(true);
                if (++failures > 2 && !cloud) setPhase("ended");
                else timer = window.setTimeout(poll, failures > 2 ? 6000 : 1500);
            }
        }
        void connect();
        return () => window.clearTimeout(timer);
    }, []);

    function add(input: HTMLInputElement) {
        const selected = Array.from(input.files ?? []).map((file) => ({ file, id: ++sequence, uploadId: cloud ? crypto.randomUUID() : "" }));
        input.value = "";
        if (!selected.length || busy) return;
        setFiles([...pending, ...selected]);
        setError("");
    }

    async function send() {
        if (busy || (cloud && !target)) return;
        setError("");
        try {
            for (const item of pending) {
                setCurrent(item.id);
                setBytes(0);
                if (item.file.size > 2 * 1024 ** 3) throw new Error(item.file.name + " 超过单文件 2 GB 限制");
                const saved = cloud && target
                    ? await uploadCloud(target.token, item.uploadId, item.file, setBytes)
                    : await upload(item.file, setBytes);
                setFiles((old) => old.map((entry) => entry.id === item.id ? { ...entry, saved } : entry));
            }
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "发送失败，请重试");
        } finally {
            setCurrent(undefined);
            setBytes(0);
        }
    }

    return <main>
        <header>
            <b>万事屋</b><i>万</i><span>手机快传</span>
            {cloud && !location.hash && <InstallApp />}
        </header>
        <section className="intro">
            <div className="connection"><Laptop size={17} />
                {cloud ? "云端快传" : phase === "connected" ? "电脑已连接" : phase === "ended" ? "连接已结束" : "连接电脑"}
            </div>
            <h1>{phase === "pending" ? "请在电脑上允许连接" :
                phase === "linking" ? "正在连接…" : phase === "ended" ? "请扫码绑定电脑" :
                receiving && cloud ? "从电脑接收" : complete ? "已发送 " + files.length + " 个文件" : "发到电脑"}</h1>
            {phase === "pending" ? <><p>请核对两端的确认码</p><strong className="code">{code}</strong></> :
                <p>{phase === "ended" ? "在电脑的手机快传面板获取二维码" :
                    receiving && cloud ? "图片可预览，多选可打包下载" : busy ? "发送时请保持此页面打开" : cloud ? "电脑离线时可暂存 24 小时" :
                    complete ? "可继续选择新的照片或文件" : "同一局域网内直传"}</p>}
            <img alt="" src={mascot} />
        </section>
        {disconnected && <p role="alert">暂时无法连接云端，正在重试…</p>}
        {phase === "connected" && <>
            {cloud && <nav aria-label="传输方向">
                <button aria-pressed={!receiving} onClick={() => setReceiving(false)}>发送</button>
                <button aria-pressed={receiving} disabled={busy} onClick={() => {
                    if (!receiving && !target?.inbox?.length && count && !pending.length) {
                        setSelected(computers.find(c => c.inbox?.length)!.desktop);
                    }
                    setReceiving(true);
                }}>接收{count > 0 && <b>{count}</b>}</button>
            </nav>}
            {cloud && <section className="targets">
                <div className="summary">
                    <strong>{receiving ? "发送电脑" : "接收电脑"}</strong>
                    {target && <button disabled={busy} onClick={() => {
                        if (!confirm("从此浏览器移除 " + target.name + "？再次发送需要扫码。")) return;
                        forget(target.desktop);
                        setComputers(computers.filter(item => item.desktop !== target.desktop));
                        setSelected("");
                        setFiles([]);
                        setError("");
                    }}>移除此电脑</button>}
                </div>
                {computers.map(item => <button key={item.desktop} aria-pressed={item === target}
                    disabled={busy} onClick={() => {
                        if (item === target) return;
                        setSelected(item.desktop);
                        setFiles(pending.map(entry => ({ ...entry, uploadId: crypto.randomUUID() })));
                        setError("");
                    }}>
                    <Laptop size={19} /><strong>{item.name}</strong>
                    <small>{receiving ? (item.inbox?.length ?? 0) + " 个待领取" : item.online ? "在线" : "离线 · 暂存"}</small>
                    {item === target && <Check size={16} />}
                </button>)}
                {temporary && <p>当前浏览器无法保存绑定，关闭后需重新扫码。</p>}
                {!target && <p>请选择{receiving ? "发送" : "接收"}电脑</p>}
            </section>}
            {cloud && receiving ? (target && <InboxPanel key={target.desktop} device={target} size={size} />) : <>
            <div className="pick">
                <input hidden type="file" accept="image/*,video/*" multiple ref={photos} onChange={(e) => add(e.target)} />
                <input hidden type="file" multiple ref={documents} onChange={(e) => add(e.target)} />
                <button disabled={busy} onClick={() => photos.current?.click()}><Images />照片与视频</button>
                <button disabled={busy} onClick={() => documents.current?.click()}><FolderOpen />选择文件</button>
            </div>
            {files.length > 0 && <section>
                <div className="summary"><strong>{files.length} 个文件 · {size(total)}</strong>
                    {!busy && !complete && <button onClick={() => { setFiles([]); setError(""); }}>清空</button>}
                </div>
                <div className="list">{files.map((item) => <div className="row" key={item.id}>
                    <Preview file={item.file} />
                    <div><strong>{item.saved ?? item.file.name}</strong><small>
                        {item.saved ? (cloud ? "已上传" : "已保存") : item.id === current ? size(bytes) + " / " + size(item.file.size) : size(item.file.size)}
                    </small></div>
                    {item.saved ? <CircleCheck className="done" size={19} /> :
                        <button aria-label={"移除 " + item.file.name} disabled={busy}
                            onClick={() => { setFiles(files.filter((entry) => entry !== item)); setError(""); }}><X size={18} /></button>}
                </div>)}</div>
            </section>}
            {cloud && target && target.recent.length > 0 && <section className="recent">
                <strong>最近投递</strong>
                {target.recent.map((entry, index) => <div className="row" key={index}>
                    <div><strong>{entry.name}</strong></div>
                    <small>{entry.phase === "received" ? "电脑已领取" : "等待领取"}</small>
                </div>)}
            </section>}
            <footer>
                {error && <p role="alert">{error}</p>}
                {busy && <progress value={percent} max={100} />}
                {files.length > 0 && <button className="send" disabled={busy || (cloud && !target)} onClick={() => complete ? setFiles([]) : void send()}>
                    {complete ? <Check size={19} /> : <Send size={18} />}
                    {complete ? "完成" : active ? "正在发送 · " + Math.min(100, percent) + "%" :
                        (error ? "重试" : "发送") + " " + pending.length + " 个文件 · " + size(remaining)}
                </button>}
                <small>{cloud ? "HTTPS · 服务器可读取暂存文件 · 领取后删除" : "仅在可信网络使用 · HTTP 未加密"} · 单文件上限 2 GB</small>
            </footer>
            </>}
        </>}
    </main>;
}

createRoot(document.getElementById("root")!).render(<Mobile />);
