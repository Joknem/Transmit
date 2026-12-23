import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import { observe, normalizeLocation, type ObservedFile } from "./inbox-files.js";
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

function enqueueHistoryOperation<T>(operation: () => Promise<T>) {
    const nextOperation = mutationQueue.then(operation, operation);
    mutationQueue = nextOperation.catch(() => undefined);
    return nextOperation;
}

type SqlRow = { payload: string; identity: string | null };

function decodeRow(row: SqlRow) {
    const entry = decodeHistoryItem(JSON.parse(row.payload));
    if (!entry) throw new Error("传输历史格式无效");
    return entry;
}

function rows(db: DatabaseSync, where = "") {
    return db.prepare("SELECT payload, identity FROM history " + where +
        " ORDER BY finished DESC, rowid DESC").all() as SqlRow[];
}

function upsert(db: DatabaseSync, entry: TransferHistoryItem, identity?: string | null) {
    const item = decodeHistoryItem(entry);
    if (!item) throw new Error("传输历史格式无效");
    db.prepare(`INSERT INTO history(task, id, finished, identity, payload)
        VALUES(?,?,?,?,?) ON CONFLICT(task) DO UPDATE SET
        id=excluded.id, finished=excluded.finished, identity=excluded.identity, payload=excluded.payload`)
        .run(item.taskId, item.id, Date.parse(item.finishedAt), identity ?? null, JSON.stringify(item));
}

function withHistory<T>(operation: (db: DatabaseSync) => T | Promise<T>) {
    return enqueueHistoryOperation(async () => {
        const root = app.getPath("userData");
        await fs.mkdir(root, { recursive: true });
        const db = new DatabaseSync(path.join(root, "history.sqlite"));
        try {
            db.exec("PRAGMA busy_timeout=3000; BEGIN IMMEDIATE");
            if (db.prepare("PRAGMA user_version").get()?.user_version === 0) {
                const legacy = await readDurableJson(getTransferHistoryOptions());
                db.exec(`CREATE TABLE history (
                    task TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL,
                    finished INTEGER NOT NULL, identity TEXT, payload TEXT NOT NULL
                );
                CREATE INDEX by_time ON history(finished);
                CREATE INDEX by_file ON history(identity);
                CREATE TABLE dismissed (identity TEXT PRIMARY KEY);
                PRAGMA user_version=1`);
                for (const entry of legacy.entries) upsert(db, entry, await identify(entry));
            }
            const result = await operation(db);
            db.exec("COMMIT");
            return result;
        } finally {
            db.close(); // Rolls back an unfinished transaction.
        }
    });
}

// Keep a bounded, backward-compatible snapshot of real transfers. Directory discoveries
// live in SQLite only, so importing a photo collection cannot evict the old receipts.
async function snapshot(db: DatabaseSync) {
    const entries = db.prepare("SELECT payload FROM history WHERE task NOT LIKE 'scan-%' ORDER BY finished DESC, rowid DESC LIMIT ?")
        .all(MAX_HISTORY_ITEMS) as SqlRow[];
    await writeDurableJson(getTransferHistoryOptions(), {
        version: TRANSFER_HISTORY_VERSION, entries: entries.map(decodeRow),
    });
}

async function identify(item: TransferHistoryItem) {
    if (!item.localFile || item.folderCount || item.direction !== "receive" || item.status !== "complete") return;
    const file = await observe(item.localFile).catch(() => undefined);
    return file && file.bytes === item.totalBytes ? file.key : undefined;
}

export function listTransferHistory() {
    return withHistory(db => rows(db).map(decodeRow));
}

export function historyItem(id: string) {
    return withHistory(db => {
        const row = db.prepare("SELECT payload, identity FROM history WHERE id=?").get(id) as SqlRow | undefined;
        return row && { item: decodeRow(row), key: row.identity };
    });
}

export function hasHistoryTask(task: string) {
    return withHistory(db => !!db.prepare("SELECT 1 FROM history WHERE task=?").get(task));
}

export async function historyWithAvailability() {
    const records = await withHistory(db => rows(db));
    const entries = records.map(decodeRow);
    let next = 0;
    async function worker() {
        while (next < entries.length) {
            const index = next++;
            const entry = entries[index];
            if (!entry.localFile || entry.direction !== "receive") continue;
            try {
                if (entry.folderCount) entry.missing = !(await fs.lstat(entry.localFile)).isDirectory();
                else {
                    const file = await observe(entry.localFile);
                    entry.missing = !file || !!records[index].identity && file.key !== records[index].identity;
                }
            } catch (error) {
                entry.missing = true;
                entry.unavailable = !["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
            }
        }
    }
    await Promise.all(Array.from({ length: 12 }, worker));
    return entries;
}

// A folder receipt covers its original contents, never later deliveries to that path.
function parentCovered(file: string, folders: Map<string, number>, created: number) {
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
        if (created <= (folders.get(dir) ?? -1)) return true;
        if (dir === path.dirname(dir)) return false;
    }
}

async function saveNative(db: DatabaseSync, item: TransferHistoryItem) {
    const key = await identify(item);
    // A direct receipt may arrive after the scanner has already observed the file.
    if (key) db.prepare("DELETE FROM history WHERE task=?").run("scan-" + key);
    if (item.folderCount && item.localFile && item.direction === "receive" && item.status === "complete") {
        const folders = new Map([[normalizeLocation(item.localFile), Date.parse(item.finishedAt)]]);
        const remove = db.prepare("DELETE FROM history WHERE task=?");
        for (const row of rows(db, "WHERE task LIKE 'scan-%'")) {
            const old = decodeRow(row);
            if (old.localFile && parentCovered(normalizeLocation(old.localFile), folders, Date.parse(old.startedAt))) remove.run(old.taskId);
        }
    }
    upsert(db, item, key);
}

export function recordTransferHistory(item: TransferHistoryItem) {
    return withHistory(async db => {
        await saveNative(db, item);
        await snapshot(db);
    });
}

export async function recordDirectHistory(
    items: TransferHistoryItem[],
    notify?: (saved: TransferHistoryItem[]) => void,
) {
    const saved = await withHistory(async db => {
        const exists = db.prepare("SELECT 1 FROM history WHERE task=?");
        const added: TransferHistoryItem[] = [];
        for (const item of items) {
            if (exists.get(item.taskId)) continue;
            await saveNative(db, item);
            added.push(item);
        }
        if (added.length) await snapshot(db);
        return added;
    });
    if (saved.length) notify?.(saved);
    return saved.reduce((count, item) => count + (item.folderCount ?? 1), 0);
}

export function reconcileInbox(files: ObservedFile[]) {
    return withHistory(async db => {
        const byKey = new Map<string, TransferHistoryItem>();
        const legacy = new Map<string, TransferHistoryItem>();
        const folders = new Map<string, number>();
        for (const row of rows(db, "WHERE json_extract(payload,'$.direction')='receive'")) {
            const entry = decodeRow(row);
            if (!entry.localFile || entry.status !== "complete") continue;
            const location = normalizeLocation(entry.localFile);
            if (entry.folderCount) folders.set(location, Math.max(folders.get(location) ?? 0, Date.parse(entry.finishedAt)));
            else if (row.identity) {
                if (!byKey.has(row.identity)) byKey.set(row.identity, entry);
            } else if (!legacy.has(location)) legacy.set(location, entry);
        }
        const ignored = db.prepare("SELECT 1 FROM dismissed WHERE identity=?");
        const seen = new Set<string>();
        let added = 0, moved = 0, updated = 0, nativeChanged = false;
        for (const file of files) {
            if (seen.has(file.key)) continue;
            seen.add(file.key);
            const location = normalizeLocation(file.path);
            const prior = legacy.get(location);
            const known = byKey.get(file.key);
            const item = known ?? (prior?.totalBytes === file.bytes ? prior : undefined);
            const destination = path.dirname(file.path);
            const fileName = path.basename(file.path);
            const finishedAt = new Date(Math.min(Date.now(), Math.max(file.created, file.changed))).toISOString();
            if (item) {
                if (!known) upsert(db, item, file.key);
                const renamed = item.localFile !== file.path;
                const scanned = item.taskId.startsWith("scan-");
                if (!renamed && (!scanned || item.totalBytes === file.bytes)) continue;
                if (renamed) moved++; else updated++;
                upsert(db, { ...item, localFile: file.path, destination, fileName,
                    ...(scanned ? { totalBytes: file.bytes, transferredBytes: file.bytes, finishedAt } : {}) }, file.key);
                if (!scanned) nativeChanged = true;
                continue;
            }
            if (ignored.get(file.key) || parentCovered(location, folders, file.created)) continue;
            const taskId = "scan-" + file.key;
            upsert(db, {
                id: taskId, taskId, fileName, direction: "receive", status: "complete",
                targetId: "inbox:unknown", targetName: "来源未知", targetHost: "目录补录",
                localFile: file.path, destination, totalBytes: file.bytes, transferredBytes: file.bytes,
                startedAt: new Date(Math.min(Date.parse(finishedAt), file.created || file.changed)).toISOString(),
                finishedAt,
            }, file.key);
            added++;
        }
        if (nativeChanged) await snapshot(db);
        return { added, moved, updated };
    });
}

export function syncPhoneReceipts(delivered: string[]) {
    return withHistory(async db => {
        const claimed = new Set(delivered);
        let changed = false;
        for (const row of rows(db, "WHERE json_extract(payload,'$.destination')='phone://pending'")) {
            const entry = decodeRow(row);
            if (entry.direction !== "send") continue;
            if (claimed.has(entry.taskId)) entry.destination = "phone://received";
            else if (Date.now() - Date.parse(entry.finishedAt) > 86400000) entry.destination = "phone://expired";
            else continue;
            upsert(db, entry);
            changed = true;
        }
        if (changed) await snapshot(db);
        return changed;
    });
}

export function relinkDownload(id: string, file: ObservedFile) {
    return withHistory(async db => {
        const row = db.prepare("SELECT payload, identity FROM history WHERE id=?").get(id) as SqlRow | undefined;
        if (!row) return false;
        const entry = decodeRow(row);
        if (entry.direction !== "receive" || entry.status !== "complete" || entry.folderCount ||
            entry.totalBytes !== file.bytes || !entry.localFile) return false;
        if (entry.taskId.startsWith("scan-") && row.identity !== file.key) return false;
        if (!entry.taskId.startsWith("scan-")) db.prepare("DELETE FROM history WHERE task=?").run("scan-" + file.key);
        upsert(db, { ...entry, destination: path.dirname(file.path), localFile: file.path,
            fileName: path.basename(file.path) }, file.key);
        await snapshot(db);
        return true;
    });
}

export function clearTransferHistory(files: ObservedFile[] = []) {
    return withHistory(async db => {
        db.exec(`INSERT OR IGNORE INTO dismissed SELECT identity FROM history WHERE identity IS NOT NULL;
            DELETE FROM history`);
        const ignore = db.prepare("INSERT OR IGNORE INTO dismissed VALUES (?)");
        for (const file of files) ignore.run(file.key);
        await snapshot(db);
    });
}

export async function flushTransferHistory() {
    await mutationQueue;
}
