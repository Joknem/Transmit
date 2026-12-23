import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const userDataLocation = vi.hoisted(() => ({ value: "" }));

vi.mock("electron", () => ({
    app: {
        getPath: () => userDataLocation.value,
    },
}));

import {
    DEVICE_CONFIG_VERSION,
    getDeviceConfigBackupPath,
    getDeviceConfigPath,
    getDeviceConfigRecoveryDirectory,
    mutateDeviceConfig,
    readDeviceConfig,
    writeDeviceConfig,
    type DeviceConfig,
    type TargetConfigRecord,
} from "../electron/device-config";
import {
    MAX_HISTORY_ITEMS,
    TRANSFER_HISTORY_VERSION,
    clearTransferHistory,
    getTransferHistoryBackupPath,
    getTransferHistoryPath,
    getTransferHistoryRecoveryDirectory,
    listTransferHistory,
    recordTransferHistory,
} from "../electron/transfer-history";
import type { TransferHistoryItem } from "../electron/ipc";

let temporaryDirectory = "";

const emptyConfig: DeviceConfig = {
    version: DEVICE_CONFIG_VERSION,
    targets: [],
};

const macbookTarget: TargetConfigRecord = {
    id: "macbook",
    name: "Macbook",
    type: "pc",
    host: "192.0.2.10",
    source: "manual",
};

const historyItem: TransferHistoryItem = {
    id: "history-1",
    taskId: "task-1",
    direction: "send",
    fileName: "folder/file.txt",
    totalBytes: 128,
    transferredBytes: 128,
    targetId: "macbook",
    targetName: "Macbook",
    targetHost: "192.0.2.10",
    status: "complete",
    startedAt: "2026-08-21T08:00:00.000Z",
    finishedAt: "2026-08-21T08:00:01.000Z",
};

async function readJson(filePath: string) {
    return JSON.parse(await fs.readFile(filePath, "utf-8")) as unknown;
}

async function collectFiles(directoryPath: string): Promise<string[]> {
    try {
        const entries = await fs.readdir(directoryPath, { withFileTypes: true });
        const nestedFiles = await Promise.all(
            entries.map(async (entry) => {
                const entryPath = path.join(directoryPath, entry.name);
                return entry.isDirectory()
                    ? collectFiles(entryPath)
                    : [entryPath];
            }),
        );
        return nestedFiles.flat();
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return [];
        }
        throw error;
    }
}

async function expectNoTemporaryFiles() {
    const filePaths = await collectFiles(temporaryDirectory);
    expect(filePaths.filter((filePath) => filePath.endsWith(".tmp"))).toEqual(
        [],
    );
}

function failRenamesTo(destinationPath: string) {
    const originalRename = fs.rename.bind(fs);
    return vi.spyOn(fs, "rename").mockImplementation((source, destination) => {
        if (path.resolve(String(destination)) === path.resolve(destinationPath)) {
            return Promise.reject(
                Object.assign(new Error("rename failed"), { code: "EPERM" }),
            );
        }
        return originalRename(source, destination);
    });
}

async function listRecoveryFiles(directoryPath: string) {
    return (await collectFiles(directoryPath)).map((filePath) =>
        path.basename(filePath),
    );
}

function makeHistoryItem(index: number): TransferHistoryItem {
    const startedAt = new Date(Date.UTC(2026, 7, 21, 8, 0, index)).toISOString();
    const finishedAt = new Date(
        Date.UTC(2026, 7, 21, 8, 1, index),
    ).toISOString();
    return {
        ...historyItem,
        id: `history-${index}`,
        taskId: `task-${index}`,
        fileName: `file-${index}.txt`,
        startedAt,
        finishedAt,
    };
}

beforeEach(async () => {
    temporaryDirectory = await fs.mkdtemp(
        path.join(os.tmpdir(), "transmit-persistence-"),
    );
    userDataLocation.value = temporaryDirectory;
});

afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(temporaryDirectory, { force: true, recursive: true });
});

describe("device config persistence", () => {
    it("atomically writes matching primary and backup files", async () => {
        const config: DeviceConfig = {
            version: DEVICE_CONFIG_VERSION,
            targets: [macbookTarget],
        };

        await writeDeviceConfig(config);

        expect(await readJson(getDeviceConfigPath())).toEqual(config);
        expect(await readJson(getDeviceConfigBackupPath())).toEqual(config);
        await expectNoTemporaryFiles();
    });

    it("rejects an invalid current config instead of silently normalizing it", async () => {
        await writeDeviceConfig(emptyConfig);
        const invalidConfig = {
            version: DEVICE_CONFIG_VERSION,
            targets: [{ ...macbookTarget, id: undefined }],
        } as unknown as DeviceConfig;

        await expect(writeDeviceConfig(invalidConfig)).rejects.toThrow(
            "设备配置格式无效",
        );

        expect(await readJson(getDeviceConfigPath())).toEqual(emptyConfig);
        expect(await readJson(getDeviceConfigBackupPath())).toEqual(emptyConfig);
    });

    it("keeps the previous primary file and cleans temporary files if replacement fails", async () => {
        await writeDeviceConfig(emptyConfig);
        const previousContent = await fs.readFile(getDeviceConfigPath(), "utf-8");
        failRenamesTo(getDeviceConfigPath());

        await expect(
            writeDeviceConfig({
                version: DEVICE_CONFIG_VERSION,
                targets: [macbookTarget],
            }),
        ).rejects.toThrow("rename failed");

        expect(await fs.readFile(getDeviceConfigPath(), "utf-8")).toBe(
            previousContent,
        );
        await expectNoTemporaryFiles();
    });

    it("keeps a committed primary and repairs a stale backup after backup replacement fails", async () => {
        await writeDeviceConfig(emptyConfig);
        const renameSpy = failRenamesTo(getDeviceConfigBackupPath());
        const config: DeviceConfig = {
            version: DEVICE_CONFIG_VERSION,
            targets: [macbookTarget],
        };

        await expect(writeDeviceConfig(config)).resolves.toBeUndefined();
        expect(await readJson(getDeviceConfigPath())).toEqual(config);
        expect(await readJson(getDeviceConfigBackupPath())).toEqual(emptyConfig);

        renameSpy.mockRestore();
        await expect(readDeviceConfig()).resolves.toEqual(config);
        expect(await readJson(getDeviceConfigBackupPath())).toEqual(config);
        await expectNoTemporaryFiles();
    });

    it("restores a corrupt primary from backup and quarantines the damaged file", async () => {
        const config: DeviceConfig = {
            version: DEVICE_CONFIG_VERSION,
            targets: [macbookTarget],
        };
        await writeDeviceConfig(config);
        await fs.writeFile(getDeviceConfigPath(), "{broken", "utf-8");

        await expect(readDeviceConfig()).resolves.toEqual(config);

        expect(await readJson(getDeviceConfigPath())).toEqual(config);
        const recoveryFiles = await listRecoveryFiles(
            getDeviceConfigRecoveryDirectory(),
        );
        expect(
            recoveryFiles.some((name) => name.startsWith("config.json.corrupt-")),
        ).toBe(true);
    });

    it("isolates corrupt primary and backup files before creating a safe default", async () => {
        await fs.mkdir(path.dirname(getDeviceConfigBackupPath()), {
            recursive: true,
        });
        await fs.writeFile(getDeviceConfigPath(), "{broken-primary", "utf-8");
        await fs.writeFile(
            getDeviceConfigBackupPath(),
            "{broken-backup",
            "utf-8",
        );

        await expect(readDeviceConfig()).resolves.toEqual(emptyConfig);
        expect(await readJson(getDeviceConfigPath())).toEqual(emptyConfig);
        expect(await readJson(getDeviceConfigBackupPath())).toEqual(emptyConfig);
        expect(
            await listRecoveryFiles(getDeviceConfigRecoveryDirectory()),
        ).toHaveLength(2);
    });

    it("migrates a legacy config once and persists stable generated target ids", async () => {
        await fs.writeFile(
            getDeviceConfigPath(),
            `${JSON.stringify({
                default_target: "Macbook",
                targets: {
                    Macbook: {
                        type: "pc",
                        host: "192.0.2.10",
                        port: 22,
                        dest: "~/inbox",
                    },
                },
            })}\n`,
            "utf-8",
        );

        const firstRead = await readDeviceConfig();
        const secondRead = await readDeviceConfig();

        expect(firstRead.targets).toHaveLength(1);
        expect(firstRead.targets[0].id).toBe(secondRead.targets[0].id);
        expect(firstRead.defaultTargetId).toBe(firstRead.targets[0].id);
        expect(await readJson(getDeviceConfigBackupPath())).toEqual(firstRead);
    });

    it("serializes concurrent mutations without losing targets", async () => {
        await writeDeviceConfig(emptyConfig);

        await Promise.all(
            Array.from({ length: 12 }, (_, index) =>
                mutateDeviceConfig((config) => {
                    config.targets.push({
                        id: `target-${index}`,
                        name: `Target ${index}`,
                        type: "pc",
                        host: `192.0.2.${index + 1}`,
                        source: "manual",
                    });
                }),
            ),
        );

        const config = await readDeviceConfig();
        expect(config.targets).toHaveLength(12);
        expect(new Set(config.targets.map((target) => target.id)).size).toBe(12);
        expect(await readJson(getDeviceConfigBackupPath())).toEqual(config);
    });
});

describe("transfer history persistence", () => {
    it("commits matching primary and backup history files", async () => {
        await recordTransferHistory(historyItem);

        expect(await listTransferHistory()).toEqual([historyItem]);
        expect(await readJson(getTransferHistoryPath())).toEqual({
            version: TRANSFER_HISTORY_VERSION,
            entries: [historyItem],
        });
        expect(await readJson(getTransferHistoryBackupPath())).toEqual({
            version: TRANSFER_HISTORY_VERSION,
            entries: [historyItem],
        });
        await expectNoTemporaryFiles();
    });

    it("preserves the resolved download path alongside legacy entries", async () => {
        const received: TransferHistoryItem = {
            ...historyItem,
            direction: "receive",
            id: "download",
            taskId: "download",
            destination: temporaryDirectory,
            localFile: path.join(temporaryDirectory, "folder", "file (1).txt"),
        };
        await recordTransferHistory(historyItem);
        await recordTransferHistory(received);
        expect(await listTransferHistory()).toEqual(expect.arrayContaining([historyItem, received]));
    });

    it("keeps the previous history if primary replacement fails", async () => {
        await recordTransferHistory(historyItem);
        const previousContent = await fs.readFile(
            getTransferHistoryPath(),
            "utf-8",
        );
        failRenamesTo(getTransferHistoryPath());

        await expect(recordTransferHistory(makeHistoryItem(2))).rejects.toThrow(
            "rename failed",
        );

        expect(await fs.readFile(getTransferHistoryPath(), "utf-8")).toBe(
            previousContent,
        );
        await expectNoTemporaryFiles();
    });

    it("restores corrupt history from backup and quarantines the damaged file", async () => {
        await fs.mkdir(path.dirname(getTransferHistoryBackupPath()), { recursive: true });
        await fs.writeFile(getTransferHistoryBackupPath(), JSON.stringify({ version: 1, entries: [historyItem] }));
        await fs.writeFile(getTransferHistoryPath(), "{broken", "utf-8");

        await expect(listTransferHistory()).resolves.toEqual([historyItem]);

        expect(await readJson(getTransferHistoryPath())).toEqual({
            version: TRANSFER_HISTORY_VERSION,
            entries: [historyItem],
        });
        const recoveryFiles = await listRecoveryFiles(
            getTransferHistoryRecoveryDirectory(),
        );
        expect(
            recoveryFiles.some((name) =>
                name.startsWith("history.json.corrupt-"),
            ),
        ).toBe(true);
    });

    it("isolates corrupt primary and backup history before resetting", async () => {
        await fs.mkdir(path.dirname(getTransferHistoryBackupPath()), {
            recursive: true,
        });
        await fs.writeFile(getTransferHistoryPath(), "{broken-primary", "utf-8");
        await fs.writeFile(
            getTransferHistoryBackupPath(),
            "{broken-backup",
            "utf-8",
        );

        await expect(listTransferHistory()).resolves.toEqual([]);
        expect(await readJson(getTransferHistoryPath())).toEqual({
            version: TRANSFER_HISTORY_VERSION,
            entries: [],
        });
        expect(
            await listRecoveryFiles(getTransferHistoryRecoveryDirectory()),
        ).toHaveLength(2);
    });

    it("rejects malformed terminal entries without replacing readable history", async () => {
        await recordTransferHistory(historyItem);
        const invalidItem = {
            ...historyItem,
            id: "history-invalid",
            taskId: "task-invalid",
            transferredBytes: historyItem.totalBytes + 1,
        };

        await expect(recordTransferHistory(invalidItem)).rejects.toThrow(
            "传输历史格式无效",
        );
        expect(await listTransferHistory()).toEqual([historyItem]);
    });

    it("serializes concurrent writes and replaces an existing task record", async () => {
        await Promise.all(
            Array.from({ length: 12 }, (_, index) =>
                recordTransferHistory(makeHistoryItem(index + 1)),
            ),
        );
        await recordTransferHistory({
            ...makeHistoryItem(12),
            id: "history-12-updated",
            status: "failed",
            errorMessage: "connection lost",
        });

        const history = await listTransferHistory();
        expect(history).toHaveLength(12);
        expect(
            history.filter((item) => item.taskId === "task-12"),
        ).toEqual([
            expect.objectContaining({
                id: "history-12-updated",
                status: "failed",
            }),
        ]);
    });

    it("migrates legacy records and limits only the compatibility snapshot", async () => {
        const existingItems = Array.from(
            { length: MAX_HISTORY_ITEMS },
            (_, index) => makeHistoryItem(index + 1),
        );
        await fs.writeFile(
            getTransferHistoryPath(),
            `${JSON.stringify({
                version: TRANSFER_HISTORY_VERSION,
                entries: existingItems,
            })}\n`,
            "utf-8",
        );

        const newest = makeHistoryItem(MAX_HISTORY_ITEMS + 1);
        await recordTransferHistory(newest);
        const history = await listTransferHistory();

        expect(history).toHaveLength(MAX_HISTORY_ITEMS + 1);
        expect(JSON.parse(await fs.readFile(getTransferHistoryPath(), "utf8")).entries).toHaveLength(MAX_HISTORY_ITEMS);
        expect(history.some((item) => item.taskId === newest.taskId)).toBe(true);
        expect(history.some((item) => item.taskId === "task-1")).toBe(true);
    });

    it("clears both primary and backup so old history cannot be restored", async () => {
        await recordTransferHistory(historyItem);
        await clearTransferHistory();
        await fs.writeFile(getTransferHistoryPath(), "{broken", "utf-8");

        await expect(listTransferHistory()).resolves.toEqual([]);
        expect(await readJson(getTransferHistoryBackupPath())).toEqual({
            version: TRANSFER_HISTORY_VERSION,
            entries: [],
        });
    });
});
