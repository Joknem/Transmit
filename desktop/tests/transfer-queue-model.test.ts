import type { LucideIcon } from "lucide-react";
import { describe, expect, it } from "vitest";
import type { TransferItemData } from "../src/components/TransferItem";
import {
    createTransferQueueEntries,
    getTransferGroupActions,
    isProcessingTransferStatus,
    selectFeaturedTransferEntry,
    type TransferFolderEntry,
} from "../src/transfer-queue-model";

const TestIcon = (() => null) as unknown as LucideIcon;

function createTransfer(
    overrides: Partial<TransferItemData> & Pick<TransferItemData, "id">,
): TransferItemData {
    return {
        id: overrides.id,
        fileName: `${overrides.id}.txt`,
        size: "100 B",
        progress: 0,
        speed: "等待中",
        icon: TestIcon,
        color: "blue",
        totalBytes: 100,
        transferredBytes: 0,
        speedBytesPerSecond: 0,
        status: "waiting",
        targetId: "target-1",
        targetName: "Macbook",
        targetHost: "192.0.2.10",
        direction: "send",
        ...overrides,
    };
}

function expectFolder(
    entry: ReturnType<typeof createTransferQueueEntries>[number],
): TransferFolderEntry {
    expect(entry.kind).toBe("folder");
    if (entry.kind !== "folder") {
        throw new Error("Expected a folder queue entry");
    }
    return entry;
}

describe("createTransferQueueEntries", () => {
    it("groups folder children while preserving standalone order", () => {
        const entries = createTransferQueueEntries([
            createTransfer({ id: "plain-before" }),
            createTransfer({
                id: "folder-a",
                folderGroupId: "group-1",
                folderName: "项目资料",
            }),
            createTransfer({
                id: "folder-b",
                folderGroupId: "group-1",
                folderName: "项目资料",
            }),
            createTransfer({ id: "plain-after" }),
        ]);

        expect(entries.map((entry) => entry.kind)).toEqual([
            "file",
            "folder",
            "file",
        ]);
        expect(entries[0].id).toBe("plain-before");
        expect(expectFolder(entries[1]).children.map((child) => child.id)).toEqual([
            "folder-a",
            "folder-b",
        ]);
        expect(entries[2].id).toBe("plain-after");
    });

    it("isolates equal group ids by direction and target", () => {
        const entries = createTransferQueueEntries([
            createTransfer({ id: "send-one", folderGroupId: "shared" }),
            createTransfer({
                id: "receive-one",
                folderGroupId: "shared",
                direction: "receive",
            }),
            createTransfer({
                id: "send-two",
                folderGroupId: "shared",
                targetId: "target-2",
            }),
        ]);

        expect(entries).toHaveLength(3);
        expect(entries.every((entry) => entry.kind === "folder")).toBe(true);
        expect(
            entries.map((entry) => expectFolder(entry).children[0].id),
        ).toEqual(["send-one", "receive-one", "send-two"]);
    });

    it("calculates folder progress by bytes and sums only running speed", () => {
        const [entry] = createTransferQueueEntries([
            createTransfer({
                id: "small-complete",
                folderGroupId: "weighted",
                status: "complete",
                totalBytes: 100,
                transferredBytes: 100,
                speedBytesPerSecond: 999,
            }),
            createTransfer({
                id: "large-running",
                folderGroupId: "weighted",
                status: "running",
                totalBytes: 900,
                transferredBytes: 0,
                speedBytesPerSecond: 240,
            }),
        ]);
        const folder = expectFolder(entry);

        expect(folder.totalBytes).toBe(1_000);
        expect(folder.transferredBytes).toBe(100);
        expect(folder.progress).toBe(10);
        expect(folder.speedBytesPerSecond).toBe(240);
        expect(folder.completedCount).toBe(1);
        expect(folder.status).toBe("running");
    });

    it.each([
        [["complete", "complete"], "complete"],
        [["failed", "running"], "running"],
        [["running", "verifying", "interrupted"], "running"],
        [["paused", "verifying", "interrupted"], "verifying"],
        [["paused", "waiting", "interrupted"], "interrupted"],
        [["waiting", "paused"], "paused"],
        [["complete", "waiting"], "waiting"],
        [["complete", "failed", "canceled"], "failed"],
        [["complete", "canceled"], "canceled"],
    ] as const)("summarizes %j as %s", (statuses, expectedStatus) => {
        const [entry] = createTransferQueueEntries(
            statuses.map((status, index) =>
                createTransfer({
                    id: `child-${index}`,
                    folderGroupId: "status-group",
                    status,
                }),
            ),
        );

        expect(expectFolder(entry).status).toBe(expectedStatus);
    });

    it("reports terminal, interrupted, and verifying child counts", () => {
        const [entry] = createTransferQueueEntries(
            ([
                "complete",
                "failed",
                "canceled",
                "waiting",
                "interrupted",
                "verifying",
            ] as const).map(
                (status, index) =>
                    createTransfer({
                        id: `count-${index}`,
                        folderGroupId: "count-group",
                        status,
                        isRecovering: status === "interrupted",
                        isDiscarding: status === "canceled",
                    }),
            ),
        );
        const folder = expectFolder(entry);

        expect(folder.fileCount).toBe(6);
        expect(folder.completedCount).toBe(1);
        expect(folder.failedCount).toBe(1);
        expect(folder.canceledCount).toBe(1);
        expect(folder.interruptedCount).toBe(1);
        expect(folder.verifyingCount).toBe(1);
        expect(folder.recoveringCount).toBe(1);
        expect(folder.discardingCount).toBe(1);
    });
});

describe("getTransferGroupActions", () => {
    it("prioritizes active children over paused and interrupted children", () => {
        const actions = getTransferGroupActions([
            createTransfer({ id: "waiting", status: "waiting" }),
            createTransfer({ id: "paused", status: "paused" }),
            createTransfer({ id: "interrupted", status: "interrupted" }),
        ]);

        expect(actions.primaryAction).toBe("pause");
        expect(actions.pauseIds).toEqual(["waiting"]);
        expect(actions.resumeIds).toEqual([]);
        expect(actions.cancelIds).toEqual(["waiting", "paused"]);
        expect(actions.removeIds).toEqual(["interrupted"]);
    });

    it("does not expose resume while a child is verifying", () => {
        const actions = getTransferGroupActions([
            createTransfer({ id: "verifying", status: "verifying" }),
            createTransfer({ id: "interrupted", status: "interrupted" }),
        ]);

        expect(actions.primaryAction).toBeNull();
        expect(actions.resumeIds).toEqual([]);
        expect(actions.cancelIds).toEqual(["verifying"]);
    });

    it("resumes paused and interrupted children once no child is active", () => {
        const actions = getTransferGroupActions([
            createTransfer({ id: "paused", status: "paused" }),
            createTransfer({ id: "interrupted", status: "interrupted" }),
        ]);

        expect(actions.primaryAction).toBe("resume");
        expect(actions.resumeIds).toEqual(["paused", "interrupted"]);
    });

    it("disables all group actions while any child is recovering", () => {
        const actions = getTransferGroupActions([
            createTransfer({
                id: "recovering",
                status: "interrupted",
                isRecovering: true,
            }),
            createTransfer({ id: "paused", status: "paused" }),
        ]);

        expect(actions.isDisabled).toBe(true);
        expect(actions.primaryAction).toBeNull();
        expect(actions.pauseIds).toEqual([]);
        expect(actions.resumeIds).toEqual([]);
        expect(actions.cancelIds).toEqual([]);
        expect(actions.removeIds).toEqual([]);
    });

    it("disables all group actions while any child is being discarded", () => {
        const actions = getTransferGroupActions([
            createTransfer({
                id: "discarding",
                status: "interrupted",
                isDiscarding: true,
            }),
            createTransfer({ id: "paused", status: "paused" }),
        ]);

        expect(actions).toEqual({
            isDisabled: true,
            primaryAction: null,
            pauseIds: [],
            resumeIds: [],
            cancelIds: [],
            removeIds: [],
        });
    });

    it("does not resume non-retryable interrupted children but keeps them removable", () => {
        const actions = getTransferGroupActions([
            createTransfer({
                id: "retryable",
                status: "interrupted",
                retryable: true,
            }),
            createTransfer({
                id: "not-retryable",
                status: "interrupted",
                retryable: false,
            }),
        ]);

        expect(actions.primaryAction).toBe("resume");
        expect(actions.resumeIds).toEqual(["retryable"]);
        expect(actions.removeIds).toEqual(["retryable", "not-retryable"]);
    });
});

describe("queue summary selection", () => {
    it("counts running and verifying states as processing", () => {
        expect(isProcessingTransferStatus("running")).toBe(true);
        expect(isProcessingTransferStatus("verifying")).toBe(true);
        expect(isProcessingTransferStatus("waiting")).toBe(false);
        expect(isProcessingTransferStatus("interrupted")).toBe(false);
    });

    it("features verification before an older interrupted task", () => {
        const entries = createTransferQueueEntries([
            createTransfer({ id: "interrupted", status: "interrupted" }),
            createTransfer({ id: "verifying", status: "verifying" }),
        ]);

        expect(selectFeaturedTransferEntry(entries)?.id).toBe("verifying");
    });
});
