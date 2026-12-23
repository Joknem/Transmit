import type { RemoteDirectoryEntry } from "../electron/ipc";

// SFTP paths use forward slashes regardless of the local OS. OpenSSH on
// Windows generally reports a drive as /C:/..., including in realpath(".").
function slashes(value: string) {
    return value.replace(/\\/g, "/").replace(/^([a-z]:)(?=\/|$)/i, "/$1");
}

export function resolveAddress(input: string, current?: string, home?: string) {
    const raw = slashes(input);
    let path = raw;
    if (raw === "~" || raw.startsWith("~/")) {
        if (!home) return raw;
        path = slashes(home) + raw.slice(1);
    } else if (!raw.startsWith("/")) {
        const base = current || home;
        if (!base) return raw || "~";
        path = slashes(base) + "/" + raw;
    }
    const segments: string[] = [];
    for (const segment of path.split("/")) {
        if (!segment || segment === ".") continue;
        if (segment === "..") segments.pop();
        else segments.push(segment);
    }
    return "/" + segments.join("/");
}

export function completionParts(input: string, current?: string, home?: string) {
    const value = input.replace(/\\/g, "/");
    const cut = value.lastIndexOf("/") + 1;
    const prefix = value.slice(0, cut);
    const partial = value.slice(cut);
    return {
        prefix, partial,
        parent: resolveAddress(prefix || ".", current, home),
        shortcut: value === "~" || partial === "." || partial === ".." || /^[a-z]:$/i.test(value),
    };
}

export function matchingFolders(names: string[], partial: string) {
    const text = partial.normalize().toLowerCase();
    return names.filter(name => (!name.startsWith(".") || text.startsWith(".")) &&
        name.normalize().toLowerCase().startsWith(text));
}

export function nextOption(index: number, length: number, reverse: boolean) {
    if (!length) return -1;
    if (index < 0) return reverse ? length - 1 : 0;
    return (index + (reverse ? -1 : 1) + length) % length;
}

export function directoryNames(entries: RemoteDirectoryEntry[]) {
    return entries.filter(entry => entry.type === "directory").map(entry => entry.name);
}

// Keep only directory names. A session is discarded when switching devices.
// Real navigation always goes to the server, even when a suggestion is cached.
export class DirectorySuggestions {
    private cache = new Map<string, { names: string[]; expires: number }>();
    private pending = new Map<string, Promise<string[]>>();

    remember(path: string, names: string[]) {
        this.pending.delete(path);
        this.cache.delete(path);
        if (this.cache.size >= 24) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(path, { names, expires: Date.now() + 30_000 });
    }

    load(path: string, fetchNames: () => Promise<string[]>) {
        const cached = this.cache.get(path);
        if (cached && cached.expires > Date.now()) return Promise.resolve(cached.names);
        const inFlight = this.pending.get(path);
        if (inFlight) return inFlight;
        const request = fetchNames().then(names => {
            if (this.pending.get(path) === request) this.remember(path, names);
            return names;
        }).finally(() => {
            if (this.pending.get(path) === request) this.pending.delete(path);
        });
        this.pending.set(path, request);
        return request;
    }
}
