import { File, FileArchive, FileCode2, FileImage, FileSpreadsheet, FileText, Folder, Music, Video } from "lucide-react";

const types = [
    ["folder", Folder, /^$/],
    ["pdf", FileText, /\.pdf$/i],
    ["sheet", FileSpreadsheet, /\.(xls[xm]?|csv|ods|tsv)$/i],
    ["image", FileImage, /\.(jpe?g|png|bmp|webp|gif|svg|heic|tiff?|avif)$/i],
    ["code", FileCode2, /\.(py|ipynb|m|mat|ts|tsx|js|json|rs|cpp|h|c|go|sh|toml|ya?ml|sql|css|html)$/i],
    ["markdown", FileText, /\.(md|mdx|markdown)$/i],
    ["document", FileText, /\.(txt|docx?|pptx?|rtf|odt|tex|log)$/i],
    ["archive", FileArchive, /\.(zip|rar|tar|gz|7z|xz|bz2)$/i],
    ["movie", Video, /\.(mp4|mov|mkv|avi|webm|m4v)$/i],
    ["music", Music, /\.(mp3|wav|aac|flac|m4a|ogg)$/i],
] as const;

export function FileGlyph({ name, size, folder, mime = "" }: {
    name: string; size: number; folder?: boolean; mime?: string;
}) {
    const match = folder ? types[0] : types.find(([, , pattern]) => pattern.test(name))
        ?? types.find(([type]) => type === ({ video: "movie", audio: "music", image: "image" } as Record<string, string>)[mime.split("/")[0]]);
    const [type, Icon] = match ?? ["other", File];
    return <Icon aria-hidden="true" size={size} data-filetype={type} />;
}

// Flex shrinks the prefix first, without measuring each row or modifying the actual name.
export function FileLabel({ name }: { name: string }) {
    const symbols = Array.from(name);
    const extension = name.match(/\.[a-z0-9]{1,12}$/i)?.[0] ?? "";
    const tail = Math.min(symbols.length - 1, Math.max(extension.length, Math.min(15, Math.floor(symbols.length * .4))));
    if (tail < 2) return <>{name}</>;
    return <span className="file-label" aria-label={name}>
        <span>{symbols.slice(0, -tail).join("")}</span><span dir="rtl"><bdi dir="ltr">{symbols.slice(-tail).join("")}</bdi></span>
    </span>;
}

const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export function displayTime(value?: string, now = new Date()) {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    if (date.toDateString() === now.toDateString()) return clock.format(date);
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return "昨天 " + clock.format(date);
    const short = (n: number) => String(n).padStart(2, "0");
    const md = short(date.getMonth() + 1) + "/" + short(date.getDate());
    return date.getFullYear() === now.getFullYear() ? md + " " + clock.format(date) : date.getFullYear() + "/" + md;
}
