import { app } from "electron";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { TransferHistoryItem } from "./ipc.js";

const TRANSFER_HISTORY_VERSION = 1;
const MAX_HISTORY_ITEMS = 500;

type TransferHistoryFile = {
    version: typeof TRANSFER_HISTORY_VERSION;
    entries: TransferHistoryItem[];
};

let mutationQueue: Promise<void> = Promise.resolve();

function getTransferHistoryPath() {
    return path.join(app.getPath("userData"), "history.json");
}

function isHistoryItem(value: unknown): value is TransferHistoryItem {
    if (!value || typeof value !== "object") {
        return false;
    }

    const item = value as Record<string, unknown>;
    return (
        typeof item.id === "string" &&
        typeof item.taskId === "string" &&
        (item.direction === "send" || item.direction === "receive") &&
        typeof item.fileName === "string" &&
        typeof item.totalBytes === "number" &&
        typeof item.transferredBytes === "number" &&
        typeof item.targetId === "string" &&
        typeof item.targetName === "string" &&
        typeof item.targetHost === "string" &&
        (item.status === "complete" ||
            item.status === "failed" ||
            item.status === "canceled") &&
        typeof item.startedAt === "string" &&
        typeof item.finishedAt === "string"
    );
}

async function readHistoryFile(): Promise<TransferHistoryFile> {
    try {
        const value = JSON.parse(
            await fs.readFile(getTransferHistoryPath(), "utf-8"),
        ) as Record<string, unknown>;
        if (
            value.version !== TRANSFER_HISTORY_VERSION ||
            !Array.isArray(value.entries)
        ) {
            throw new Error("传输历史格式无效");
        }

        return {
            version: TRANSFER_HISTORY_VERSION,
            entries: value.entries.filter(isHistoryItem),
        };
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return { version: TRANSFER_HISTORY_VERSION, entries: [] };
        }
        throw error;
    }
}

async function writeHistoryFile(history: TransferHistoryFile) {
    const historyPath = getTransferHistoryPath();
    const directoryPath = path.dirname(historyPath);
    const temporaryPath = path.join(
        directoryPath,
        `.${path.basename(historyPath)}.${process.pid}-${crypto.randomUUID()}.tmp`,
    );
    let committed = false;

    await fs.mkdir(directoryPath, { recursive: true });
    try {
        await fs.writeFile(
            temporaryPath,
            `${JSON.stringify(history, null, 4)}\n`,
            { encoding: "utf-8", flag: "wx" },
        );
        await fs.rename(temporaryPath, historyPath);
        committed = true;
    } finally {
        if (!committed) {
            await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
        }
    }
}

function enqueueMutation(mutation: () => Promise<void>) {
    const nextMutation = mutationQueue.then(mutation, mutation);
    mutationQueue = nextMutation.catch(() => undefined);
    return nextMutation;
}

export async function listTransferHistory() {
    await mutationQueue;
    const history = await readHistoryFile();
    return [...history.entries].sort(
        (left, right) =>
            Date.parse(right.finishedAt) - Date.parse(left.finishedAt),
    );
}

export function recordTransferHistory(item: TransferHistoryItem) {
    return enqueueMutation(async () => {
        const history = await readHistoryFile();
        const entries = [
            item,
            ...history.entries.filter(
                (historyItem) => historyItem.taskId !== item.taskId,
            ),
        ].slice(0, MAX_HISTORY_ITEMS);
        await writeHistoryFile({
            version: TRANSFER_HISTORY_VERSION,
            entries,
        });
    });
}

export function clearTransferHistory() {
    return enqueueMutation(() =>
        writeHistoryFile({
            version: TRANSFER_HISTORY_VERSION,
            entries: [],
        }),
    );
}
