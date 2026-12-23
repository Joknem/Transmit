import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

export default function PdfPreview({ bytes }: { bytes: Uint8Array }) {

    const [pdf, setPdf] = useState<PDFDocumentProxy>();

    const [failed, setFailed] = useState(false);

    useEffect(() => {
        const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, maxImageSize: 16_000_000 });
        let active = true;
        task.promise.then(doc => { if (active) setPdf(doc); }).catch(() => { if (active) setFailed(true); });
        return () => { active = false; void task.destroy(); };
    }, [bytes]);

    if (failed) return <>无法预览此 PDF，请下载后查看</>;
    if (!pdf) return <>正在解析 PDF…</>;
    return <div className="pdf-scroll">
        {Array.from({ length: pdf.numPages }, (_, index) =>
            <PdfPage key={index} pdf={pdf} page={index + 1} />)}
    </div>;
}

function PdfPage({ pdf, page }: { pdf: PDFDocumentProxy; page: number }) {
    const frame = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const [visible, setVisible] = useState(false);
    const [failed, setFailed] = useState(false);
    const [ratio, setRatio] = useState(.707);
    useEffect(() => {
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
            root: frame.current!.parentElement, rootMargin: "420px",
        });
        observer.observe(frame.current!);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        if (!visible) return;
        let active = true;
        let render: RenderTask | undefined;
        pdf.getPage(page).then(async source => {
            if (!active || !canvas.current) return;
            const size = source.getViewport({ scale: 1 });
            setRatio(size.width / size.height);
            const viewport = source.getViewport({ scale: 2000 / Math.max(size.width, size.height) });
            const element = canvas.current;
            element.width = Math.ceil(viewport.width);
            element.height = Math.ceil(viewport.height);
            render = source.render({ canvas: element, viewport });
            await render.promise;
            source.cleanup();
        }).catch(() => { if (active) setFailed(true); });
        return () => { active = false; render?.cancel(); };
    }, [pdf, page, visible]);
    return <div className="pdf-sheet" ref={frame} style={{ aspectRatio: ratio }}>
        {failed ? "无法显示此页" : visible && <canvas ref={canvas} />}
        <small>{page} / {pdf.numPages}</small>
    </div>;
}
