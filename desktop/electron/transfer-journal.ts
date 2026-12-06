import { app } from "electron";
import crypto from "node:crypto";
import { isRelayDelivery, type RelayDelivery } from "./peer-protocol.js";
import path from "node:path";
import type {
    DownloadFilesRequest,
    RecoverableTransferItem,
    SendFilesRequest,
    TransferErrorCode,
    TransferStatus,
} from "./ipc.js";
import {
    readDurableJson,
    writeDurableJson,
    type DurableJsonDecodeResult,
} from "./durable-json.js";

export const TRANSFER_JOURNAL_VERSION = 1;

export type PersistedTransferTask = {
    id: string;
    status: TransferStatus;
    transferredBytes: number;
    totalBytes: number;
    finalPath?: string;
    temporaryPath?: string;
    sourceSize?: number;
    sourceModifiedAt?: string;
    errorMessage?: string;
    errorCode?: TransferErrorCode;
    retryable?: boolean;
    historyRecordedAt?: string;
    cleanupCompletedAt?: string;
    discardRequestedAt?: string;
    updatedAt: string;
};

type TransferJournalBatchBase = {
    delivery?: RelayDelivery;
    id: string;
    createdAt: string;
    startedAt: string;
    updatedAt: string;
    tasks: PersistedTransferTask[];
    downloadDirectoryLayout?: Record<string, Record<string, string>>;
};

export type SendTransferJournalBatch = TransferJournalBatchBase & {
    direction: "send";
    request: SendFilesRequest;
};

export type ReceiveTransferJournalBatch = TransferJournalBatchBase & {
    direction: "receive";
    request: DownloadFilesRequest;
};

export type TransferJournalBatch =
    | SendTransferJournalBatch
    | ReceiveTransferJournalBatch;

type TransferJournalFile = {
    version: typeof TRANSFER_JOURNAL_VERSION;
    batches: TransferJournalBatch[];
};

export type TransferTaskCheckpointPatch = Partial<
    Pick<
        PersistedTransferTask,
        | "status"
        | "transferredBytes"
        | "finalPath"
        | "temporaryPath"
        | "sourceSize"
        | "sourceModifiedAt"
        | "errorMessage"
        | "errorCode"
        | "retryable"
        | "historyRecordedAt"
        | "cleanupCompletedAt"
        | "discardRequestedAt"
    >
>;

export type TransferTaskCheckpointUpdate = {
    taskId: string;
    patch: TransferTaskCheckpointPatch;
};

const terminalStatuses = new Set<TransferStatus>([
    "complete",
    "failed",
    "canceled",
]);
const validStatuses = new Set<TransferStatus>([
    "waiting",
    "running",
    "paused",
    "interrupted",
    "verifying",
    "complete",
    "failed",
    "canceled",
]);
const validErrorCodes = new Set<TransferErrorCode>([
    "AUTHENTICATION_FAILED",
    "HOST_KEY_MISMATCH",
    "DNS_LOOKUP_FAILED",
    "CONNECTION_REFUSED",
    "CONNECTION_TIMEOUT",
    "CONNECTION_LOST",
    "PRIVATE_KEY_UNREADABLE",
    "PRIVATE_KEY_PASSPHRASE_REQUIRED",
    "DESTINATION_NOT_FOUND",
    "LOCAL_PERMISSION_DENIED",
    "REMOTE_PERMISSION_DENIED",
    "LOCAL_DISK_FULL",
    "REMOTE_DISK_FULL",
    "LOCAL_IO_ERROR",
    "REMOTE_IO_ERROR",
    "REMOTE_OPERATION_UNSUPPORTED",
    "SOURCE_NOT_FOUND",
    "SOURCE_CHANGED",
    "INVALID_PATH",
    "DESTINATION_CONFLICT",
    "SIZE_MISMATCH",
    "CHECKSUM_MISMATCH",
    "TASK_CONFLICT",
    "RESUME_STATE_INVALID",
    "UNKNOWN",
]);
const JOURNAL_KEYS = new Set(["version", "batches"]);
const BATCH_KEYS = new Set([
    "delivery",
    "id",
    "direction",
    "request",
    "createdAt",
    "startedAt",
    "updatedAt",
    "tasks",
    "downloadDirectoryLayout",
]);
const TASK_KEYS = new Set([
    "id",
    "status",
    "transferredBytes",
    "totalBytes",
    "finalPath",
    "temporaryPath",
    "sourceSize",
    "sourceModifiedAt",
    "errorMessage",
    "errorCode",
    "retryable",
    "historyRecordedAt",
    "cleanupCompletedAt",
    "discardRequestedAt",
    "updatedAt",
]);
const TRANSFER_FILE_KEYS = new Set([
    "id",
    "name",
    "size",
    "path",
    "type",
    "relativePath",
    "folderGroupId",
    "folderName",
    "modifiedAt",
]);
const SEND_REQUEST_KEYS = new Set([
    "targetId",
    "targetName",
    "host",
    "port",
    "username",
    "identityFile",
    "hostKeyFingerprint",
    "dest",
    "verification",
    "files",
]);
const RECEIVE_REQUEST_KEYS = new Set([
    "targetId",
    "targetName",
    "host",
    "port",
    "username",
    "identityFile",
    "hostKeyFingerprint",
    "localDirectory",
    "verification",
    "files",
    "directories",
]);
const DOWNLOAD_DIRECTORY_KEYS = new Set([
    "relativePath",
    "folderGroupId",
    "folderName",
]);
let mutationQueue: Promise<void> = Promise.resolve();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: Set<string>) {
    return Object.keys(value).every((key) => keys.has(key));
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.length > 0;
}

function isOptionalString(value: unknown) {
    return value === undefined || typeof value === "string";
}

function isOptionalNonEmptyString(value: unknown) {
    return value === undefined || isNonEmptyString(value);
}

function isIsoTimestamp(value: unknown): value is string {
    if (typeof value !== "string") {
        return false;
    }
    try {
        return new Date(value).toISOString() === value;
    } catch {
        return false;
    }
}

function isOptionalIsoTimestamp(value: unknown) {
    return value === undefined || isIsoTimestamp(value);
}

function isByteCount(value: unknown) {
    return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isOptionalPort(value: unknown) {
    return (
        value === undefined ||
        (Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 65535)
    );
}

function isOptionalVerification(value: unknown) {
    return value === undefined || value === "size" || value === "sha256";
}

function isTransferFile(value: unknown) {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, TRANSFER_FILE_KEYS)) {
        return false;
    }
    return (
        isNonEmptyString(value.id) &&
        isNonEmptyString(value.name) &&
        isNonEmptyString(value.path) &&
        isByteCount(value.size) &&
        isOptionalString(value.type) &&
        isOptionalNonEmptyString(value.relativePath) &&
        isOptionalNonEmptyString(value.folderGroupId) &&
        isOptionalNonEmptyString(value.folderName) &&
        isOptionalIsoTimestamp(value.modifiedAt)
    );
}

function isDownloadDirectory(value: unknown) {
    return (
        isPlainRecord(value) &&
        hasOnlyKeys(value, DOWNLOAD_DIRECTORY_KEYS) &&
        isNonEmptyString(value.relativePath) &&
        isNonEmptyString(value.folderGroupId) &&
        isNonEmptyString(value.folderName)
    );
}

function isConnectionRequest(
    request: Record<string, unknown>,
    direction: TransferJournalBatch["direction"],
) {
    const allowedKeys =
        direction === "send" ? SEND_REQUEST_KEYS : RECEIVE_REQUEST_KEYS;
    if (!hasOnlyKeys(request, allowedKeys)) {
        return false;
    }
    if (
        !isNonEmptyString(request.targetId) ||
        !isNonEmptyString(request.targetName) ||
        !isNonEmptyString(request.host) ||
        !isOptionalPort(request.port) ||
        !isOptionalNonEmptyString(request.username) ||
        !isOptionalNonEmptyString(request.identityFile) ||
        !isOptionalNonEmptyString(request.hostKeyFingerprint) ||
        !isOptionalVerification(request.verification) ||
        !Array.isArray(request.files) ||
        request.files.length === 0 ||
        !request.files.every(isTransferFile)
    ) {
        return false;
    }

    if (direction === "send") {
        return isOptionalNonEmptyString(request.dest);
    }

    return (
        isNonEmptyString(request.localDirectory) &&
        path.isAbsolute(request.localDirectory) &&
        (request.directories === undefined ||
            (Array.isArray(request.directories) &&
                request.directories.every(isDownloadDirectory)))
    );
}

function normalizeTask(value: unknown): PersistedTransferTask | null {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, TASK_KEYS)) {
        return null;
    }
    if (
        !isNonEmptyString(value.id) ||
        !validStatuses.has(value.status as TransferStatus) ||
        !isByteCount(value.transferredBytes) ||
        !isByteCount(value.totalBytes) ||
        Number(value.transferredBytes) > Number(value.totalBytes) ||
        !isOptionalNonEmptyString(value.finalPath) ||
        !isOptionalNonEmptyString(value.temporaryPath) ||
        (Boolean(value.finalPath) !== Boolean(value.temporaryPath)) ||
        (value.sourceSize !== undefined && !isByteCount(value.sourceSize)) ||
        !isOptionalIsoTimestamp(value.sourceModifiedAt) ||
        !isOptionalNonEmptyString(value.errorMessage) ||
        (value.errorCode !== undefined &&
            !validErrorCodes.has(value.errorCode as TransferErrorCode)) ||
        (value.retryable !== undefined && typeof value.retryable !== "boolean") ||
        !isOptionalIsoTimestamp(value.historyRecordedAt) ||
        !isOptionalIsoTimestamp(value.cleanupCompletedAt) ||
        !isOptionalIsoTimestamp(value.discardRequestedAt) ||
        !isIsoTimestamp(value.updatedAt)
    ) {
        return null;
    }

    return {
        id: value.id,
        status: value.status as TransferStatus,
        transferredBytes: Number(value.transferredBytes),
        totalBytes: Number(value.totalBytes),
        ...(value.finalPath
            ? { finalPath: value.finalPath as string }
            : {}),
        ...(value.temporaryPath
            ? { temporaryPath: value.temporaryPath as string }
            : {}),
        ...(value.sourceSize !== undefined
            ? { sourceSize: Number(value.sourceSize) }
            : {}),
        ...(value.sourceModifiedAt
            ? { sourceModifiedAt: value.sourceModifiedAt as string }
            : {}),
        ...(value.errorMessage
            ? { errorMessage: value.errorMessage as string }
            : {}),
        ...(value.errorCode
            ? { errorCode: value.errorCode as TransferErrorCode }
            : {}),
        ...(typeof value.retryable === "boolean"
            ? { retryable: value.retryable }
            : {}),
        ...(value.historyRecordedAt
            ? { historyRecordedAt: value.historyRecordedAt as string }
            : {}),
        ...(value.cleanupCompletedAt
            ? { cleanupCompletedAt: value.cleanupCompletedAt as string }
            : {}),
        ...(value.discardRequestedAt
            ? { discardRequestedAt: value.discardRequestedAt as string }
            : {}),
        updatedAt: value.updatedAt,
    };
}

function normalizeDirectoryLayout(value: unknown) {
    if (value === undefined) {
        return undefined;
    }
    if (!isPlainRecord(value)) {
        return null;
    }
    const layout: Record<string, Record<string, string>> = Object.create(null);
    for (const [groupId, groupValue] of Object.entries(value)) {
        if (!isNonEmptyString(groupId) || !isPlainRecord(groupValue)) {
            return null;
        }
        const entries = Object.entries(groupValue);
        if (
            entries.some(
                ([relativePath, localPath]) =>
                    !isNonEmptyString(relativePath) ||
                    !isNonEmptyString(localPath) ||
                    !path.isAbsolute(localPath),
            )
        ) {
            return null;
        }
        layout[groupId] = Object.assign(Object.create(null), groupValue) as Record<
            string,
            string
        >;
    }
    return layout;
}

function normalizeBatch(value: unknown): TransferJournalBatch | null {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, BATCH_KEYS)) {
        return null;
    }
    if (
        !isNonEmptyString(value.id) ||
        (value.delivery !== undefined && !isRelayDelivery(value.delivery)) ||
        (value.direction !== "send" && value.direction !== "receive") ||
        !isIsoTimestamp(value.createdAt) ||
        !isIsoTimestamp(value.startedAt) ||
        !isIsoTimestamp(value.updatedAt) ||
        !Array.isArray(value.tasks) ||
        !isPlainRecord(value.request)
    ) {
        return null;
    }
    const request = value.request;
    if (!isConnectionRequest(request, value.direction)) {
        return null;
    }
    const tasks = value.tasks.map(normalizeTask);
    if (tasks.some((task) => task === null)) {
        return null;
    }
    const requestFiles = request.files as Array<Record<string, unknown>>;
    const fileIds = new Set(requestFiles.map((file) => file.id));
    const taskIds = new Set(tasks.map((task) => task?.id));
    if (
        fileIds.size !== requestFiles.length ||
        taskIds.size !== tasks.length ||
        taskIds.size !== fileIds.size ||
        tasks.some((task) => {
            if (!task || !fileIds.has(task.id)) {
                return true;
            }
            const file = requestFiles.find((item) => item.id === task.id);
            return (
                !file ||
                task.totalBytes !== file.size ||
                (task.sourceSize !== undefined &&
                    task.sourceSize !== file.size)
            );
        })
    ) {
        return null;
    }
    const downloadDirectoryLayout = normalizeDirectoryLayout(
        value.downloadDirectoryLayout,
    );
    if (
        downloadDirectoryLayout === null ||
        (value.direction === "send" && downloadDirectoryLayout !== undefined)
    ) {
        return null;
    }

    const base = {
        id: value.id,
        ...(value.delivery ? { delivery: value.delivery } : {}),
        createdAt: value.createdAt,
        startedAt: value.startedAt,
        updatedAt: value.updatedAt,
        tasks: tasks as PersistedTransferTask[],
        ...(downloadDirectoryLayout
            ? { downloadDirectoryLayout }
            : {}),
    };
    return value.direction === "send"
        ? {
              ...base,
              direction: "send",
              request: request as SendFilesRequest,
          }
        : {
              ...base,
              direction: "receive",
              request: request as DownloadFilesRequest,
          };
}

function decodeTransferJournal(
    value: unknown,
): DurableJsonDecodeResult<TransferJournalFile> | null {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, JOURNAL_KEYS)) {
        return null;
    }
    if (
        value.version !== TRANSFER_JOURNAL_VERSION ||
        !Array.isArray(value.batches)
    ) {
        return null;
    }
    const batches = value.batches.map(normalizeBatch);
    if (batches.some((batch) => batch === null)) {
        return null;
    }
    const batchIds = new Set(batches.map((batch) => batch?.id));
    const taskIds = new Set(
        batches.flatMap((batch) => batch?.tasks.map((task) => task.id) ?? []),
    );
    const taskCount = batches.reduce(
        (total, batch) => total + (batch?.tasks.length ?? 0),
        0,
    );
    if (batchIds.size !== batches.length || taskIds.size !== taskCount) {
        return null;
    }
    return {
        value: {
            version: TRANSFER_JOURNAL_VERSION,
            batches: batches as TransferJournalBatch[],
        },
    };
}

export function getTransferJournalPath() {
    return path.join(app.getPath("userData"), "transfers.json");
}

function getOptions() {
    return {
        primaryPath: getTransferJournalPath(),
        label: "传输恢复记录",
        decode: decodeTransferJournal,
        createDefault: (): TransferJournalFile => ({
            version: TRANSFER_JOURNAL_VERSION,
            batches: [],
        }),
    };
}

function enqueueMutation<T>(mutation: () => Promise<T>) {
    const result = mutationQueue.then(mutation, mutation);
    mutationQueue = result.then(
        () => undefined,
        () => undefined,
    );
    return result;
}

function readJournalNow() {
    return readDurableJson(getOptions());
}

function readJournal() {
    return enqueueMutation(readJournalNow);
}

export async function flushTransferJournal() {
    await enqueueMutation(async () => undefined);
}

function cloneBatch<T extends TransferJournalBatch>(batch: T): T {
    return structuredClone(batch);
}

export async function createTransferJournalBatch(
    direction: "send",
    request: SendFilesRequest,
    delivery?: RelayDelivery,
): Promise<SendTransferJournalBatch>;
export async function createTransferJournalBatch(
    direction: "receive",
    request: DownloadFilesRequest,
    delivery?: RelayDelivery,
): Promise<ReceiveTransferJournalBatch>;
export function createTransferJournalBatch(
    direction: "send" | "receive",
    request: SendFilesRequest | DownloadFilesRequest,
    delivery?: RelayDelivery,
) {
    return enqueueMutation(async () => {
        if (!Array.isArray(request.files) || request.files.length === 0) {
            throw Object.assign(new Error("传输任务不能为空"), {
                code: "TASK_CONFLICT",
            });
        }
        const requestedTaskIds = new Set(request.files.map((file) => file.id));
        if (requestedTaskIds.size !== request.files.length) {
            throw Object.assign(new Error("传输任务中存在重复文件"), {
                code: "TASK_CONFLICT",
            });
        }
        if (
            !isPlainRecord(request) ||
            !isConnectionRequest(request, direction)
        ) {
            throw Object.assign(new Error("传输请求包含无效字段或路径"), {
                code: "INVALID_PATH",
            });
        }

        const journal = await readJournalNow();
        const existingTaskIds = new Set(
            journal.batches.flatMap((batch) =>
                batch.tasks.map((task) => task.id),
            ),
        );
        const duplicate = request.files.find((file) =>
            existingTaskIds.has(file.id),
        );
        if (duplicate) {
            throw Object.assign(
                new Error(`任务 ${duplicate.name} 已存在于恢复队列`),
                { code: "TASK_CONFLICT" },
            );
        }
        const now = new Date().toISOString();
        const base = {
            id: crypto.randomUUID(),
            ...(delivery ? { delivery } : {}),
            createdAt: now,
            startedAt: now,
            updatedAt: now,
            tasks: request.files.map(
                (file): PersistedTransferTask => ({
                    id: file.id,
                    status: "waiting",
                    transferredBytes: 0,
                    totalBytes: file.size,
                    sourceSize: file.size,
                    ...(file.modifiedAt
                        ? { sourceModifiedAt: file.modifiedAt }
                        : {}),
                    updatedAt: now,
                }),
            ),
        };
        const batch: TransferJournalBatch =
            direction === "send"
                ? {
                      ...base,
                      direction,
                      request: structuredClone(request as SendFilesRequest),
                  }
                : {
                      ...base,
                      direction,
                      request: structuredClone(
                          request as DownloadFilesRequest,
                      ),
                  };
        journal.batches.push(batch);
        await writeDurableJson(getOptions(), journal);
        return cloneBatch(batch);
    });
}

function assertValidCheckpointPatch(patch: TransferTaskCheckpointPatch) {
    if (
        patch.transferredBytes !== undefined &&
        !isByteCount(patch.transferredBytes)
    ) {
        throw new RangeError("传输检查点字节数无效");
    }
    for (const timestamp of [
        patch.sourceModifiedAt,
        patch.historyRecordedAt,
        patch.cleanupCompletedAt,
        patch.discardRequestedAt,
    ]) {
        if (timestamp !== undefined && !isIsoTimestamp(timestamp)) {
            throw new TypeError("传输检查点时间格式无效");
        }
    }
}

function applyTransferTaskPatch(
    task: PersistedTransferTask,
    patch: TransferTaskCheckpointPatch,
    now: string,
    allowTransferredBytesDecrease: boolean,
) {
    const requestedTransferredBytes =
        patch.transferredBytes === undefined
            ? task.transferredBytes
            : Math.min(task.totalBytes, patch.transferredBytes);
    Object.assign(task, patch, {
        transferredBytes: allowTransferredBytesDecrease
            ? requestedTransferredBytes
            : Math.max(task.transferredBytes, requestedTransferredBytes),
        updatedAt: now,
    });
    if (
        patch.status &&
        patch.status !== "failed" &&
        patch.status !== "interrupted"
    ) {
        if (patch.errorMessage === undefined) {
            delete task.errorMessage;
        }
        if (patch.errorCode === undefined) {
            delete task.errorCode;
        }
        if (patch.retryable === undefined) {
            delete task.retryable;
        }
    }
}

function updateTransferJournalTaskInternal(
    batchId: string,
    taskId: string,
    patch: TransferTaskCheckpointPatch,
    allowTransferredBytesDecrease: boolean,
) {
    return enqueueMutation(async () => {
        assertValidCheckpointPatch(patch);
        const journal = await readJournalNow();
        const batch = journal.batches.find((item) => item.id === batchId);
        const task = batch?.tasks.find((item) => item.id === taskId);
        if (!batch || !task) {
            return false;
        }
        const now = new Date().toISOString();
        applyTransferTaskPatch(
            task,
            patch,
            now,
            allowTransferredBytesDecrease,
        );
        batch.updatedAt = now;
        await writeDurableJson(getOptions(), journal);
        return true;
    });
}

export function updateTransferJournalTask(
    batchId: string,
    taskId: string,
    patch: TransferTaskCheckpointPatch,
) {
    return updateTransferJournalTaskInternal(batchId, taskId, patch, false);
}

export function updateTransferJournalTasks(
    batchId: string,
    updates: TransferTaskCheckpointUpdate[],
) {
    return enqueueMutation(async () => {
        if (updates.length === 0) {
            return true;
        }
        const requestedIds = new Set<string>();
        updates.forEach(({ taskId, patch }) => {
            if (!taskId || requestedIds.has(taskId)) {
                throw new TypeError("批量传输检查点包含重复或空任务 ID");
            }
            requestedIds.add(taskId);
            assertValidCheckpointPatch(patch);
        });

        const journal = await readJournalNow();
        const batch = journal.batches.find((item) => item.id === batchId);
        if (!batch) {
            return false;
        }
        const tasksById = new Map(
            batch.tasks.map((task) => [task.id, task] as const),
        );
        if (updates.some(({ taskId }) => !tasksById.has(taskId))) {
            return false;
        }

        const now = new Date().toISOString();
        updates.forEach(({ taskId, patch }) => {
            applyTransferTaskPatch(
                tasksById.get(taskId)!,
                patch,
                now,
                false,
            );
        });
        batch.updatedAt = now;
        await writeDurableJson(getOptions(), journal);
        return true;
    });
}

export function reconcileTransferJournalTask(
    batchId: string,
    taskId: string,
    patch: TransferTaskCheckpointPatch,
) {
    return updateTransferJournalTaskInternal(batchId, taskId, patch, true);
}

export function updateTransferJournalLayout(
    batchId: string,
    layout: Record<string, Record<string, string>>,
) {
    return enqueueMutation(async () => {
        const journal = await readJournalNow();
        const batch = journal.batches.find((item) => item.id === batchId);
        if (!batch || batch.direction !== "receive") {
            return false;
        }
        batch.downloadDirectoryLayout = structuredClone(layout);
        batch.updatedAt = new Date().toISOString();
        await writeDurableJson(getOptions(), journal);
        return true;
    });
}

export async function getTransferJournalBatch(batchId: string) {
    const journal = await readJournal();
    const batch = journal.batches.find((item) => item.id === batchId);
    return batch ? cloneBatch(batch) : undefined;
}

export async function findTransferJournalBatches(taskIds: string[]) {
    const requestedIds = new Set(taskIds);
    const journal = await readJournal();
    return journal.batches
        .filter((batch) =>
            batch.tasks.some((task) => requestedIds.has(task.id)),
        )
        .map(cloneBatch);
}

export async function listTransferJournalBatches() {
    const journal = await readJournal();
    return journal.batches.map(cloneBatch);
}

export function markUnfinishedTransfersInterrupted() {
    return enqueueMutation(async () => {
        const journal = await readJournalNow();
        const now = new Date().toISOString();
        let changed = false;
        journal.batches.forEach((batch) => {
            let batchChanged = false;
            batch.tasks.forEach((task) => {
                if (
                    terminalStatuses.has(task.status) ||
                    task.status === "interrupted"
                ) {
                    return;
                }
                task.status = "interrupted";
                task.retryable = true;
                task.errorMessage = "应用已重新启动，可以从上次进度继续";
                delete task.errorCode;
                task.updatedAt = now;
                batchChanged = true;
            });
            if (batchChanged) {
                batch.updatedAt = now;
                changed = true;
            }
        });
        if (changed) {
            await writeDurableJson(getOptions(), journal);
        }
        return changed;
    });
}

export async function listRecoverableTransfers(): Promise<
    RecoverableTransferItem[]
> {
    const journal = await readJournal();
    return journal.batches.flatMap((batch) => {
        const files = new Map(
            batch.request.files.map((file) => [file.id, file] as const),
        );
        const destination =
            batch.direction === "send"
                ? batch.request.dest
                : batch.request.localDirectory;
        return batch.tasks.flatMap((task): RecoverableTransferItem[] => {
            if (
                terminalStatuses.has(task.status) ||
                task.discardRequestedAt
            ) {
                return [];
            }
            const file = files.get(task.id);
            if (!file) {
                return [];
            }
            return [
                {
                    id: task.id,
                    batchId: batch.id,
                    status: task.status as RecoverableTransferItem["status"],
                    direction: batch.direction,
                    fileName: file.relativePath ?? file.name,
                    totalBytes: task.totalBytes,
                    transferredBytes: task.transferredBytes,
                    targetId: batch.request.targetId,
                    targetName: batch.request.targetName,
                    targetHost: batch.request.host,
                    ...(batch.request.identityFile
                        ? { identityFile: batch.request.identityFile }
                        : {}),
                    ...(destination ? { destination } : {}),
                    ...(file.folderGroupId
                        ? { folderGroupId: file.folderGroupId }
                        : {}),
                    ...(file.folderName ? { folderName: file.folderName } : {}),
                    interruptedAt: task.updatedAt,
                    ...(task.retryable === undefined
                        ? {}
                        : { retryable: task.retryable }),
                    ...(task.errorMessage
                        ? { errorMessage: task.errorMessage }
                        : {}),
                    ...(task.errorCode ? { errorCode: task.errorCode } : {}),
                },
            ];
        });
    });
}

export function discardRecoverableTransferTasks(taskIds: string[]) {
    return enqueueMutation(async () => {
        const requestedIds = new Set(taskIds);
        if (
            requestedIds.size === 0 ||
            requestedIds.size !== taskIds.length ||
            taskIds.some((taskId) => !isNonEmptyString(taskId))
        ) {
            return [];
        }

        const journal = await readJournalNow();
        const selected = journal.batches.flatMap((batch) =>
            batch.tasks
                .filter((task) => requestedIds.has(task.id))
                .map((task) => ({ batch, task })),
        );
        if (
            selected.length !== requestedIds.size ||
            selected.some(
                ({ task }) =>
                    task.status !== "interrupted" ||
                    Boolean(task.discardRequestedAt),
            )
        ) {
            return [];
        }

        const now = new Date().toISOString();
        selected.forEach(({ batch, task }) => {
            task.discardRequestedAt = now;
            task.updatedAt = now;
            batch.updatedAt = now;
        });
        await writeDurableJson(getOptions(), journal);
        return selected.map(({ batch, task }) => ({
            batch: cloneBatch(batch),
            task: structuredClone(task),
        }));
    });
}

function isFinalizedTask(task: PersistedTransferTask) {
    return (
        terminalStatuses.has(task.status) &&
        Boolean(task.historyRecordedAt) &&
        Boolean(task.cleanupCompletedAt)
    );
}

export function removeTransferJournalBatchIfFinalized(batchId: string, deliveryFinalized = false) {
    return enqueueMutation(async () => {
        const journal = await readJournalNow();
        const batchIndex = journal.batches.findIndex(
            (batch) => batch.id === batchId,
        );
        if (
            batchIndex < 0 ||
            (journal.batches[batchIndex].delivery && !deliveryFinalized) ||
            !journal.batches[batchIndex].tasks.every(isFinalizedTask)
        ) {
            return false;
        }
        journal.batches.splice(batchIndex, 1);
        await writeDurableJson(getOptions(), journal);
        return true;
    });
}

export function removeSettledTransferJournalBatches() {
    return enqueueMutation(async () => {
        const journal = await readJournalNow();
        const nextBatches = journal.batches.filter(
            (batch) => batch.delivery || !batch.tasks.every(isFinalizedTask),
        );
        if (nextBatches.length === journal.batches.length) {
            return 0;
        }
        const removedCount = journal.batches.length - nextBatches.length;
        journal.batches = nextBatches;
        await writeDurableJson(getOptions(), journal);
        return removedCount;
    });
}
