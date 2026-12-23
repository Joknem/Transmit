import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    captureClipboardImage,
    captureClipboardText,
    cleanupClipboardImageCache,
    type ClipboardNativeImageLike,
} from "../electron/clipboard-image-cache.js";

const PNG_SIGNATURE = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const DAY_MS = 24 * 60 * 60 * 1000;
const temporaryDirectories: string[] = [];

async function createTemporaryDirectory() {
    const directory = await fs.mkdtemp(
        path.join(os.tmpdir(), "transmit-clipboard-cache-"),
    );
    temporaryDirectories.push(directory);
    return directory;
}

function createImage(
    overrides: Partial<ClipboardNativeImageLike> = {},
): ClipboardNativeImageLike {
    return {
        isEmpty: () => false,
        getSize: () => ({ width: 2, height: 2 }),
        toPNG: () => Buffer.concat([PNG_SIGNATURE, Buffer.from("pixels")]),
        ...overrides,
    };
}

afterEach(async () => {
    await Promise.all(
        temporaryDirectories.splice(0).map((directory) =>
            fs.rm(directory, { recursive: true, force: true }),
        ),
    );
});

describe("captureClipboardImage", () => {
    it("stores a private PNG under userData and returns a friendly file name", async () => {
        const userDataPath = await createTemporaryDirectory();
        const png = Buffer.concat([PNG_SIGNATURE, Buffer.from("image-data")]);
        const capturedAt = new Date(2026, 7, 26, 9, 8, 7, 6);

        const file = await captureClipboardImage(
            createImage({ toPNG: () => png }),
            userDataPath,
            { now: capturedAt },
        );

        expect(file.id).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        );
        expect(file.name).toBe("粘贴图片-20260826-090807-006.png");
        expect(file.type).toBe("image/png");
        expect(file.size).toBe(png.length);
        expect(file.path).toBe(
            path.join(
                userDataPath,
                "clipboard-images",
                `clipboard-${file.id}.png`,
            ),
        );
        expect(await fs.readFile(file.path)).toEqual(png);
        expect(new Date(file.modifiedAt ?? "").toISOString()).toBe(
            file.modifiedAt,
        );

        const stat = await fs.stat(file.path);
        if (process.platform !== "win32") {
            expect(stat.mode & 0o777).toBe(0o600);
        }
    });

    it("rejects an empty clipboard image without creating a cache directory", async () => {
        const userDataPath = await createTemporaryDirectory();
        const toPNG = vi.fn(() => Buffer.from(PNG_SIGNATURE));

        await expect(
            captureClipboardImage(
                createImage({ isEmpty: () => true, toPNG }),
                userDataPath,
            ),
        ).rejects.toThrow("剪贴板中没有可用的图片");
        expect(toPNG).not.toHaveBeenCalled();
        await expect(
            fs.lstat(path.join(userDataPath, "clipboard-images")),
        ).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("rejects oversized dimensions before encoding the image", async () => {
        const userDataPath = await createTemporaryDirectory();
        const toPNG = vi.fn(() => Buffer.from(PNG_SIGNATURE));

        await expect(
            captureClipboardImage(
                createImage({
                    getSize: () => ({ width: 100, height: 100 }),
                    toPNG,
                }),
                userDataPath,
                { maxPixels: 9_999 },
            ),
        ).rejects.toThrow("剪贴板图片尺寸过大");
        expect(toPNG).not.toHaveBeenCalled();
    });

    it("rejects an encoded image above the byte limit", async () => {
        const userDataPath = await createTemporaryDirectory();
        const png = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(16)]);

        await expect(
            captureClipboardImage(
                createImage({ toPNG: () => png }),
                userDataPath,
                { maxBytes: png.length - 1 },
            ),
        ).rejects.toThrow("剪贴板图片超过");
    });

    it("rejects data that is not a PNG", async () => {
        const userDataPath = await createTemporaryDirectory();

        await expect(
            captureClipboardImage(
                createImage({ toPNG: () => Buffer.from("not-a-png") }),
                userDataPath,
            ),
        ).rejects.toThrow("无法读取剪贴板中的图片");
    });
});

describe("cleanupClipboardImageCache", () => {
    it("deletes only expired, unreferenced cache files with managed names", async () => {
        const userDataPath = await createTemporaryDirectory();
        const cacheDirectory = path.join(userDataPath, "clipboard-images");
        await fs.mkdir(cacheDirectory);
        const expiredPath = path.join(
            cacheDirectory,
            "clipboard-11111111-1111-1111-1111-111111111111.png",
        );
        const referencedPath = path.join(
            cacheDirectory,
            "clipboard-22222222-2222-2222-2222-222222222222.png",
        );
        const freshPath = path.join(
            cacheDirectory,
            "clipboard-33333333-3333-3333-3333-333333333333.png",
        );
        const unknownPath = path.join(cacheDirectory, "clipboard-note.png");
        const matchingDirectory = path.join(
            cacheDirectory,
            "clipboard-44444444-4444-4444-4444-444444444444.png",
        );
        const outsidePath = path.join(
            userDataPath,
            "clipboard-55555555-5555-5555-5555-555555555555.png",
        );
        await Promise.all([
            fs.writeFile(expiredPath, "expired"),
            fs.writeFile(referencedPath, "referenced"),
            fs.writeFile(freshPath, "fresh"),
            fs.writeFile(unknownPath, "unknown"),
            fs.mkdir(matchingDirectory),
            fs.writeFile(outsidePath, "outside"),
        ]);
        const oldDate = new Date(Date.now() - 3 * DAY_MS);
        await Promise.all([
            fs.utimes(expiredPath, oldDate, oldDate),
            fs.utimes(referencedPath, oldDate, oldDate),
            fs.utimes(unknownPath, oldDate, oldDate),
            fs.utimes(matchingDirectory, oldDate, oldDate),
            fs.utimes(outsidePath, oldDate, oldDate),
        ]);

        const deletedCount = await cleanupClipboardImageCache(
            userDataPath,
            [referencedPath],
            DAY_MS,
        );

        expect(deletedCount).toBe(1);
        await expect(fs.lstat(expiredPath)).rejects.toMatchObject({
            code: "ENOENT",
        });
        await expect(fs.lstat(referencedPath)).resolves.toBeDefined();
        await expect(fs.lstat(freshPath)).resolves.toBeDefined();
        await expect(fs.lstat(unknownPath)).resolves.toBeDefined();
        await expect(fs.lstat(matchingDirectory)).resolves.toBeDefined();
        await expect(fs.lstat(outsidePath)).resolves.toBeDefined();
    });

    it("does not follow or remove a cache directory symlink", async () => {
        const root = await createTemporaryDirectory();
        const userDataPath = path.join(root, "user-data");
        const externalDirectory = path.join(root, "external-cache");
        await Promise.all([
            fs.mkdir(userDataPath),
            fs.mkdir(externalDirectory),
        ]);
        const externalFile = path.join(
            externalDirectory,
            "clipboard-66666666-6666-6666-6666-666666666666.png",
        );
        await fs.writeFile(externalFile, "external");
        const oldDate = new Date(Date.now() - 3 * DAY_MS);
        await fs.utimes(externalFile, oldDate, oldDate);
        await fs.symlink(
            externalDirectory,
            path.join(userDataPath, "clipboard-images"),
            process.platform === "win32" ? "junction" : "dir",
        );

        await expect(
            cleanupClipboardImageCache(userDataPath, [], DAY_MS),
        ).resolves.toBe(0);
        await expect(fs.lstat(externalFile)).resolves.toBeDefined();
        await expect(
            fs.lstat(path.join(userDataPath, "clipboard-images")),
        ).resolves.toMatchObject({});
    });

    it("leaves a matching symlink entry untouched", async () => {
        const root = await createTemporaryDirectory();
        const cacheDirectory = path.join(root, "clipboard-images");
        const targetDirectory = path.join(root, "target-directory");
        await Promise.all([
            fs.mkdir(cacheDirectory),
            fs.mkdir(targetDirectory),
        ]);
        const linkPath = path.join(
            cacheDirectory,
            "clipboard-77777777-7777-7777-7777-777777777777.png",
        );
        await fs.symlink(
            targetDirectory,
            linkPath,
            process.platform === "win32" ? "junction" : "dir",
        );

        await expect(
            cleanupClipboardImageCache(root, [], 0),
        ).resolves.toBe(0);
        const linkStat = await fs.lstat(linkPath);
        expect(linkStat.isSymbolicLink()).toBe(true);
    });

    it("treats a missing cache as already clean and validates maxAgeMs", async () => {
        const userDataPath = await createTemporaryDirectory();

        await expect(
            cleanupClipboardImageCache(userDataPath, []),
        ).resolves.toBe(0);
        await expect(
            cleanupClipboardImageCache(userDataPath, [], -1),
        ).rejects.toBeInstanceOf(RangeError);
    });
});

it("文字和链接只生成 UTF-8 文件，限制大小并沿用缓存清理和恢复保护", async () => {
    const directory = await createTemporaryDirectory();
    const text = await captureClipboardText("实验\r\n数据", directory);
    const link = await captureClipboardText("https://example.org/document", directory);
    expect(text.name).toMatch(/^粘贴文本-.*\.txt$/);
    expect(link.name).toMatch(/^粘贴链接-.*\.txt$/);
    expect(await fs.readFile(text.path, "utf8")).toBe("实验\r\n数据");
    await expect(captureClipboardText(" ", directory)).rejects.toThrow();
    await expect(captureClipboardText("a".repeat(1024 * 1024 + 1), directory)).rejects.toThrow();
    await fs.utimes(text.path, 1, 1);
    await fs.utimes(link.path, 1, 1);
    expect(await cleanupClipboardImageCache(directory, [link.path])).toBe(1);
    expect(await fs.readFile(link.path, "utf8")).toContain("https://");
});
