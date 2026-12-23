import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

export type ObservedFile = { path: string; key: string; bytes: number; changed: number; created: number };
export function normalizeLocation(file: string) {
    const value = path.resolve(file);
    return process.platform === "win32" ? value.toLowerCase() : value;
}

function identity(file: string, stat: BigIntStats) {
    const identity = stat.ino && stat.birthtimeNs > 0n
        ? [stat.dev, stat.ino, stat.birthtimeNs].join(":")
        : [normalizeLocation(file), stat.birthtimeNs].join(":");
    return createHash("sha256").update(identity).digest("hex");
}

export async function observe(file: string): Promise<ObservedFile | undefined> {
    const stat = await fs.lstat(file, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) return;
    return { path: file, key: identity(file, stat), bytes: Number(stat.size),
        changed: Number(stat.mtimeMs), created: Number(stat.birthtimeMs) };
}

const ignore = /^(?:[.~]|desktop\.ini$|thumbs\.db$)|(?:\.(?:part|partial|tmp|temp|crdownload|download|opdownload|filepart|aria2|swp)|~)$/i;

export async function readInbox(root: string, stopping = () => false) {
    if (!path.isAbsolute(root) || path.parse(root).root === path.resolve(root)) throw new Error("请选择专用收件目录");
    const files: ObservedFile[] = [];
    const directories = [root];
    let skipped = 0;
    while (directories.length) {
        const directory = directories.pop()!;
        try {
            if (!(await fs.lstat(directory)).isDirectory() ||
                normalizeLocation(await fs.realpath(directory)) !== normalizeLocation(directory))
                throw new Error("目录不可用");
            for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
                if (stopping()) throw new Error("扫描已停止");
                if (ignore.test(entry.name) || entry.isSymbolicLink()) continue;
                const file = path.join(directory, entry.name);
                if (entry.isDirectory()) directories.push(file);
                if (!entry.isFile()) continue;
                try {
                    const item = await observe(file);
                    if (item) files.push(item);
                } catch { skipped++; }
            }
        } catch (error) {
            if (directory === root || stopping()) throw error;
            skipped++;
        }
    }
    return { files, skipped };
}

// A long-running copy must settle across separate observations, including after restart.
export function stableFiles(before: ObservedFile[], after: ObservedFile[]) {
    const previous = new Map(before.map(item => [item.key, item]));
    return after.filter(item => {
        const old = previous.get(item.key);
        return old && item.path === old.path && item.changed === old.changed && item.bytes === old.bytes;
    });
}
