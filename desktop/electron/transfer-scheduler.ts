export type TransferSchedulerPermit = {
    readonly released: boolean;
    release: () => void;
};

type TransferWaiter = {
    batchId: string;
    taskId: string;
    resolve: (permit: TransferSchedulerPermit | undefined) => void;
};

export type TransferSchedulerSnapshot = {
    active: number;
    waiting: number;
    activeByBatch: Readonly<Record<string, number>>;
};

/**
 * A process-wide, cancellable scheduler. A permit is granted atomically only
 * when both the global and per-batch limits have room, so a task never holds
 * one limit while waiting for the other.
 */
export class TransferScheduler {
    private readonly waiters: TransferWaiter[] = [];
    private readonly waitingTaskIds = new Set<string>();
    private readonly activeTaskIds = new Set<string>();
    private readonly activeReleases = new Map<string, () => void>();
    private readonly activeByBatch = new Map<string, number>();

    constructor(
        private readonly globalLimit = 4,
        private readonly batchLimit = 2,
    ) {
        if (!Number.isInteger(globalLimit) || globalLimit < 1) {
            throw new RangeError("globalLimit must be a positive integer");
        }
        if (!Number.isInteger(batchLimit) || batchLimit < 1) {
            throw new RangeError("batchLimit must be a positive integer");
        }
    }

    acquire(
        batchId: string,
        taskId: string,
    ): Promise<TransferSchedulerPermit | undefined> {
        if (
            this.waitingTaskIds.has(taskId) ||
            this.activeTaskIds.has(taskId)
        ) {
            throw new Error(`Transfer task ${taskId} is already scheduled`);
        }

        return new Promise((resolve) => {
            this.waiters.push({ batchId, taskId, resolve });
            this.waitingTaskIds.add(taskId);
            this.drain();
        });
    }

    // Move only pending permits. Preserve relative order and both limits.
    prioritize(ids: Set<string>) {
        const first = this.waiters.filter(waiter => ids.has(waiter.taskId));
        if (!first.length) return false;
        const rest = this.waiters.filter(waiter => !ids.has(waiter.taskId));
        this.waiters.length = 0;
        for (const waiter of first) this.waiters.push(waiter);
        for (const waiter of rest) this.waiters.push(waiter);
        this.drain();
        return true;
    }

    cancel(taskId: string) {
        const index = this.waiters.findIndex(
            (waiter) => waiter.taskId === taskId,
        );
        if (index < 0) {
            return false;
        }

        const [waiter] = this.waiters.splice(index, 1);
        this.waitingTaskIds.delete(taskId);
        waiter.resolve(undefined);
        this.drain();
        return true;
    }

    revoke(taskId: string) {
        if (this.cancel(taskId)) {
            return true;
        }
        const release = this.activeReleases.get(taskId);
        if (!release) {
            return false;
        }
        release();
        return true;
    }

    snapshot(): TransferSchedulerSnapshot {
        return {
            active: this.activeTaskIds.size,
            waiting: this.waiters.length,
            activeByBatch: Object.fromEntries(this.activeByBatch),
        };
    }

    private drain() {
        while (this.activeTaskIds.size < this.globalLimit) {
            const nextIndex = this.waiters.findIndex(
                (waiter) =>
                    (this.activeByBatch.get(waiter.batchId) ?? 0) <
                    this.batchLimit,
            );
            if (nextIndex < 0) {
                return;
            }

            const [waiter] = this.waiters.splice(nextIndex, 1);
            this.waitingTaskIds.delete(waiter.taskId);
            this.activeTaskIds.add(waiter.taskId);
            this.activeByBatch.set(
                waiter.batchId,
                (this.activeByBatch.get(waiter.batchId) ?? 0) + 1,
            );

            let released = false;
            const permit: TransferSchedulerPermit = {
                get released() {
                    return released;
                },
                release: () => {
                    if (released) {
                        return;
                    }
                    released = true;
                    this.activeTaskIds.delete(waiter.taskId);
                    this.activeReleases.delete(waiter.taskId);
                    const nextBatchCount =
                        (this.activeByBatch.get(waiter.batchId) ?? 1) - 1;
                    if (nextBatchCount > 0) {
                        this.activeByBatch.set(
                            waiter.batchId,
                            nextBatchCount,
                        );
                    } else {
                        this.activeByBatch.delete(waiter.batchId);
                    }
                    this.drain();
                },
            };
            this.activeReleases.set(waiter.taskId, permit.release);
            waiter.resolve(permit);
        }
    }
}

export class AsyncMutex {
    private tail = Promise.resolve();

    async runExclusive<T>(operation: () => T | Promise<T>): Promise<T> {
        let release!: () => void;
        const previous = this.tail;
        this.tail = new Promise<void>((resolve) => {
            release = resolve;
        });
        await previous;
        try {
            return await operation();
        } finally {
            release();
        }
    }
}

export const processTransferScheduler = new TransferScheduler(4, 2);
