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
    getDeviceConfigPath,
    writeDeviceConfig,
} from "../electron/device-config";
import {
    listTransferHistory,
    recordTransferHistory,
} from "../electron/transfer-history";
import type { TransferHistoryItem } from "../electron/ipc";

let temporaryDirectory = "";

async function expectNoTemporaryFiles() {
    const names = await fs.readdir(temporaryDirectory);
    expect(names.filter((name) => name.endsWith(".tmp"))).toEqual([]);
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
    it("atomically replaces the previous config without leaving a temporary file", async () => {
        const config = {
            version: DEVICE_CONFIG_VERSION,
            targets: [
                {
                    id: "macbook",
                    name: "Macbook",
                    type: "pc" as const,
                    host: "192.0.2.10",
                    source: "manual" as const,
                },
            ],
        };

        await writeDeviceConfig({
            version: DEVICE_CONFIG_VERSION,
            targets: [],
        });
        await writeDeviceConfig(config);

        expect(
            JSON.parse(await fs.readFile(getDeviceConfigPath(), "utf-8")),
        ).toEqual(config);
        await expectNoTemporaryFiles();
    });

    it("keeps the previous file and cleans the temporary file if rename fails", async () => {
        const configPath = getDeviceConfigPath();
        const previousContent = '{"sentinel":"previous"}\n';
        await fs.writeFile(configPath, previousContent, "utf-8");
        vi.spyOn(fs, "rename").mockRejectedValueOnce(
            Object.assign(new Error("rename failed"), { code: "EPERM" }),
        );

        await expect(
            writeDeviceConfig({
                version: DEVICE_CONFIG_VERSION,
                targets: [],
            }),
        ).rejects.toThrow("rename failed");

        expect(await fs.readFile(configPath, "utf-8")).toBe(previousContent);
        await expectNoTemporaryFiles();
    });
});

describe("transfer history persistence", () => {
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

    it("commits readable history without leaving a temporary file", async () => {
        await recordTransferHistory(historyItem);

        expect(await listTransferHistory()).toEqual([historyItem]);
        await expectNoTemporaryFiles();
    });

    it("keeps the previous history and cleans the temporary file if rename fails", async () => {
        const historyPath = path.join(temporaryDirectory, "history.json");
        const previousContent = `${JSON.stringify(
            { version: 1, entries: [historyItem] },
            null,
            4,
        )}\n`;
        await fs.writeFile(historyPath, previousContent, "utf-8");
        vi.spyOn(fs, "rename").mockRejectedValueOnce(
            Object.assign(new Error("rename failed"), { code: "EPERM" }),
        );

        await expect(
            recordTransferHistory({
                ...historyItem,
                id: "history-2",
                taskId: "task-2",
            }),
        ).rejects.toThrow("rename failed");

        expect(await fs.readFile(historyPath, "utf-8")).toBe(previousContent);
        await expectNoTemporaryFiles();
    });
});
