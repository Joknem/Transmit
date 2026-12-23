import { useEffect, useRef, useState, lazy, Suspense } from "react";
import { ArrowLeft, ArrowRight, Download, Maximize, Minus, Plus, X } from "lucide-react";
import type { RemoteDirectoryEntry, RemotePreviewResponse } from "../../electron/ipc";
import type { Device } from "../types";
import { usePanelFocus } from "./usePanelFocus";
import { FileLabel } from "./FileLabel";
import { formatSize } from "./FilePicker";

const PdfPreview = lazy(() => import("./PdfPreview"));

type Source = { device: Device; entry: RemoteDirectoryEntry; identityFile?: string };
type Props = Source & {
    files: RemoteDirectoryEntry[];
    onChange: (entry: RemoteDirectoryEntry) => void;
    onClose: () => void;
    onDownload: () => void;
};

export function RemotePreview({ files, entry, onChange, onClose, onDownload, ...source }: Props) {
    const focus = usePanelFocus(onClose);
    const index = files.findIndex(item => item.path === entry.path);
    function move(delta: number) {
        if (!files[index + delta]) return;
        focus.ref.current?.querySelector<HTMLButtonElement>("header button")?.focus({ preventScroll: true });
        onChange(files[index + delta]);
    }
    return <div className="browser-overlay">
        <section ref={focus.ref} className="remote-preview" role="dialog" aria-modal="true" aria-label="文件预览"
            onKeyDown={event => {
                if (event.key === " " && !event.repeat) {
                    event.preventDefault();
                    onClose();
                } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                    event.preventDefault();
                    if (!event.repeat) move(event.key === "ArrowLeft" ? -1 : 1);
                } else focus.onKeyDown(event);
            }}>
            <header>
                <strong title={entry.path}><FileLabel name={entry.name} /></strong>
                <small>{formatSize(entry.size)}</small>
                <button type="button" aria-label="关闭预览" title="关闭预览 · Esc" onClick={onClose}><X size={17} /></button>
            </header>
            <PreviewBody key={entry.path} {...source} entry={entry} />
            <footer className="preview-controls">
                <button type="button" aria-label="上一个文件" title="上一个文件 · ←" disabled={index <= 0} onClick={() => move(-1)}><ArrowLeft size={15} /></button>
                <span>{index + 1} / {files.length}</span>
                <button type="button" aria-label="下一个文件" title="下一个文件 · →" disabled={index >= files.length - 1} onClick={() => move(1)}><ArrowRight size={15} /></button>
                <button type="button" className="preview-download" onClick={onDownload}><Download size={15} />下载此文件</button>
            </footer>
        </section>
    </div>;
}

function ImageView({ url, name }: { url: string; name: string }) {
    const [zoom, setZoom] = useState<number>();
    const [size, setSize] = useState({ width: 0, height: 0 });
    const [failed, setFailed] = useState(false);
    const [fit, setFit] = useState(1);
    const frame = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const element = frame.current;
        if (!element || !size.width) return;
        const update = () => {
            if (element.clientWidth && element.clientHeight) {
                setFit(Math.min(1, element.clientWidth / size.width, element.clientHeight / size.height));
            }
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(element);
        return () => observer.disconnect();
    }, [size]);
    const scale = zoom ?? fit;
    function step(direction: number) {
        setZoom(Math.max(Math.min(.05, fit), Math.min(8, scale * (direction > 0 ? 1.2 : 1 / 1.2))));
    }
    if (failed) return <>无法显示图片</>;
    return <div className="image-stage">
        <div ref={frame} className="image-pan" onWheel={event => { if (event.deltaY) step(-event.deltaY); }}>
            <img src={url} alt={name} draggable={false} onDoubleClick={() => setZoom(undefined)}
                style={size.width ? { width: size.width * scale, height: size.height * scale } : undefined}
                onLoad={event => {
                    const image = event.currentTarget;
                    setSize({ width: image.naturalWidth, height: image.naturalHeight });
                }}
                onError={() => setFailed(true)} />
        </div>
        <div className="image-tools">
            <small>{size.width} × {size.height}</small>
            <button type="button" title="缩小" onClick={() => step(-1)}><Minus size={14} /></button>
            <button type="button" title="原始大小" onClick={() => setZoom(1)}>{Math.round(scale * 100)}%</button>
            <button type="button" title="放大" onClick={() => step(1)}><Plus size={14} /></button>
            <button type="button" title="适合窗口" onClick={() => setZoom(undefined)}><Maximize size={14} /></button>
        </div>
    </div>;
}

function PreviewBody({ device, entry, identityFile }: Source) {
    const [result, setResult] = useState<RemotePreviewResponse>();
    const [image, setImage] = useState("");
    const { id, host, port, username, hostKeyFingerprint } = device;
    const key = identityFile ?? device.identityFile;
    useEffect(() => {
        let active = true;
        let url = "";
        let pending = false;
        // Defer until mounted so Strict Mode doesn't start a duplicate SFTP read.
        void Promise.resolve().then(async () => {
            if (!active) return;
            pending = true;
            const response = await window.transmit?.previewRemoteFile({
                targetId: id, host, port, username, hostKeyFingerprint, identityFile: key, path: entry.path,
            });
            pending = false;
            if (!active || !response) return;
            if (response.ok && response.mime.startsWith("image/")) {
                url = URL.createObjectURL(new Blob([new Uint8Array(response.bytes)], { type: response.mime }));
                setImage(url);
            }
            setResult(response);
        }).catch(() => {
            if (active) setResult({ ok: false, message: "无法读取文件" });
        });
        return () => {
            active = false;
            if (pending) void window.transmit?.cancelRemotePreview?.().catch(() => undefined);
            if (url) URL.revokeObjectURL(url);
        };
    }, [entry.path, id, host, port, username, hostKeyFingerprint, key]);

    return <div className="preview-body">
                {!result ? "正在读取…" : !result.ok ? result.message :
                    result.mime === "text/plain" ? <pre>{new TextDecoder().decode(result.bytes)}
                        {result.truncated && <small>{"\n… 仅显示前 256 KB"}</small>}</pre> :
                    result.mime === "application/pdf" ?
                        <Suspense fallback="正在加载 PDF…"><PdfPreview bytes={result.bytes} /></Suspense> :
                        <ImageView url={image} name={entry.name} />}
    </div>;
}
