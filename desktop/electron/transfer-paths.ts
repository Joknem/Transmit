import path from "node:path";

const windowsReservedName = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function parseTransferRelativePath(relativePath: string) {
    if (
        !relativePath ||
        relativePath.includes("\0") ||
        relativePath.includes("\\") ||
        path.posix.isAbsolute(relativePath) ||
        /^[a-zA-Z]:/.test(relativePath)
    ) {
        throw new Error("下载相对路径无效");
    }

    const segments = relativePath.split("/");
    if (
        segments.some(
            (segment) =>
                segment.length === 0 || segment === "." || segment === "..",
        )
    ) {
        throw new Error("下载相对路径无效");
    }

    return segments;
}

export function sanitizeLocalPathSegment(segment: string) {
    const cleaned = segment
        .replaceAll(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
        .replaceAll(/[. ]+$/g, "") || "未命名";

    return windowsReservedName.test(cleaned) ? `_${cleaned}` : cleaned;
}

export function assertPathWithinBase(basePath: string, candidatePath: string) {
    const relative = path.relative(path.resolve(basePath), path.resolve(candidatePath));
    if (
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
    ) {
        throw new Error("下载路径超出本机保存位置");
    }
}
