import { app } from "electron";
import path from "node:path";
import {
    getDurableJsonPaths,
    readDurableJson,
    writeDurableJson,
    type DurableJsonOptions,
} from "./durable-json.js";
import type { TransferHistoryItem } from "./ipc.js";

export const TRANSFER_HISTORY_VERSION = 1;
export const MAX_HISTORY_ITEMS = 500;

type TransferHistoryFile = {
    version: typeof TRANSFER_HISTORY_VERSION;
    entries: TransferHistoryItem[];
};

const HISTORY_KEYS = new Set(["version", "entries"]);
const HISTORY_ITEM_KEYS = new Set([
    "id",
    "taskId",
    "direction",
    "fileName",
    "totalBytes",
    "transferredBytes",
    "targetId",
    "targetName",
    "targetHost",
    "destination",
    "localFile",
    "folderCount",
    "status",
    "errorMessage",
    "startedAt",
    "finishedAt",
]);

let mutationQueue: Promise<unknown> = Promise.resolve();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowedKeys: Set<string>) {
    return Object.keys(value).every((key) => allowedKeys.has(key));
}

function strictString(value: unknown) {
    return typeof value === "string" && value.length > 0 && value === value.trim()
        ? value
        : null;
}

function nonEmptyString(value: unknown) {
    return typeof value === "string" && value.length > 0 ? value : null;
}

function optionalNonEmptyString(
    value: Record<string, unknown>,
    key: string,
): string | null | undefined {
    return key in value ? nonEmptyString(value[key]) : undefined;
}

function isByteCount(value: unknown) {
    return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isIsoDate(value: string) {
    return !Number.isNaN(Date.parse(value));
}

function decodeHistoryItem(value: unknown): TransferHistoryItem | null {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, HISTORY_ITEM_KEYS)) {
        return null;
    }

    const id = strictString(value.id);
    const taskId = strictString(value.taskId);
    const fileName = nonEmptyString(value.fileName);
    const targetId = strictString(value.targetId);
    const targetName = strictString(value.targetName);
    const targetHost = strictString(value.targetHost);
    const startedAt = strictString(value.startedAt);
    const finishedAt = strictString(value.finishedAt);
    const localFile = optionalNonEmptyString(value, "localFile");
    const destination = optionalNonEmptyString(value, "destination");
    const errorMessage = optionalNonEmptyString(value, "errorMessage");
    if (
        !id ||
        !taskId ||
        !fileName ||
        !targetId ||
        !targetName ||
        !targetHost ||
        !startedAt ||
        !finishedAt ||
        localFile === null ||
        (value.folderCount !== undefined &&
            (!Number.isSafeInteger(value.folderCount) || Number(value.folderCount) <= 0)) ||
        destination === null ||
        errorMessage === null
    ) {
        return null;
    }
    if (!isIsoDate(startedAt) || !isIsoDate(finishedAt)) {
        return null;
    }
    if (
        !isByteCount(value.totalBytes) ||
        !isByteCount(value.transferredBytes) ||
        Number(value.transferredBytes) > Number(value.totalBytes)
    ) {
        return null;
    }
    if (value.direction !== "send" && value.direction !== "receive") {
        return null;
    }
    if (
        value.status !== "complete" &&
        value.status !== "failed" &&
        value.status !== "canceled"
    ) {
        return null;
    }

    return {
        id,
        taskId,
        direction: value.direction,
        fileName,
        totalBytes: Number(value.totalBytes),
        transferredBytes: Number(value.transferredBytes),
        targetId,
        targetName,
        targetHost,
        ...(localFile ? { localFile } : {}),
        ...(value.folderCount ? { folderCount: Number(value.folderCount) } : {}),
        ...(destination ? { destination } : {}),
        status: value.status,
        ...(errorMessage ? { errorMessage } : {}),
        startedAt,
        finishedAt,
    };
}

function decodeHistoryFile(value: unknown) {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, HISTORY_KEYS)) {
        return null;
    }
    if (
        value.version !== TRANSFER_HISTORY_VERSION ||
        !Array.isArray(value.entries) ||
        value.entries.length > MAX_HISTORY_ITEMS
    ) {
        return null;
    }

    const entries: TransferHistoryItem[] = [];
    const historyIds = new Set<string>();
    const taskIds = new Set<string>();
    for (const rawEntry of value.entries) {
        const entry = decodeHistoryItem(rawEntry);
        if (
            !entry ||
            historyIds.has(entry.id) ||
            taskIds.has(entry.taskId)
        ) {
            return null;
        }
        historyIds.add(entry.id);
        taskIds.add(entry.taskId);
        entries.push(entry);
    }

    return {
        value: {
            version: TRANSFER_HISTORY_VERSION,
            entries,
        } satisfies TransferHistoryFile,
    };
}

export function getTransferHistoryPath() {
    return path.join(app.getPath("userData"), "history.json");
}

export function getTransferHistoryBackupPath() {
    return getDurableJsonPaths(getTransferHistoryPath()).backupPath;
}

export function getTransferHistoryRecoveryDirectory() {
    return getDurableJsonPaths(getTransferHistoryPath()).recoveryDirectory;
}

function getTransferHistoryOptions(): DurableJsonOptions<TransferHistoryFile> {
    return {
        primaryPath: getTransferHistoryPath(),
        label: "传输历史",
        decode: decodeHistoryFile,
        createDefault: () => ({
            version: TRANSFER_HISTORY_VERSION,
            entries: [],
        }),
    };
}

async function readHistoryFileNow() {
    return readDurableJson(getTransferHistoryOptions());
}

async function writeHistoryFileNow(history: TransferHistoryFile) {
    await writeDurableJson(getTransferHistoryOptions(), history);
}

function enqueueHistoryOperation<T>(operation: () => Promise<T>) {
    const nextOperation = mutationQueue.then(operation, operation);
    mutationQueue = nextOperation.catch(() => undefined);
    return nextOperation;
}

function sortHistoryEntries(entries: TransferHistoryItem[]) {
    return [...entries].sort(
        (left, right) =>
            Date.parse(right.finishedAt) - Date.parse(left.finishedAt),
    );
}

export function listTransferHistory() {
    return enqueueHistoryOperation(async () => {
        const history = await readHistoryFileNow();
        return sortHistoryEntries(history.entries);
    });
}

export function recordTransferHistory(item: TransferHistoryItem) {
    return enqueueHistoryOperation(async () => {
        const history = await readHistoryFileNow();
        const entries = sortHistoryEntries([
            item,
            ...history.entries.filter(
                (historyItem) => historyItem.taskId !== item.taskId,
            ),
        ]).slice(0, MAX_HISTORY_ITEMS);
        await writeHistoryFileNow({
            version: TRANSFER_HISTORY_VERSION,
            entries,
        });
    });
}

export function recordDirectHistory(items: TransferHistoryItem[]) {
    return enqueueHistoryOperation(async () => {
        const history = await readHistoryFileNow();
        const known = new Set(history.entries.map((item) => item.taskId));
        const fresh = items.filter((item) => {
            if (known.has(item.taskId)) return false;
            known.add(item.taskId);
            return true;
        });
        if (!fresh.length) return 0;
        const entries = sortHistoryEntries([...fresh, ...history.entries]).slice(0, MAX_HISTORY_ITEMS);
        await writeHistoryFileNow({ version: TRANSFER_HISTORY_VERSION, entries });
        return fresh.reduce((count, item) => count + (item.folderCount ?? 1), 0);
    });
}

export function clearTransferHistory() {
    return enqueueHistoryOperation(() =>
        writeHistoryFileNow({
            version: TRANSFER_HISTORY_VERSION,
            entries: [],
        }),
    );
}

export async function flushTransferHistory() {
    await mutationQueue;
}
