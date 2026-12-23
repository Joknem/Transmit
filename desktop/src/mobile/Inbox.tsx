import { useEffect, useRef, useState } from "react";
import { Check, Download, FileText, Image, Inbox, Share2, X } from "lucide-react";
import type { CloudDevice, Incoming } from "./cloud";

function picture(file: Incoming) {
    const ext = file.name.split(".").pop()?.toLowerCase();
    return file.size <= 25 * 1024 ** 2 && ext && /^(png|jpe?g|webp|gif|avif)$/.test(ext)
        ? "image/" + (ext === "jpg" ? "jpeg" : ext) : undefined;
}

type Preview = { file: File; url: string; id: string };

export function InboxPanel({ device, size }: { device: CloudDevice; size: (n: number) => string }) {
    const [selected, setSelected] = useState<string[]>([]);
    const [received, setReceived] = useState<string[]>([]);
    const [attempted, setAttempted] = useState<string[]>([]);
    const [photo, setPhoto] = useState<Preview>();
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState("");
    const dialog = useRef<HTMLDialogElement>(null);
    const files = (device.inbox ?? []).filter(f => !received.includes(f.id));
    const chosen = files.filter(f => selected.includes(f.id));
    const ids = chosen.map(f => f.id);
    const total = chosen.reduce((sum, f) => sum + f.size, 0);
    const headers = { Authorization: "Bearer " + device.token };
    const preview = photo && files.some(f => f.id === photo.id) ? photo : undefined;

    useEffect(() => {
        if (!preview) return;
        const modal = dialog.current!;
        modal.showModal();
        return () => {
            modal.close();
            URL.revokeObjectURL(preview.url);
        };
    }, [preview]);

    async function perform(action: () => Promise<void>) {
        if (busy) return;
        setBusy(true);
        setNote("");
        try { await action(); }
        catch { setNote("操作未完成，请检查网络或刷新收件箱后重试。"); }
        finally { setBusy(false); }
    }
    async function post(route: string, ids: string[]) {
        const response = await fetch("/api/inbox/" + route, {
            method: "POST", headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ ids }), signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error();
        return response.json();
    }
    function download(items: string[]) {
        void perform(async () => {
            const { ticket } = await post("ticket", items);
            if (!mounted.current) return;
            const a = document.createElement("a");
            a.href = "/api/inbox/save/" + encodeURIComponent(ticket);
            a.download = "";
            document.body.append(a);
            a.click();
            a.remove();
            setAttempted(old => [...new Set([...old, ...items])]);
            setSelected(items);
            setNote("请在浏览器下载列表检查文件，保存成功后再确认领取。");
        });
    }
    function claim(items: string[]) {
        if (!confirm("已保存这 " + items.length + " 个文件？确认后将删除云端副本，无法再次下载。")) return;
        void perform(async () => {
            await post("claim", items);
            setReceived(previous => [...previous, ...items]);
            setSelected([]);
            setNote("已确认领取，云端副本已删除。");
        });
    }
    function show(file: Incoming) {
        void perform(async () => {
            const response = await fetch("/api/inbox/preview/" + file.id, { headers, signal: AbortSignal.timeout(120000) });
            if (!response.ok) throw new Error();
            const data = await response.arrayBuffer();
            const sha = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
            if (Array.from(sha, n => n.toString(16).padStart(2, "0")).join("") !== file.sha) throw new Error();
            if (!mounted.current) return;
            const image = new File([data], file.name, { type: picture(file) });
            setPhoto({ file: image, url: URL.createObjectURL(image), id: file.id });
            setSelected([file.id]);
            setAttempted(old => [...new Set([...old, file.id])]);
        });
    }
    return <section className="inbox">
        <div className="summary">
            <strong>来自 {device.name}</strong>
            {!!files.length && <button disabled={busy} onClick={() =>
                setSelected(chosen.length === files.length ? [] : files.map(f => f.id))}>
                {chosen.length === files.length ? "取消全选" : "全选"}</button>}
        </div>
        {device.phoneLabel && <p className="phone-label">本机在电脑上显示为 {device.phoneLabel}</p>}
        {!files.length ? <div className="empty-inbox">
            <Inbox size={32} /><strong>暂无待领取文件</strong>
            <p>在电脑「我的设备」中选择这台手机发送，文件会自动出现在这里。</p>
        </div> : <div className="list">
            {files.map(f => <div key={f.id} className="row">
                <input type="checkbox" aria-label={"选择 " + f.name} checked={ids.includes(f.id)} disabled={busy}
                    onChange={e => setSelected(e.target.checked ? [...ids, f.id] : ids.filter(id => id !== f.id))} />
                <button className="inbox-file" disabled={busy} onClick={() => picture(f) ? show(f) : download([f.id])}>
                    {picture(f) ? <Image size={20} /> : <FileText size={20} />}
                    <span><strong>{f.name}</strong><small>{size(f.size)} · {picture(f) ? "预览 · " : ""}
                        {Math.ceil((f.expires - Date.now()) / 3600000) <= 1 ? "即将过期" :
                            Math.ceil((f.expires - Date.now()) / 3600000) + " 小时内过期"}</small></span>
                </button>
                <button aria-label={"下载 " + f.name} disabled={busy} onClick={() => download([f.id])}><Download size={19} /></button>
            </div>)}
        </div>}
        <footer>
            {(busy || note) && <p role="status">{busy ? "正在处理…" : note}</p>}
            {!!ids.length && <>
                <button className="send" disabled={busy} onClick={() => download(ids)}>
                    <Download size={18} />{ids.length > 1 ? "打包下载 " + ids.length + " 个文件" : "下载文件"} · {size(total)}
                </button>
                {ids.every(id => attempted.includes(id)) && <button className="claim" disabled={busy}
                    onClick={() => claim(ids)}><Check size={17} />已保存，确认领取</button>}
            </>}
            <small>文件暂存 24 小时 · 确认领取后删除云端副本</small>
        </footer>
        {preview && <dialog ref={dialog} aria-label="图片预览" onCancel={() => setPhoto(undefined)}>
            <div className="summary"><strong>{preview.file.name}</strong>
                <button aria-label="关闭预览" onClick={() => setPhoto(undefined)}><X /></button>
            </div>
            <img src={preview.url} alt="无法预览时请使用下载" />
            <p>长按图片保存，或下载原图。保存后可在收件箱确认领取。</p>
            <div className="summary">
                {navigator.canShare?.({ files: [preview.file] }) &&
                    <button onClick={() => void navigator.share({ files: [preview.file] }).catch(() => undefined)}>
                        <Share2 size={18} />分享 / 保存</button>}
                <button onClick={() => { setPhoto(undefined); download([preview.id]); }}><Download size={18} />下载原图</button>
            </div>
        </dialog>}
    </section>;
}
