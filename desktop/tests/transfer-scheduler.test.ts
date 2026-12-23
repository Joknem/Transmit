import { describe, expect, it } from "vitest";
import { TransferScheduler } from "../electron/transfer-scheduler.js";

describe("TransferScheduler", () => {
    it("limits a batch to two active transfers in FIFO order", async () => {
        const scheduler = new TransferScheduler(4, 2);
        const first = await scheduler.acquire("batch-a", "task-1");
        const second = await scheduler.acquire("batch-a", "task-2");
        let thirdGranted = false;
        const thirdPromise = scheduler
            .acquire("batch-a", "task-3")
            .then((permit) => {
                thirdGranted = true;
                return permit;
            });

        await Promise.resolve();
        expect(thirdGranted).toBe(false);
        expect(scheduler.snapshot()).toMatchObject({
            active: 2,
            waiting: 1,
            activeByBatch: { "batch-a": 2 },
        });

        first?.release();
        const third = await thirdPromise;
        expect(third).toBeDefined();
        expect(scheduler.snapshot().active).toBe(2);

        second?.release();
        third?.release();
        expect(scheduler.snapshot()).toMatchObject({ active: 0, waiting: 0 });
    });

    it("limits all batches to four active transfers", async () => {
        const scheduler = new TransferScheduler(4, 2);
        const permits = await Promise.all([
            scheduler.acquire("batch-a", "task-1"),
            scheduler.acquire("batch-a", "task-2"),
            scheduler.acquire("batch-b", "task-3"),
            scheduler.acquire("batch-b", "task-4"),
        ]);
        let fifthGranted = false;
        const fifthPromise = scheduler
            .acquire("batch-c", "task-5")
            .then((permit) => {
                fifthGranted = true;
                return permit;
            });

        await Promise.resolve();
        expect(fifthGranted).toBe(false);
        expect(scheduler.snapshot().active).toBe(4);

        permits[0]?.release();
        const fifth = await fifthPromise;
        expect(fifth).toBeDefined();
        permits.slice(1).forEach((permit) => permit?.release());
        fifth?.release();
        expect(scheduler.snapshot().active).toBe(0);
    });

    it("cancels a queued waiter without changing FIFO order", async () => {
        const scheduler = new TransferScheduler(1, 1);
        const first = await scheduler.acquire("batch-a", "task-1");
        const order: string[] = [];
        const secondPromise = scheduler
            .acquire("batch-a", "task-2")
            .then((permit) => {
                order.push("task-2");
                return permit;
            });
        const thirdPromise = scheduler
            .acquire("batch-a", "task-3")
            .then((permit) => {
                order.push("task-3");
                return permit;
            });

        expect(scheduler.cancel("task-2")).toBe(true);
        expect(await secondPromise).toBeUndefined();
        expect(order).toEqual(["task-2"]);

        first?.release();
        const third = await thirdPromise;
        expect(third).toBeDefined();
        expect(order).toEqual(["task-2", "task-3"]);
        third?.release();
    });

    it("revokes a pre-stream permit so the next waiter can run", async () => {
        const scheduler = new TransferScheduler(1, 1);
        const first = await scheduler.acquire("batch-a", "task-1");
        const secondPromise = scheduler.acquire("batch-a", "task-2");

        expect(scheduler.revoke("task-1")).toBe(true);
        expect(first?.released).toBe(true);
        const second = await secondPromise;
        expect(second).toBeDefined();
        expect(scheduler.snapshot()).toMatchObject({ active: 1, waiting: 0 });

        first?.release();
        second?.release();
        expect(scheduler.snapshot().active).toBe(0);
    });

    it("skips a batch-blocked waiter so other batches can use free capacity", async () => {
        const scheduler = new TransferScheduler(3, 1);
        const first = await scheduler.acquire("batch-a", "task-1");
        let blockedGranted = false;
        const blockedPromise = scheduler
            .acquire("batch-a", "task-2")
            .then((permit) => {
                blockedGranted = true;
                return permit;
            });
        const other = await scheduler.acquire("batch-b", "task-3");

        expect(blockedGranted).toBe(false);
        expect(other).toBeDefined();
        expect(scheduler.snapshot().active).toBe(2);

        first?.release();
        const blocked = await blockedPromise;
        other?.release();
        blocked?.release();
    });
});

it("优先传输只改变等待顺序，不抢占已开始的任务", async () => {
    const queue = new TransferScheduler(1, 1);
    const active = await queue.acquire("one", "a");
    const next = queue.acquire("one", "b");
    const last = queue.acquire("one", "c");
    expect(queue.prioritize(new Set(["a"]))).toBe(false);
    expect(queue.prioritize(new Set(["c"]))).toBe(true);
    expect(queue.snapshot()).toMatchObject({ active: 1, waiting: 2 });
    active?.release();
    expect(await Promise.race([next.then(() => "b"), last.then(() => "c")])).toBe("c");
    (await last)?.release();
    (await next)?.release();
    expect(queue.snapshot().active).toBe(0);
});
