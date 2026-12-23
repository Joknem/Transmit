import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { PickedFilePayload } from "./ipc.js";

const CLIPBOARD_IMAGE_DIRECTORY = "clipboard-images";
const CLIPBOARD_IMAGE_FILE_PATTERN =
    /^clipboard-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|txt)$/;
const PNG_SIGNATURE = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export const DEFAULT_CLIPBOARD_IMAGE_MAX_BYTES = 50 * 1024 * 1024;
export const DEFAULT_CLIPBOARD_IMAGE_MAX_PIXELS = 100_000_000;
export const DEFAULT_CLIPBOARD_IMAGE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type ClipboardNativeImageLike = {
    isEmpty: () => boolean;
    toPNG: () => Buffer;
    getSize: () => { width: number; height: number };
};

export type CaptureClipboardImageOptions = {
    maxBytes?: number;
    maxPixels?: number;
    now?: Date;
};

function getClipboardImageDirectory(userDataPath: string) {
    if (typeof userDataPath !== "string" || userDataPath.trim() === "") {
        throw new TypeError("应用数据目录无效。");
    }
    return path.join(path.resolve(userDataPath), CLIPBOARD_IMAGE_DIRECTORY);
}

function validatePositiveLimit(value: number, label: string) {
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new RangeError(`${label}必须是正整数。`);
    }
}

function validateMaxAge(maxAgeMs: number) {
    if (!Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
        throw new RangeError("缓存保留时间必须是非负数。");
    }
}

function isErrnoCode(error: unknown, code: string) {
    return (
        error instanceof Error &&
        "code" in error &&
        (error as NodeJS.ErrnoException).code === code
    );
}

function formatClipboardImageName(date: Date) {
    const pad = (value: number, length = 2) =>
        value.toString().padStart(length, "0");

    return [
        "粘贴图片-",
        pad(date.getFullYear(), 4),
        pad(date.getMonth() + 1),
        pad(date.getDate()),
        "-",
        pad(date.getHours()),
        pad(date.getMinutes()),
        pad(date.getSeconds()),
        "-",
        pad(date.getMilliseconds(), 3),
        ".png",
    ].join("");
}

function normalizePathForComparison(filePath: string) {
    const resolvedPath = path.resolve(filePath);
    return process.platform === "win32"
        ? resolvedPath.toLocaleLowerCase()
        : resolvedPath;
}

async function ensureClipboardImageDirectory(userDataPath: string) {
    const directoryPath = getClipboardImageDirectory(userDataPath);
    await fs.mkdir(directoryPath, { recursive: true, mode: 0o700 });

    const directoryStat = await fs.lstat(directoryPath);
    if (
        directoryStat.isSymbolicLink() ||
        !directoryStat.isDirectory()
    ) {
        throw new Error("剪贴板图片缓存目录无效。");
    }

    await fs.chmod(directoryPath, 0o700);
    return directoryPath;
}

export async function captureClipboardImage(
    image: ClipboardNativeImageLike,
    userDataPath: string,
    options: CaptureClipboardImageOptions = {},
): Promise<PickedFilePayload> {
    const maxBytes =
        options.maxBytes ?? DEFAULT_CLIPBOARD_IMAGE_MAX_BYTES;
    const maxPixels =
        options.maxPixels ?? DEFAULT_CLIPBOARD_IMAGE_MAX_PIXELS;
    validatePositiveLimit(maxBytes, "图片大小限制");
    validatePositiveLimit(maxPixels, "图片像素限制");

    if (image.isEmpty()) {
        throw new Error("剪贴板中没有可用的图片。");
    }

    const { width, height } = image.getSize();
    if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width <= 0 ||
        height <= 0
    ) {
        throw new Error("剪贴板图片尺寸无效。");
    }
    if (width > Math.floor(maxPixels / height)) {
        throw new Error("剪贴板图片尺寸过大，请缩小后重试。");
    }

    const png = image.toPNG();
    if (
        !Buffer.isBuffer(png) ||
        png.length < PNG_SIGNATURE.length ||
        !png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
    ) {
        throw new Error("无法读取剪贴板中的图片。");
    }
    if (png.length > maxBytes) {
        const limitInMegabytes = (maxBytes / 1024 / 1024).toFixed(1);
        throw new Error(
            `剪贴板图片超过 ${limitInMegabytes} MB 限制，请缩小后重试。`,
        );
    }

    const capturedAt = options.now ?? new Date();
    if (Number.isNaN(capturedAt.getTime())) {
        throw new TypeError("剪贴板图片时间无效。");
    }

    return writeClipboardFile(userDataPath, png, formatClipboardImageName(capturedAt), "png");
}

export async function captureClipboardText(text: string, userDataPath: string) {
    if (!text.trim()) throw new Error("剪贴板中没有可发送的内容");
    if (Buffer.byteLength(text) > 1024 * 1024) throw new Error("剪贴板文字超过 1 MB，请保存为文件后再发送");
    const label = /^https?:\/\/\S+$/i.test(text.trim()) ? "链接" : "文本";
    const name = formatClipboardImageName(new Date()).replace("图片", label).replace(".png", ".txt");
    return writeClipboardFile(userDataPath, Buffer.from(text), name, "txt");
}

async function writeClipboardFile(userDataPath: string, content: Buffer, name: string, ext: "png" | "txt"): Promise<PickedFilePayload> {
    const directoryPath = await ensureClipboardImageDirectory(userDataPath);
    for (let attempt = 0; attempt < 8; attempt += 1) {
        const id = crypto.randomUUID();
        const filePath = path.join(directoryPath, `clipboard-${id}.${ext}`);

        try {
            await fs.writeFile(filePath, content, {
                flag: "wx",
                mode: 0o600,
            });
        } catch (error) {
            if (isErrnoCode(error, "EEXIST")) {
                continue;
            }
            throw error;
        }

        try {
            await fs.chmod(filePath, 0o600);
            const stat = await fs.lstat(filePath);
            if (stat.isSymbolicLink() || !stat.isFile()) {
                throw new Error("剪贴板图片缓存文件无效。");
            }

            return {
                id,
                name,
                size: stat.size,
                path: filePath,
                type: ext === "png" ? "image/png" : "text/plain",
                modifiedAt: stat.mtime.toISOString(),
            };
        } catch (error) {
            await fs.unlink(filePath).catch(() => undefined);
            throw error;
        }
    }

    throw new Error("无法为剪贴板图片创建唯一缓存文件。");
}

export async function cleanupClipboardImageCache(
    userDataPath: string,
    referencedPaths: Iterable<string>,
    maxAgeMs = DEFAULT_CLIPBOARD_IMAGE_MAX_AGE_MS,
): Promise<number> {
    validateMaxAge(maxAgeMs);
    const directoryPath = getClipboardImageDirectory(userDataPath);

    let directoryStat;
    try {
        directoryStat = await fs.lstat(directoryPath);
    } catch (error) {
        if (isErrnoCode(error, "ENOENT")) {
            return 0;
        }
        throw error;
    }
    if (
        directoryStat.isSymbolicLink() ||
        !directoryStat.isDirectory()
    ) {
        return 0;
    }

    const normalizedReferences = new Set<string>();
    for (const referencedPath of referencedPaths) {
        if (
            typeof referencedPath === "string" &&
            referencedPath.trim() !== ""
        ) {
            normalizedReferences.add(
                normalizePathForComparison(referencedPath),
            );
        }
    }

    const entries = await fs.readdir(directoryPath, { withFileTypes: true });
    const now = Date.now();
    let deletedCount = 0;

    for (const entry of entries) {
        if (!CLIPBOARD_IMAGE_FILE_PATTERN.test(entry.name)) {
            continue;
        }

        const filePath = path.join(directoryPath, entry.name);
        if (
            normalizedReferences.has(normalizePathForComparison(filePath))
        ) {
            continue;
        }

        let stat;
        try {
            stat = await fs.lstat(filePath);
        } catch {
            continue;
        }
        if (
            stat.isSymbolicLink() ||
            !stat.isFile() ||
            !Number.isFinite(stat.mtimeMs) ||
            now - stat.mtimeMs < maxAgeMs
        ) {
            continue;
        }

        try {
            const latestStat = await fs.lstat(filePath);
            if (
                latestStat.isSymbolicLink() ||
                !latestStat.isFile() ||
                latestStat.dev !== stat.dev ||
                latestStat.ino !== stat.ino ||
                !Number.isFinite(latestStat.mtimeMs) ||
                now - latestStat.mtimeMs < maxAgeMs
            ) {
                continue;
            }
            await fs.unlink(filePath);
            deletedCount += 1;
        } catch {
            // Cache cleanup is best-effort; a concurrently used file may vanish.
        }
    }

    return deletedCount;
}
