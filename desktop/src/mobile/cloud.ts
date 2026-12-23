export type Link = { desktop: string; name: string; token: string };
export type Incoming = { id: string; name: string; size: number; sha: string; expires: number };
export type CloudDevice = Link & {
    phoneLabel?: string;
    inbox?: Incoming[];
    phase: "pending" | "connected";
    online: boolean;
    recent: { name: string; phase: "received" | "ready" }[];
    code?: string;
};

const key = "transmit:computers";
function saved(): Link[] {
    try {
        const list = JSON.parse(localStorage.getItem(key) ?? "[]");
        if (Array.isArray(list)) return list;
    } catch { /* 可以在禁用持久存储时临时连接。 */ }
    return [];
}
export let links = saved();
export function remember(link: Link) {
    links = [link, ...links.filter(item => item.desktop !== link.desktop)];
    try {
        localStorage.setItem(key, JSON.stringify(links));
    } catch { return false; }
    return true;
}
export function forget(id: string) {
    links = links.filter(item => item.desktop !== id);
    try { localStorage.setItem(key, JSON.stringify(links)); } catch { /* 会话内移除 */ }
}
export async function devices(): Promise<CloudDevice[]> {
    const list = await Promise.all(links.map(async link => {
        const response = await fetch("/status", { headers: { Authorization: "Bearer " + link.token },
            signal: AbortSignal.timeout(10000) });
        if (response.status === 401) {
            forget(link.desktop);
            return null;
        }
        if (!response.ok) throw new Error("暂时无法获取设备");
        return { ...link, ...await response.json() };
    }));
    return list.filter(Boolean);
}

function sendPart(token: string, id: string, file: File, offset: number, progress: (bytes: number) => void) {
    return new Promise<number>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", "/api/part/" + id + "/" + offset);
        xhr.setRequestHeader("Authorization", "Bearer " + token);
        xhr.setRequestHeader("Content-Type", "application/octet-stream");
        xhr.responseType = "json";
        xhr.timeout = 180000;
        xhr.upload.onprogress = e => progress(offset + e.loaded);
        xhr.onload = () => {
            if (xhr.status === 200 && xhr.response?.offset > offset) resolve(xhr.response.offset);
            else reject(new Error(xhr.response?.error || "分片发送失败，请重试"));
        };
        xhr.onerror = xhr.ontimeout = () => reject(new Error("网络中断，点击重试继续发送"));
        xhr.send(file.slice(offset, offset + 4 * 1024 ** 2));
    });
}

export async function uploadCloud(token: string, id: string, file: File, progress: (bytes: number) => void) {
    async function post(path: string, value: object) {
        const response = await fetch(path, {
            method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
            body: JSON.stringify(value),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "上传失败，请重试");
        return result;
    }
    const start = await post("/api/begin", { id, name: file.name, size: file.size });
    if (start.phase === "uploading") {
        let offset = start.offset;
        progress(offset);
        while (offset < file.size) offset = await sendPart(token, id, file, offset, progress);
        await post("/api/finish/" + id, {});
    }
    return file.name;
}
