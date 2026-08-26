import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SendFilesRequest } from "../electron/ipc";

const userDataLocation = vi.hoisted(() => ({ value: "" }));

vi.mock("electron", () => ({
    app: {
        getPath: () => userDataLocation.value,
    },
}));

import {
    createTransferJournalBatch,
    discardRecoverableTransferTasks,
    findTransferJournalBatches,
    flushTransferJournal,
    getTransferJournalBatch,
    getTransferJournalPath,
    listRecoverableTransfers,
    listTransferJournalBatches,
    markUnfinishedTransfersInterrupted,
    reconcileTransferJournalTask,
    removeSettledTransferJournalBatches,
    removeTransferJournalBatchIfFinalized,
    updateTransferJournalTask,
    updateTransferJournalTasks,
} from "../electron/transfer-journal";

let temporaryDirectory = "";

function createSendRequest(taskIds = ["task-1"]): SendFilesRequest {
    return {
        targetId: "macbook",
        targetName: "Macbook",
        host: "192.0.2.10",
        username: "tester",
        identityFile: "~/.ssh/id_ed25519",
        dest: "~/inbox",
        verification: "size",
        files: taskIds.map((id, index) => ({
            id,
            name: `report-${index + 1}.pdf`,
            size: 1024 + index,
            path: path.join(temporaryDirectory, `report-${index + 1}.pdf`),
            modifiedAt: "2026-08-22T08:00:00.000Z",
        })),
    };
}

beforeEach(async () => {
    await flushTransferJournal();
    temporaryDirectory = await fs.mkdtemp(
        path.join(os.tmpdir(), "transmit-journal-"),
    );
    userDataLocation.value = temporaryDirectory;
});

afterEach(async () => {
    vi.useRealTimers();
    await flushTransferJournal();
    await fs.rm(temporaryDirectory, { force: true, recursive: true });
});

describe("transfer recovery journal", () => {
    it("restores unfinished tasks as interrupted without losing checkpoints", async () => {
        const batch = await createTransferJournalBatch(
            "send",
            createSendRequest(),
        );
        await updateTransferJournalTask(batch.id, "task-1", {
            status: "running",
            transferredBytes: 384,
            finalPath: "/home/tester/inbox/report.pdf",
            temporaryPath: "/home/tester/inbox/.transmit-task-1.part",
        });

        await markUnfinishedTransfersInterrupted();

        expect(await listRecoverableTransfers()).toEqual([
            expect.objectContaining({
                id: "task-1",
                batchId: batch.id,
                status: "interrupted",
                direction: "send",
                transferredBytes: 384,
                errorMessage: "应用已重新启动，可以从上次进度继续",
            }),
        ]);
        expect(
            (await getTransferJournalBatch(batch.id))?.tasks[0],
        ).toMatchObject({
            status: "interrupted",
            finalPath: "/home/tester/inbox/report.pdf",
            temporaryPath: "/home/tester/inbox/.transmit-task-1.part",
        });
    });

    it("serializes reads and keeps normal progress monotonic while reconciliation may lower it", async () => {
        const batch = await createTransferJournalBatch(
            "send",
            createSendRequest(),
        );

        const firstUpdate = updateTransferJournalTask(batch.id, "task-1", {
            status: "running",
            transferredBytes: 800,
        });
        const queuedBatchRead = getTransferJournalBatch(batch.id);
        const queuedFind = findTransferJournalBatches(["task-1"]);
        const queuedList = listTransferJournalBatches();

        await expect(firstUpdate).resolves.toBe(true);
        expect((await queuedBatchRead)?.tasks[0].transferredBytes).toBe(800);
        expect((await queuedFind)[0].tasks[0].transferredBytes).toBe(800);
        expect((await queuedList)[0].tasks[0].transferredBytes).toBe(800);

        await updateTransferJournalTask(batch.id, "task-1", {
            transferredBytes: 200,
        });
        expect(
            (await getTransferJournalBatch(batch.id))?.tasks[0]
                .transferredBytes,
        ).toBe(800);

        const reconciliation = reconcileTransferJournalTask(
            batch.id,
            "task-1",
            { transferredBytes: 200 },
        );
        await flushTransferJournal();
        await expect(reconciliation).resolves.toBe(true);
        expect(
            (await getTransferJournalBatch(batch.id))?.tasks[0]
                .transferredBytes,
        ).toBe(200);
    });

    it("updates multiple task checkpoints atomically in one journal mutation", async () => {
        const batch = await createTransferJournalBatch(
            "send",
            createSendRequest(["task-1", "task-2"]),
        );

        await expect(
            updateTransferJournalTasks(batch.id, [
                {
                    taskId: "task-1",
                    patch: { status: "running", transferredBytes: 512 },
                },
                {
                    taskId: "task-2",
                    patch: { status: "paused", transferredBytes: 256 },
                },
            ]),
        ).resolves.toBe(true);
        expect((await getTransferJournalBatch(batch.id))?.tasks).toEqual([
            expect.objectContaining({
                id: "task-1",
                status: "running",
                transferredBytes: 512,
            }),
            expect.objectContaining({
                id: "task-2",
                status: "paused",
                transferredBytes: 256,
            }),
        ]);

        await expect(
            updateTransferJournalTasks(batch.id, [
                { taskId: "task-1", patch: { transferredBytes: 900 } },
                { taskId: "missing", patch: { transferredBytes: 900 } },
            ]),
        ).resolves.toBe(false);
        expect(
            (await getTransferJournalBatch(batch.id))?.tasks[0]
                .transferredBytes,
        ).toBe(512);
    });

    it("preserves an existing interrupted error and updates only changed batches", async () => {
        vi.useFakeTimers();
        vi.setSystemTime("2026-08-22T08:00:00.000Z");
        const interruptedBatch = await createTransferJournalBatch(
            "send",
            createSendRequest(["task-interrupted"]),
        );
        vi.setSystemTime("2026-08-22T08:01:00.000Z");
        await updateTransferJournalTask(
            interruptedBatch.id,
            "task-interrupted",
            {
                status: "interrupted",
                retryable: true,
                errorCode: "CONNECTION_LOST",
                errorMessage: "原始断线原因",
            },
        );
        const interruptedBefore = await getTransferJournalBatch(
            interruptedBatch.id,
        );

        const waitingBatch = await createTransferJournalBatch(
            "send",
            createSendRequest(["task-waiting"]),
        );
        vi.setSystemTime("2026-08-22T08:02:00.000Z");

        await expect(markUnfinishedTransfersInterrupted()).resolves.toBe(true);

        const interruptedAfter = await getTransferJournalBatch(
            interruptedBatch.id,
        );
        const waitingAfter = await getTransferJournalBatch(waitingBatch.id);
        expect(interruptedAfter?.updatedAt).toBe(interruptedBefore?.updatedAt);
        expect(interruptedAfter?.tasks[0]).toMatchObject({
            status: "interrupted",
            errorCode: "CONNECTION_LOST",
            errorMessage: "原始断线原因",
            updatedAt: "2026-08-22T08:01:00.000Z",
        });
        expect(waitingAfter).toMatchObject({
            updatedAt: "2026-08-22T08:02:00.000Z",
            tasks: [
                expect.objectContaining({
                    status: "interrupted",
                    updatedAt: "2026-08-22T08:02:00.000Z",
                }),
            ],
        });
    });

    it("removes only the requested fully finalized batch", async () => {
        const finalizedBatch = await createTransferJournalBatch(
            "send",
            createSendRequest(["task-finalized"]),
        );
        const pendingCleanupBatch = await createTransferJournalBatch(
            "send",
            createSendRequest(["task-pending-cleanup"]),
        );
        const finalizedAt = "2026-08-22T09:00:00.000Z";
        await updateTransferJournalTask(finalizedBatch.id, "task-finalized", {
            status: "complete",
            transferredBytes: 1024,
            historyRecordedAt: finalizedAt,
            cleanupCompletedAt: finalizedAt,
        });
        await updateTransferJournalTask(
            pendingCleanupBatch.id,
            "task-pending-cleanup",
            {
                status: "complete",
                transferredBytes: 1024,
            },
        );

        await expect(
            removeTransferJournalBatchIfFinalized(pendingCleanupBatch.id),
        ).resolves.toBe(false);
        await expect(
            removeTransferJournalBatchIfFinalized(finalizedBatch.id),
        ).resolves.toBe(true);
        expect(
            await getTransferJournalBatch(finalizedBatch.id),
        ).toBeUndefined();
        expect(
            await getTransferJournalBatch(pendingCleanupBatch.id),
        ).toBeDefined();
        await expect(removeSettledTransferJournalBatches()).resolves.toBe(0);

        await updateTransferJournalTask(
            pendingCleanupBatch.id,
            "task-pending-cleanup",
            {
                historyRecordedAt: finalizedAt,
                cleanupCompletedAt: finalizedAt,
            },
        );
        await expect(removeSettledTransferJournalBatches()).resolves.toBe(1);
        expect(
            await getTransferJournalBatch(pendingCleanupBatch.id),
        ).toBeUndefined();
    });

    it("marks a discard request atomically without deleting or settling tasks", async () => {
        const batch = await createTransferJournalBatch(
            "send",
            createSendRequest(["task-1", "task-2"]),
        );
        await markUnfinishedTransfersInterrupted();

        await expect(
            discardRecoverableTransferTasks(["task-1", "missing-task"]),
        ).resolves.toEqual([]);
        expect(
            (await getTransferJournalBatch(batch.id))?.tasks.every(
                (task) => !task.discardRequestedAt,
            ),
        ).toBe(true);

        const discarded = await discardRecoverableTransferTasks([
            "task-1",
            "task-2",
        ]);
        expect(discarded).toHaveLength(2);
        expect(discarded.map(({ task }) => task.status)).toEqual([
            "interrupted",
            "interrupted",
        ]);
        expect(
            discarded.every(({ task }) => Boolean(task.discardRequestedAt)),
        ).toBe(true);
        expect(await listRecoverableTransfers()).toEqual([]);

        const retainedBatch = await getTransferJournalBatch(batch.id);
        expect(retainedBatch?.tasks).toEqual([
            expect.objectContaining({
                id: "task-1",
                status: "interrupted",
                retryable: true,
                discardRequestedAt: expect.any(String),
            }),
            expect.objectContaining({
                id: "task-2",
                status: "interrupted",
                retryable: true,
                discardRequestedAt: expect.any(String),
            }),
        ]);
        await expect(
            discardRecoverableTransferTasks(["task-1", "task-2"]),
        ).resolves.toEqual([]);
        await expect(removeSettledTransferJournalBatches()).resolves.toBe(0);
    });

    it("rejects waiting tasks but allows discarding non-retryable interrupted tasks", async () => {
        const batch = await createTransferJournalBatch(
            "send",
            createSendRequest(),
        );

        await expect(
            discardRecoverableTransferTasks(["task-1"]),
        ).resolves.toEqual([]);
        await updateTransferJournalTask(batch.id, "task-1", {
            status: "interrupted",
            retryable: false,
            errorMessage: "源文件已变化",
            errorCode: "SOURCE_CHANGED",
        });
        expect(await listRecoverableTransfers()).toEqual([
            expect.objectContaining({
                id: "task-1",
                status: "interrupted",
                retryable: false,
                errorCode: "SOURCE_CHANGED",
            }),
        ]);
        await expect(
            discardRecoverableTransferTasks(["task-1"]),
        ).resolves.toEqual([
            expect.objectContaining({
                task: expect.objectContaining({
                    id: "task-1",
                    status: "interrupted",
                    retryable: false,
                    discardRequestedAt: expect.any(String),
                }),
            }),
        ]);
        expect(await listRecoverableTransfers()).toEqual([]);
    });

    it("rejects empty batches and duplicate ids within one request", async () => {
        const emptyRequest = createSendRequest();
        emptyRequest.files = [];
        await expect(
            createTransferJournalBatch("send", emptyRequest),
        ).rejects.toMatchObject({ code: "TASK_CONFLICT" });

        await expect(
            createTransferJournalBatch(
                "send",
                createSendRequest(["duplicate", "duplicate"]),
            ),
        ).rejects.toMatchObject({ code: "TASK_CONFLICT" });
        expect(await listTransferJournalBatches()).toEqual([]);
    });

    it("rejects secret fields before they can reach the durable journal", async () => {
        const request = {
            ...createSendRequest(),
            passphrase: "must-never-be-persisted",
        };

        await expect(
            createTransferJournalBatch(
                "send",
                request as SendFilesRequest,
            ),
        ).rejects.toMatchObject({ code: "INVALID_PATH" });
        expect(await listTransferJournalBatches()).toEqual([]);
    });

    it("rejects duplicate task ids already held by the journal", async () => {
        await createTransferJournalBatch("send", createSendRequest());

        await expect(
            createTransferJournalBatch("send", createSendRequest()),
        ).rejects.toMatchObject({ code: "TASK_CONFLICT" });
    });

    it("quarantines a journal containing a non-canonical timestamp and restores its backup", async () => {
        const batch = await createTransferJournalBatch(
            "send",
            createSendRequest(),
        );
        const primaryPath = getTransferJournalPath();
        const persisted = JSON.parse(
            await fs.readFile(primaryPath, "utf-8"),
        ) as {
            batches: Array<{
                tasks: Array<{ historyRecordedAt?: string }>;
            }>;
        };
        persisted.batches[0].tasks[0].historyRecordedAt =
            "2026-08-22T08:00:00+00:00";
        await fs.writeFile(primaryPath, JSON.stringify(persisted), "utf-8");

        const restored = await listTransferJournalBatches();

        expect(restored).toHaveLength(1);
        expect(restored[0].id).toBe(batch.id);
        expect(restored[0].tasks[0].historyRecordedAt).toBeUndefined();
        const recoveryFiles = await fs.readdir(
            path.join(temporaryDirectory, "recovery"),
        );
        expect(
            recoveryFiles.some((fileName) =>
                fileName.startsWith("transfers.json.corrupt-"),
            ),
        ).toBe(true);
    });
});
