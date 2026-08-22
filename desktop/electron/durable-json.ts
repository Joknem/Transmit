import crypto from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

const RENAME_RETRY_DELAYS_MS = [25, 75, 150];

export type DurableJsonFallbackReason = "missing" | "corrupt";

export type DurableJsonEvent = {
    time: string;
    label: string;
    kind:
        | "primary-quarantined"
        | "backup-quarantined"
        | "restored-from-backup"
        | "reset-after-corruption"
        | "backup-write-failed";
};

export type DurableJsonDecodeResult<T> = {
    value: T;
    rewrite?: boolean;
};

export type DurableJsonOptions<T> = {
    primaryPath: string;
    label: string;
    decode: (value: unknown) => DurableJsonDecodeResult<T> | null;
    createDefault: (
        reason: DurableJsonFallbackReason,
    ) => T | Promise<T>;
};

type DurableJsonCandidate<T> =
    | { state: "missing" }
    | { state: "invalid" }
    | { state: "valid"; decoded: DurableJsonDecodeResult<T> };

type DurableJsonEventListener = (
    event: DurableJsonEvent,
) => void | Promise<void>;

let eventListener: DurableJsonEventListener | undefined;
const pendingEvents: DurableJsonEvent[] = [];

function queuePendingEvent(event: DurableJsonEvent) {
    pendingEvents.push(event);
    if (pendingEvents.length > 100) {
        pendingEvents.shift();
    }
}

function deliverEvent(event: DurableJsonEvent) {
    if (!eventListener) {
        queuePendingEvent(event);
        return;
    }
    void Promise.resolve(eventListener(event)).catch(() => {
        queuePendingEvent(event);
    });
}

function publishEvent(label: string, kind: DurableJsonEvent["kind"]) {
    const event = { time: new Date().toISOString(), label, kind };
    if (!eventListener) {
        queuePendingEvent(event);
        return;
    }
    const events = [...pendingEvents.splice(0), event];
    events.forEach(deliverEvent);
}

export function setDurableJsonEventListener(
    listener: DurableJsonEventListener,
) {
    eventListener = listener;
    pendingEvents.splice(0).forEach(deliverEvent);
}

export function getDurableJsonPaths(primaryPath: string) {
    const userDataPath = path.dirname(primaryPath);
    return {
        backupPath: path.join(
            userDataPath,
            "backups",
            `${path.basename(primaryPath)}.bak`,
        ),
        recoveryDirectory: path.join(userDataPath, "recovery"),
    };
}

function isMissingFileError(error: unknown) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function isRetryableRenameError(error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EACCES" || code === "EBUSY" || code === "EPERM";
}

function wait(delayMs: number) {
    return new Promise<void>((resolve) => {
        setTimeout(resolve, delayMs);
    });
}

async function renameWithRetry(sourcePath: string, destinationPath: string) {
    for (let attempt = 0; ; attempt += 1) {
        try {
            await fs.rename(sourcePath, destinationPath);
            return;
        } catch (error) {
            const delayMs = RENAME_RETRY_DELAYS_MS[attempt];
            if (delayMs === undefined || !isRetryableRenameError(error)) {
                throw error;
            }
            await wait(delayMs);
        }
    }
}

async function syncDirectoryBestEffort(directoryPath: string) {
    let directoryHandle: fs.FileHandle | undefined;
    try {
        directoryHandle = await fs.open(directoryPath, "r");
        await directoryHandle.sync();
    } catch {
        // Windows does not consistently allow opening directories for fsync.
    } finally {
        await directoryHandle?.close().catch(() => undefined);
    }
}

async function writeTextAtomically(filePath: string, content: string) {
    const directoryPath = path.dirname(filePath);
    const temporaryPath = path.join(
        directoryPath,
        `.${path.basename(filePath)}.${process.pid}-${crypto.randomUUID()}.tmp`,
    );
    let temporaryHandle: fs.FileHandle | undefined;
    let committed = false;

    await fs.mkdir(directoryPath, { recursive: true, mode: 0o700 });
    try {
        temporaryHandle = await fs.open(temporaryPath, "wx", 0o600);
        await temporaryHandle.writeFile(content, "utf-8");
        await temporaryHandle.sync();
        await temporaryHandle.close();
        temporaryHandle = undefined;

        await renameWithRetry(temporaryPath, filePath);
        committed = true;
        await syncDirectoryBestEffort(directoryPath);
    } finally {
        await temporaryHandle?.close().catch(() => undefined);
        if (!committed) {
            await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
        }
    }
}

function serializeJson(value: unknown) {
    return `${JSON.stringify(value, null, 4)}\n`;
}

async function readCandidate<T>(
    filePath: string,
    decode: DurableJsonOptions<T>["decode"],
): Promise<DurableJsonCandidate<T>> {
    let content: string;
    try {
        content = await fs.readFile(filePath, "utf-8");
    } catch (error) {
        if (isMissingFileError(error)) {
            return { state: "missing" };
        }
        throw error;
    }

    try {
        const decoded = decode(JSON.parse(content) as unknown);
        return decoded ? { state: "valid", decoded } : { state: "invalid" };
    } catch {
        return { state: "invalid" };
    }
}

function createRecoveryFileName(filePath: string) {
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    return `${path.basename(filePath)}.corrupt-${timestamp}-${crypto.randomUUID()}`;
}

async function quarantineInvalidFile(
    filePath: string,
    recoveryDirectory: string,
) {
    await fs.mkdir(recoveryDirectory, { recursive: true, mode: 0o700 });
    const recoveryPath = path.join(
        recoveryDirectory,
        createRecoveryFileName(filePath),
    );

    try {
        await fs.rename(filePath, recoveryPath);
    } catch (error) {
        if (isMissingFileError(error)) {
            return;
        }

        await fs.copyFile(filePath, recoveryPath, fsConstants.COPYFILE_EXCL);
    }
}

function decodeForWrite<T>(options: DurableJsonOptions<T>, value: T) {
    const decoded = options.decode(value);
    if (!decoded) {
        throw new Error(`${options.label}格式无效`);
    }
    return decoded.value;
}

async function writeBackupBestEffort(backupPath: string, content: string) {
    try {
        await writeTextAtomically(backupPath, content);
        return true;
    } catch {
        return false;
    }
}

async function maintainBackupBestEffort<T>(
    options: DurableJsonOptions<T>,
    value: T,
) {
    const { backupPath, recoveryDirectory } = getDurableJsonPaths(
        options.primaryPath,
    );

    try {
        const backup = await readCandidate(backupPath, options.decode);
        if (
            backup.state === "valid" &&
            !backup.decoded.rewrite &&
            serializeJson(backup.decoded.value) === serializeJson(value)
        ) {
            return;
        }
        if (backup.state === "invalid") {
            await quarantineInvalidFile(backupPath, recoveryDirectory);
            publishEvent(options.label, "backup-quarantined");
        }
        await writeTextAtomically(backupPath, serializeJson(value));
    } catch {
        publishEvent(options.label, "backup-write-failed");
        // A readable primary file remains authoritative if backup upkeep fails.
    }
}

export async function writeDurableJson<T>(
    options: DurableJsonOptions<T>,
    value: T,
) {
    const canonicalValue = decodeForWrite(options, value);
    const content = serializeJson(canonicalValue);
    const { backupPath } = getDurableJsonPaths(options.primaryPath);

    await writeTextAtomically(options.primaryPath, content);
    if (!(await writeBackupBestEffort(backupPath, content))) {
        publishEvent(options.label, "backup-write-failed");
    }
}

export async function readDurableJson<T>(options: DurableJsonOptions<T>) {
    const { backupPath, recoveryDirectory } = getDurableJsonPaths(
        options.primaryPath,
    );
    const primary = await readCandidate(options.primaryPath, options.decode);

    if (primary.state === "valid") {
        const value = primary.decoded.value;
        if (primary.decoded.rewrite) {
            await writeDurableJson(options, value);
        } else {
            await maintainBackupBestEffort(options, value);
        }
        return value;
    }

    let fallbackReason: DurableJsonFallbackReason = "missing";
    if (primary.state === "invalid") {
        fallbackReason = "corrupt";
        await quarantineInvalidFile(options.primaryPath, recoveryDirectory);
        publishEvent(options.label, "primary-quarantined");
    }

    const backup = await readCandidate(backupPath, options.decode);
    if (backup.state === "valid") {
        const value = backup.decoded.value;
        await writeDurableJson(options, value);
        publishEvent(options.label, "restored-from-backup");
        return value;
    }

    if (backup.state === "invalid") {
        fallbackReason = "corrupt";
        await quarantineInvalidFile(backupPath, recoveryDirectory);
        publishEvent(options.label, "backup-quarantined");
    }

    const defaultValue = await options.createDefault(fallbackReason);
    await writeDurableJson(options, defaultValue);
    if (fallbackReason === "corrupt") {
        publishEvent(options.label, "reset-after-corruption");
    }
    return decodeForWrite(options, defaultValue);
}
