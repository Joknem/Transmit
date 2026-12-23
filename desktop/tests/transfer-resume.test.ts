import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ssh2 from "ssh2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const remoteState = vi.hoisted(() => ({
    directories: new Set<string>(),
    files: new Map<string, Buffer>(),
    writeOptions: [] as Array<{
        path: string;
        flags?: string;
        start?: number;
    }>,
    activeWriteStreams: 0,
    maxActiveWriteStreams: 0,
    writeDelayMs: 0,
    mkdirCalls: new Map<string, number>(),
    mkdirErrorAfterCreatePath: undefined as string | undefined,
    nextWriteErrorCode: undefined as string | undefined,
    nextUnlinkErrorCode: undefined as string | number | undefined,
    connectCount: 0,
    clients: [] as Array<{
        emit: (event: string, ...args: unknown[]) => boolean;
    }>,
    holdConnections: false,
    connectErrorMessage: undefined as string | undefined,
    finalBeforeRename: undefined as
        | { path: string; contents: Buffer }
        | undefined,
    mtime: 1_786_822_400,
}));

vi.mock("ssh2", async () => {
    const actual = await vi.importActual<typeof import("ssh2")>("ssh2");
    const { EventEmitter } = await import("node:events");
    const { Readable, Writable } = await import("node:stream");
    const missingError = () =>
        Object.assign(new Error("No such file"), { code: 2 });

    const attributesFor = (remotePath: string) => {
        const file = remoteState.files.get(remotePath);
        if (file) {
            return {
                size: file.length,
                mtime: remoteState.mtime,
                isFile: () => true,
                isDirectory: () => false,
                isSymbolicLink: () => false,
            };
        }
        if (remoteState.directories.has(remotePath)) {
            return {
                size: 0,
                mtime: remoteState.mtime,
                isFile: () => false,
                isDirectory: () => true,
                isSymbolicLink: () => false,
            };
        }
        return undefined;
    };

    const sftp = {
        realpath: (_remotePath: string, callback: Function) =>
            callback(undefined, "/home/test"),
        stat: (remotePath: string, callback: Function) => {
            const attributes = attributesFor(remotePath);
            callback(attributes ? undefined : missingError(), attributes);
        },
        mkdir: (
            remotePath: string,
            _options: unknown,
            callback: Function,
        ) => {
            remoteState.mkdirCalls.set(
                remotePath,
                (remoteState.mkdirCalls.get(remotePath) ?? 0) + 1,
            );
            remoteState.directories.add(remotePath);
            if (remoteState.mkdirErrorAfterCreatePath === remotePath) {
                remoteState.mkdirErrorAfterCreatePath = undefined;
                callback(
                    Object.assign(new Error("File already exists"), {
                        code: "EEXIST",
                    }),
                );
                return;
            }
            callback(undefined);
        },
        unlink: (remotePath: string, callback: Function) => {
            if (remoteState.nextUnlinkErrorCode !== undefined) {
                const code = remoteState.nextUnlinkErrorCode;
                remoteState.nextUnlinkErrorCode = undefined;
                callback(Object.assign(new Error("unlink failed"), { code }));
                return;
            }
            remoteState.files.delete(remotePath);
            callback(undefined);
        },
        rename: (
            sourcePath: string,
            destinationPath: string,
            callback: Function,
        ) => {
            const source = remoteState.files.get(sourcePath);
            if (!source) {
                callback(missingError());
                return;
            }
            if (remoteState.finalBeforeRename) {
                remoteState.files.set(
                    remoteState.finalBeforeRename.path,
                    remoteState.finalBeforeRename.contents,
                );
                remoteState.finalBeforeRename = undefined;
            }
            if (remoteState.files.has(destinationPath)) {
                callback(Object.assign(new Error("File already exists"), {
                    code: 11,
                }));
                return;
            }
            remoteState.files.set(destinationPath, source);
            remoteState.files.delete(sourcePath);
            callback(undefined);
        },
        ext_openssh_rename: (
            sourcePath: string,
            destinationPath: string,
            callback: Function,
        ) => {
            sftp.rename(sourcePath, destinationPath, callback);
        },
        createReadStream: (
            remotePath: string,
            options: { start?: number } = {},
        ) => {
            const file = remoteState.files.get(remotePath);
            if (!file) {
                const stream = new Readable({ read: () => undefined });
                queueMicrotask(() => stream.destroy(missingError()));
                return stream;
            }
            return Readable.from(file.subarray(options.start ?? 0));
        },
        createWriteStream: (
            remotePath: string,
            options: { flags?: string; start?: number } = {},
        ) => {
            remoteState.writeOptions.push({ path: remotePath, ...options });
            let output =
                options.flags === "w"
                    ? Buffer.alloc(0)
                    : Buffer.from(remoteState.files.get(remotePath) ?? []);
            let position = options.start ?? 0;
            remoteState.files.set(remotePath, output);
            remoteState.activeWriteStreams += 1;
            remoteState.maxActiveWriteStreams = Math.max(
                remoteState.maxActiveWriteStreams,
                remoteState.activeWriteStreams,
            );
            const stream = new Writable({
                write(chunk: Buffer, _encoding, callback) {
                    const requiredLength = position + chunk.length;
                    if (requiredLength > output.length) {
                        output = Buffer.concat([
                            output,
                            Buffer.alloc(requiredLength - output.length),
                        ]);
                    }
                    chunk.copy(output, position);
                    position += chunk.length;
                    remoteState.files.set(remotePath, output);
                    if (remoteState.nextWriteErrorCode) {
                        const code = remoteState.nextWriteErrorCode;
                        remoteState.nextWriteErrorCode = undefined;
                        callback(Object.assign(new Error("connection lost"), {
                            code,
                        }));
                        return;
                    }
                    if (remoteState.writeDelayMs > 0) {
                        setTimeout(callback, remoteState.writeDelayMs);
                    } else {
                        callback();
                    }
                },
                final(callback) {
                    remoteState.files.set(remotePath, output);
                    callback();
                },
            });
            let streamClosed = false;
            stream.once("close", () => {
                if (streamClosed) {
                    return;
                }
                streamClosed = true;
                remoteState.activeWriteStreams -= 1;
            });
            return stream;
        },
    };

    class Client extends EventEmitter {
        private destroyed = false;

        connect() {
            remoteState.connectCount += 1;
            remoteState.clients.push(this);
            const connectErrorMessage = remoteState.connectErrorMessage;
            if (connectErrorMessage) {
                queueMicrotask(() =>
                    this.emit(
                        "error",
                        new Error(connectErrorMessage),
                    ),
                );
                return this;
            }
            if (!remoteState.holdConnections) {
                queueMicrotask(() => this.emit("ready"));
            }
            return this;
        }

        sftp(callback: Function) {
            callback(undefined, sftp);
        }

        end() {}

        destroy() {
            if (this.destroyed) {
                return;
            }
            this.destroyed = true;
            queueMicrotask(() => this.emit("close"));
        }
    }

    return {
        ...actual,
        Client,
        default: { ...actual.default, Client },
    };
});

import {
    cancelTransfer,
    interruptActiveTransfers,
    isTransferActive,
    pauseTransfer,
    prepareRemoteUploadDestination,
    resumeTransfer,
    downloadFilesWithSftp,
    sendFilesWithSftp,
    type TransferCheckpoint,
} from "../electron/transfer";
import type { TransferProgressEvent } from "../electron/ipc";

let temporaryDirectory = "";
const originalSshAuthSock = process.env.SSH_AUTH_SOCK;

beforeEach(async () => {
    delete process.env.SSH_AUTH_SOCK;
    temporaryDirectory = await fs.mkdtemp(
        path.join(os.tmpdir(), "transmit-resume-"),
    );
    remoteState.directories.clear();
    remoteState.files.clear();
    remoteState.writeOptions.length = 0;
    remoteState.activeWriteStreams = 0;
    remoteState.maxActiveWriteStreams = 0;
    remoteState.writeDelayMs = 0;
    remoteState.mkdirCalls.clear();
    remoteState.mkdirErrorAfterCreatePath = undefined;
    remoteState.nextWriteErrorCode = undefined;
    remoteState.nextUnlinkErrorCode = undefined;
    remoteState.connectCount = 0;
    remoteState.clients.length = 0;
    remoteState.holdConnections = false;
    remoteState.connectErrorMessage = undefined;
    remoteState.finalBeforeRename = undefined;
    remoteState.directories.add("/");
    remoteState.directories.add("/home");
    remoteState.directories.add("/home/test");
    remoteState.directories.add("/home/test/inbox");
});

afterEach(async () => {
    if (originalSshAuthSock === undefined) {
        delete process.env.SSH_AUTH_SOCK;
    } else {
        process.env.SSH_AUTH_SOCK = originalSshAuthSock;
    }
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
});

describe("transfer resume", () => {
    it("continues an upload from the actual remote partial-file size", async () => {
        const contents = Buffer.from("hello-resumable-upload");
        const sourcePath = path.join(temporaryDirectory, "upload.txt");
        await fs.writeFile(sourcePath, contents);
        const sourceStat = await fs.stat(sourcePath);
        const finalPath = "/home/test/inbox/upload.txt";
        const temporaryPath =
            "/home/test/inbox/.upload.txt.transmit-upload-task.part";
        remoteState.files.set(temporaryPath, contents.subarray(0, 6));
        const checkpoint: TransferCheckpoint = {
            taskId: "upload-task",
            direction: "send",
            finalPath,
            temporaryPath,
            transferredBytes: 2,
            totalBytes: contents.length,
            sourceSize: contents.length,
            sourceModifiedAt: sourceStat.mtime.toISOString(),
        };
        const updates: TransferProgressEvent[] = [];
        const savedCheckpoints: TransferCheckpoint[] = [];
        const cleanupResults: Array<{ taskId: string; completed: boolean }> = [];
        let verifyingPauseResponse: ReturnType<typeof pauseTransfer> | undefined;
        let verifyingResumeResponse: ReturnType<typeof resumeTransfer> | undefined;

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                username: "test",
                dest: "~/inbox",
                verification: "sha256",
                files: [
                    {
                        id: "upload-task",
                        name: "upload.txt",
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => {
                updates.push(update);
                if (update.status === "verifying") {
                    verifyingPauseResponse = pauseTransfer(update.id);
                    verifyingResumeResponse = resumeTransfer(update.id);
                }
            },
            {
                checkpoints: [checkpoint],
                onCheckpoint: (nextCheckpoint) => {
                    savedCheckpoints.push(nextCheckpoint);
                },
                onCleanup: async (result) => {
                    cleanupResults.push(result);
                    throw new Error("cleanup journal unavailable");
                },
            },
        );

        expect(response.ok).toBe(true);
        expect(remoteState.files.get(finalPath)).toEqual(contents);
        expect(remoteState.files.has(temporaryPath)).toBe(false);
        expect(remoteState.writeOptions[0]).toMatchObject({
            path: temporaryPath,
            flags: "r+",
            start: 6,
        });
        expect(savedCheckpoints.at(-1)).toMatchObject({
            taskId: "upload-task",
            transferredBytes: contents.length,
            completed: true,
        });
        expect(cleanupResults).toEqual([
            { taskId: "upload-task", completed: true },
        ]);
        expect(updates.at(-1)?.status).toBe("complete");
        expect(updates.some((update) => update.status === "verifying")).toBe(
            true,
        );
        expect(verifyingPauseResponse).toMatchObject({ ok: false });
        expect(verifyingResumeResponse).toMatchObject({ ok: false });
    });

    it("continues a download into the persisted final path", async () => {
        const contents = Buffer.from("hello-resumable-download");
        const remotePath = "/home/test/download.txt";
        remoteState.files.set(remotePath, contents);
        const finalPath = path.join(temporaryDirectory, "download.txt");
        const temporaryPath = path.join(
            temporaryDirectory,
            ".download.txt.transmit-download-task.part",
        );
        await fs.writeFile(temporaryPath, contents.subarray(0, 7));
        const modifiedAt = new Date(
            remoteState.mtime * 1000,
        ).toISOString();
        const checkpoint: TransferCheckpoint = {
            taskId: "download-task",
            direction: "receive",
            finalPath,
            temporaryPath,
            transferredBytes: 1,
            totalBytes: contents.length,
            sourceSize: contents.length,
            sourceModifiedAt: modifiedAt,
        };
        const updates: TransferProgressEvent[] = [];
        const savedCheckpoints: TransferCheckpoint[] = [];
        const cleanupResults: Array<{ taskId: string; completed: boolean }> = [];

        const response = await downloadFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                username: "test",
                localDirectory: temporaryDirectory,
                files: [
                    {
                        id: "download-task",
                        name: "download.txt",
                        path: remotePath,
                        size: contents.length,
                        modifiedAt,
                    },
                ],
            },
            (update) => updates.push(update),
            {
                checkpoints: [checkpoint],
                onCheckpoint: (nextCheckpoint) => {
                    savedCheckpoints.push(nextCheckpoint);
                },
                onCleanup: (result) => cleanupResults.push(result),
            },
        );

        expect(response.ok).toBe(true);
        expect(await fs.readFile(finalPath)).toEqual(contents);
        await expect(fs.access(temporaryPath)).rejects.toMatchObject({
            code: "ENOENT",
        });
        expect(savedCheckpoints.at(-1)).toMatchObject({
            taskId: "download-task",
            finalPath,
            transferredBytes: contents.length,
            completed: true,
        });
        expect(cleanupResults).toEqual([
            { taskId: "download-task", completed: true },
        ]);
        expect(updates.at(-1)?.status).toBe("complete");
    });

    it("recognizes a committed final file when the partial file is gone", async () => {
        const contents = Buffer.from("already-committed");
        const sourcePath = path.join(temporaryDirectory, "committed.txt");
        await fs.writeFile(sourcePath, contents);
        const sourceStat = await fs.stat(sourcePath);
        const finalPath = "/home/test/inbox/committed.txt";
        const temporaryPath =
            "/home/test/inbox/.committed.txt.transmit-committed-task.part";
        remoteState.files.set(finalPath, contents);
        const updates: TransferProgressEvent[] = [];
        const checkpoints: TransferCheckpoint[] = [];

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "committed-task",
                        name: "committed.txt",
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => updates.push(update),
            {
                checkpoints: [
                    {
                        taskId: "committed-task",
                        direction: "send",
                        finalPath,
                        temporaryPath,
                        transferredBytes: contents.length - 1,
                        totalBytes: contents.length,
                        sourceSize: contents.length,
                        sourceModifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
                onCheckpoint: (checkpoint) => checkpoints.push(checkpoint),
            },
        );

        expect(response.ok).toBe(true);
        expect(remoteState.writeOptions).toEqual([]);
        expect(checkpoints.at(-1)).toMatchObject({
            completed: true,
            transferredBytes: contents.length,
        });
        expect(updates.at(-1)?.status).toBe("complete");
    });

    it("reports cleanup when a committed download is recovered", async () => {
        const contents = Buffer.from("already-downloaded");
        const remotePath = "/home/test/already-downloaded.txt";
        remoteState.files.set(remotePath, contents);
        const finalPath = path.join(temporaryDirectory, "already-downloaded.txt");
        const temporaryPath = path.join(
            temporaryDirectory,
            ".already-downloaded.txt.transmit-committed-download-task.part",
        );
        await fs.writeFile(finalPath, contents);
        const modifiedAt = new Date(remoteState.mtime * 1000).toISOString();
        const updates: TransferProgressEvent[] = [];
        const cleanupResults: Array<{ taskId: string; completed: boolean }> = [];

        const response = await downloadFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                localDirectory: temporaryDirectory,
                files: [
                    {
                        id: "committed-download-task",
                        name: "already-downloaded.txt",
                        path: remotePath,
                        size: contents.length,
                        modifiedAt,
                    },
                ],
            },
            (update) => updates.push(update),
            {
                checkpoints: [
                    {
                        taskId: "committed-download-task",
                        direction: "receive",
                        finalPath,
                        temporaryPath,
                        transferredBytes: contents.length,
                        totalBytes: contents.length,
                        sourceSize: contents.length,
                        sourceModifiedAt: modifiedAt,
                    },
                ],
                onCleanup: (result) => cleanupResults.push(result),
            },
        );

        expect(response.ok).toBe(true);
        expect(updates.at(-1)?.status).toBe("complete");
        expect(cleanupResults).toEqual([
            { taskId: "committed-download-task", completed: true },
        ]);
    });

    it("keeps a partial file and reports interrupted for retryable failures", async () => {
        const contents = Buffer.alloc(96 * 1024, 7);
        const sourcePath = path.join(temporaryDirectory, "unstable.bin");
        await fs.writeFile(sourcePath, contents);
        const sourceStat = await fs.stat(sourcePath);
        remoteState.nextWriteErrorCode = "ECONNRESET";
        const temporaryPath =
            "/home/test/inbox/.unstable.bin.transmit-unstable-task.part";
        const updates: TransferProgressEvent[] = [];
        const cleanupResults: Array<{ taskId: string; completed: boolean }> = [];
        let interruptedPauseResponse: ReturnType<typeof pauseTransfer> | undefined;
        let interruptedResumeResponse: ReturnType<typeof resumeTransfer> | undefined;

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "unstable-task",
                        name: "unstable.bin",
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => {
                updates.push(update);
                if (update.status === "interrupted") {
                    interruptedPauseResponse = pauseTransfer(update.id);
                    interruptedResumeResponse = resumeTransfer(update.id);
                }
            },
            {
                onCleanup: (result) => cleanupResults.push(result),
            },
        );

        expect(response.ok).toBe(false);
        expect(remoteState.files.get(temporaryPath)?.length).toBeGreaterThan(0);
        expect(updates.at(-1)).toMatchObject({
            status: "interrupted",
            errorCode: "CONNECTION_LOST",
            retryable: true,
        });
        expect(interruptedPauseResponse).toMatchObject({ ok: false });
        expect(interruptedResumeResponse).toMatchObject({ ok: false });
        expect(cleanupResults).toEqual([]);
    });

    it("only pauses waiting or running tasks and resumes only paused tasks", async () => {
        const contents = Buffer.from("pause-state-machine");
        const sourcePath = path.join(temporaryDirectory, "pause.txt");
        await fs.writeFile(sourcePath, contents);
        const sourceStat = await fs.stat(sourcePath);
        let controlled = false;
        let firstPause: ReturnType<typeof pauseTransfer> | undefined;
        let duplicatePause: ReturnType<typeof pauseTransfer> | undefined;
        let resume: ReturnType<typeof resumeTransfer> | undefined;
        let runningControlled = false;
        let runningPause: ReturnType<typeof pauseTransfer> | undefined;
        let runningResume: ReturnType<typeof resumeTransfer> | undefined;

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "pause-task",
                        name: "pause.txt",
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => {
                if (update.status === "waiting" && !controlled) {
                    controlled = true;
                    firstPause = pauseTransfer(update.id);
                    duplicatePause = pauseTransfer(update.id);
                    resume = resumeTransfer(update.id);
                }
                if (update.status === "running" && !runningControlled) {
                    runningControlled = true;
                    runningPause = pauseTransfer(update.id);
                    runningResume = resumeTransfer(update.id);
                }
            },
        );

        expect(response.ok).toBe(true);
        expect(firstPause).toEqual({ ok: true });
        expect(duplicatePause).toMatchObject({ ok: false });
        expect(resume).toEqual({ ok: true });
        expect(runningPause).toEqual({ ok: true });
        expect(runningResume).toEqual({ ok: true });
    });

    it("reports confirmed cleanup after canceling an active upload", async () => {
        const contents = Buffer.alloc(96 * 1024, 4);
        const sourcePath = path.join(temporaryDirectory, "cancel.bin");
        await fs.writeFile(sourcePath, contents);
        const sourceStat = await fs.stat(sourcePath);
        const temporaryPath =
            "/home/test/inbox/.cancel.bin.transmit-cancel-task.part";
        const cleanupResults: Array<{ taskId: string; completed: boolean }> = [];
        let canceled = false;

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "cancel-task",
                        name: "cancel.bin",
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => {
                if (update.status === "running" && !canceled) {
                    canceled = true;
                    expect(cancelTransfer(update.id)).toEqual({ ok: true });
                }
            },
            {
                onCleanup: (result) => cleanupResults.push(result),
            },
        );

        expect(response.ok).toBe(true);
        expect(remoteState.files.has(temporaryPath)).toBe(false);
        expect(cleanupResults).toEqual([
            { taskId: "cancel-task", completed: true },
        ]);
    });

    it("interrupts live controls idempotently without deleting their partial file", async () => {
        const contents = Buffer.alloc(96 * 1024, 3);
        const sourcePath = path.join(temporaryDirectory, "shutdown.bin");
        await fs.writeFile(sourcePath, contents);
        const sourceStat = await fs.stat(sourcePath);
        const temporaryPath =
            "/home/test/inbox/.shutdown.bin.transmit-shutdown-task.part";
        let interrupted = false;
        let firstInterrupt: string[] | undefined;
        let secondInterrupt: string[] | undefined;
        let activeDuringInterrupt = false;
        let pauseAfterInterrupt: ReturnType<typeof pauseTransfer> | undefined;

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "shutdown-task",
                        name: "shutdown.bin",
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => {
                if (update.status === "running" && !interrupted) {
                    interrupted = true;
                    firstInterrupt = interruptActiveTransfers();
                    secondInterrupt = interruptActiveTransfers();
                    activeDuringInterrupt = isTransferActive(update.id);
                }
                if (update.status === "interrupted") {
                    pauseAfterInterrupt = pauseTransfer(update.id);
                }
            },
        );

        expect(response.ok).toBe(false);
        expect(firstInterrupt).toEqual(["shutdown-task"]);
        expect(secondInterrupt).toEqual([]);
        expect(activeDuringInterrupt).toBe(true);
        expect(pauseAfterInterrupt).toMatchObject({ ok: false });
        expect(remoteState.files.has(temporaryPath)).toBe(true);
        expect(isTransferActive("shutdown-task")).toBe(false);
    });

    it("interrupts a waiting task before opening an SSH connection", async () => {
        const contents = Buffer.from("waiting-shutdown");
        const sourcePath = path.join(temporaryDirectory, "waiting.txt");
        await fs.writeFile(sourcePath, contents);
        const sourceStat = await fs.stat(sourcePath);
        const updates: TransferProgressEvent[] = [];
        let firstInterrupt: string[] | undefined;
        let secondInterrupt: string[] | undefined;

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "waiting-shutdown-task",
                        name: "waiting.txt",
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => {
                updates.push(update);
                if (update.status === "waiting") {
                    firstInterrupt = interruptActiveTransfers();
                    secondInterrupt = interruptActiveTransfers();
                }
            },
        );

        expect(response).toMatchObject({
            ok: false,
            taskIds: ["waiting-shutdown-task"],
        });
        expect(firstInterrupt).toEqual(["waiting-shutdown-task"]);
        expect(secondInterrupt).toEqual([]);
        expect(remoteState.connectCount).toBe(0);
        expect(updates.at(-1)).toMatchObject({
            status: "interrupted",
            errorCode: "CONNECTION_LOST",
            retryable: true,
        });
        expect(isTransferActive("waiting-shutdown-task")).toBe(false);
    });

    it("stops SSH fallback after exit interrupts a pending connection", async () => {
        const contents = Buffer.from("pending-connect");
        const sourcePath = path.join(temporaryDirectory, "pending-connect.txt");
        await fs.writeFile(sourcePath, contents);
        const sourceStat = await fs.stat(sourcePath);
        const updates: TransferProgressEvent[] = [];
        const cleanupResults: Array<{ taskId: string; completed: boolean }> = [];
        remoteState.holdConnections = true;

        const transfer = sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "pending-connect-task",
                        name: "pending-connect.txt",
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => updates.push(update),
            {
                onCleanup: (result) => cleanupResults.push(result),
            },
        );

        await vi.waitFor(() => expect(remoteState.connectCount).toBe(1));
        expect(interruptActiveTransfers()).toEqual(["pending-connect-task"]);
        const response = await transfer;

        expect(response.ok).toBe(false);
        expect(remoteState.connectCount).toBe(1);
        expect(updates.at(-1)).toMatchObject({
            status: "interrupted",
            errorCode: "CONNECTION_LOST",
            retryable: true,
        });
        expect(cleanupResults).toEqual([]);
        expect(isTransferActive("pending-connect-task")).toBe(false);
    });

    it("reports safe cleanup results after a non-retryable connection failure", async () => {
        const resumedContents = Buffer.from("resume-after-auth");
        const freshContents = Buffer.from("fresh-after-auth");
        const resumedSource = path.join(temporaryDirectory, "resumed-auth.txt");
        const freshSource = path.join(temporaryDirectory, "fresh-auth.txt");
        await fs.writeFile(resumedSource, resumedContents);
        await fs.writeFile(freshSource, freshContents);
        const resumedStat = await fs.stat(resumedSource);
        const freshStat = await fs.stat(freshSource);
        const finalPath = "/home/test/inbox/resumed-auth.txt";
        const temporaryPath =
            "/home/test/inbox/.resumed-auth.txt.transmit-resumed-auth-task.part";
        remoteState.files.set(temporaryPath, resumedContents.subarray(0, 3));
        remoteState.connectErrorMessage =
            "All configured authentication methods failed";
        const updates: TransferProgressEvent[] = [];
        const cleanupResults: Array<{ taskId: string; completed: boolean }> = [];

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "resumed-auth-task",
                        name: "resumed-auth.txt",
                        path: resumedSource,
                        size: resumedContents.length,
                        modifiedAt: resumedStat.mtime.toISOString(),
                    },
                    {
                        id: "fresh-auth-task",
                        name: "fresh-auth.txt",
                        path: freshSource,
                        size: freshContents.length,
                        modifiedAt: freshStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => updates.push(update),
            {
                checkpoints: [
                    {
                        taskId: "resumed-auth-task",
                        direction: "send",
                        finalPath,
                        temporaryPath,
                        transferredBytes: 3,
                        totalBytes: resumedContents.length,
                        sourceSize: resumedContents.length,
                        sourceModifiedAt: resumedStat.mtime.toISOString(),
                    },
                ],
                onCleanup: (result) => cleanupResults.push(result),
            },
        );

        expect(response.ok).toBe(false);
        expect(remoteState.files.has(temporaryPath)).toBe(true);
        expect(updates.filter((update) => update.status === "failed")).toEqual([
            expect.objectContaining({
                id: "resumed-auth-task",
                errorCode: "AUTHENTICATION_FAILED",
            }),
            expect.objectContaining({
                id: "fresh-auth-task",
                errorCode: "AUTHENTICATION_FAILED",
            }),
        ]);
        expect(cleanupResults).toEqual([
            { taskId: "resumed-auth-task", completed: false },
            { taskId: "fresh-auth-task", completed: true },
        ]);
    });

    it("cleans a local checkpoint after download authentication fails", async () => {
        const contents = Buffer.from("download-auth");
        const finalPath = path.join(temporaryDirectory, "download-auth.txt");
        const temporaryPath = path.join(
            temporaryDirectory,
            ".download-auth.txt.transmit-download-auth-task.part",
        );
        await fs.writeFile(temporaryPath, contents.subarray(0, 4));
        const modifiedAt = new Date(remoteState.mtime * 1000).toISOString();
        remoteState.connectErrorMessage =
            "All configured authentication methods failed";
        const cleanupResults: Array<{ taskId: string; completed: boolean }> = [];

        const response = await downloadFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                localDirectory: temporaryDirectory,
                files: [
                    {
                        id: "download-auth-task",
                        name: "download-auth.txt",
                        path: "/home/test/download-auth.txt",
                        size: contents.length,
                        modifiedAt,
                    },
                ],
            },
            () => undefined,
            {
                checkpoints: [
                    {
                        taskId: "download-auth-task",
                        direction: "receive",
                        finalPath,
                        temporaryPath,
                        transferredBytes: 4,
                        totalBytes: contents.length,
                        sourceSize: contents.length,
                        sourceModifiedAt: modifiedAt,
                    },
                ],
                onCleanup: (result) => cleanupResults.push(result),
            },
        );

        expect(response.ok).toBe(false);
        await expect(fs.access(temporaryPath)).rejects.toMatchObject({
            code: "ENOENT",
        });
        expect(cleanupResults).toEqual([
            { taskId: "download-auth-task", completed: true },
        ]);
    });

    it("never overwrites a mismatched persisted upload final", async () => {
        const contents = Buffer.from("expected-upload");
        const occupied = Buffer.from("occupied");
        const sourcePath = path.join(temporaryDirectory, "conflict.txt");
        await fs.writeFile(sourcePath, contents);
        const sourceStat = await fs.stat(sourcePath);
        const finalPath = "/home/test/inbox/conflict.txt";
        const temporaryPath =
            "/home/test/inbox/.conflict.txt.transmit-conflict-upload.part";
        remoteState.files.set(finalPath, occupied);
        const updates: TransferProgressEvent[] = [];

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "conflict-upload",
                        name: "conflict.txt",
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => updates.push(update),
            {
                checkpoints: [
                    {
                        taskId: "conflict-upload",
                        direction: "send",
                        finalPath,
                        temporaryPath,
                        transferredBytes: 0,
                        totalBytes: contents.length,
                        sourceSize: contents.length,
                        sourceModifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
        );

        expect(response.ok).toBe(false);
        expect(remoteState.files.get(finalPath)).toEqual(occupied);
        expect(remoteState.writeOptions).toEqual([]);
        expect(updates.at(-1)).toMatchObject({
            status: "failed",
            errorCode: "DESTINATION_CONFLICT",
            retryable: false,
        });
    });

    it("never overwrites a mismatched persisted download final", async () => {
        const contents = Buffer.from("expected-download");
        const occupied = Buffer.from("occupied");
        const remotePath = "/home/test/conflict-download.txt";
        remoteState.files.set(remotePath, contents);
        const finalPath = path.join(temporaryDirectory, "conflict-download.txt");
        const temporaryPath = path.join(
            temporaryDirectory,
            ".conflict-download.txt.transmit-conflict-download.part",
        );
        await fs.writeFile(finalPath, occupied);
        const modifiedAt = new Date(remoteState.mtime * 1000).toISOString();
        const updates: TransferProgressEvent[] = [];

        const response = await downloadFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                localDirectory: temporaryDirectory,
                files: [
                    {
                        id: "conflict-download",
                        name: "conflict-download.txt",
                        path: remotePath,
                        size: contents.length,
                        modifiedAt,
                    },
                ],
            },
            (update) => updates.push(update),
            {
                checkpoints: [
                    {
                        taskId: "conflict-download",
                        direction: "receive",
                        finalPath,
                        temporaryPath,
                        transferredBytes: 0,
                        totalBytes: contents.length,
                        sourceSize: contents.length,
                        sourceModifiedAt: modifiedAt,
                    },
                ],
            },
        );

        expect(response.ok).toBe(false);
        expect(await fs.readFile(finalPath)).toEqual(occupied);
        expect(updates.at(-1)).toMatchObject({
            status: "failed",
            errorCode: "DESTINATION_CONFLICT",
            retryable: false,
        });
    });

    it("does not overwrite a remote final created during commit", async () => {
        const contents = Buffer.from("new-upload");
        const occupied = Buffer.from("concurrent-owner");
        const sourcePath = path.join(temporaryDirectory, "remote-race.txt");
        await fs.writeFile(sourcePath, contents);
        const sourceStat = await fs.stat(sourcePath);
        const finalPath = "/home/test/inbox/remote-race.txt";
        remoteState.finalBeforeRename = { path: finalPath, contents: occupied };
        const updates: TransferProgressEvent[] = [];

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "remote-race-task",
                        name: "remote-race.txt",
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => updates.push(update),
        );

        expect(response.ok).toBe(false);
        expect(remoteState.files.get(finalPath)).toEqual(occupied);
        expect(updates.at(-1)).toMatchObject({
            status: "failed",
            errorCode: "DESTINATION_CONFLICT",
        });
    });

    it("does not overwrite a local final created during commit", async () => {
        const contents = Buffer.from("new-download");
        const occupied = Buffer.from("concurrent-owner");
        const remotePath = "/home/test/local-race.txt";
        const finalPath = path.join(temporaryDirectory, "local-race.txt");
        remoteState.files.set(remotePath, contents);
        const modifiedAt = new Date(remoteState.mtime * 1000).toISOString();
        const updates: TransferProgressEvent[] = [];
        const linkSpy = vi.spyOn(fs, "link").mockImplementationOnce(
            async (_temporaryPath, destinationPath) => {
                await fs.writeFile(destinationPath, occupied);
                throw Object.assign(new Error("already exists"), {
                    code: "EEXIST",
                });
            },
        );

        const response = await downloadFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                localDirectory: temporaryDirectory,
                files: [
                    {
                        id: "local-race-task",
                        name: "local-race.txt",
                        path: remotePath,
                        size: contents.length,
                        modifiedAt,
                    },
                ],
            },
            (update) => updates.push(update),
        );
        linkSpy.mockRestore();

        expect(response.ok).toBe(false);
        expect(await fs.readFile(finalPath)).toEqual(occupied);
        expect(updates.at(-1)).toMatchObject({
            status: "failed",
            errorCode: "DESTINATION_CONFLICT",
        });
    });

    it("still emits the primary failure when local cleanup fails", async () => {
        const contents = Buffer.from("tiny");
        const remotePath = "/home/test/cleanup.txt";
        remoteState.files.set(remotePath, contents);
        const finalPath = path.join(temporaryDirectory, "cleanup.txt");
        const temporaryPath = path.join(
            temporaryDirectory,
            ".cleanup.txt.transmit-cleanup-task.part",
        );
        await fs.writeFile(temporaryPath, Buffer.from("oversized"));
        const modifiedAt = new Date(remoteState.mtime * 1000).toISOString();
        const updates: TransferProgressEvent[] = [];
        const cleanupResults: Array<{ taskId: string; completed: boolean }> = [];
        const removeSpy = vi
            .spyOn(fs, "rm")
            .mockRejectedValueOnce(Object.assign(new Error("cleanup denied"), {
                code: "EACCES",
            }));

        const response = await downloadFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                localDirectory: temporaryDirectory,
                files: [
                    {
                        id: "cleanup-task",
                        name: "cleanup.txt",
                        path: remotePath,
                        size: contents.length,
                        modifiedAt,
                    },
                ],
            },
            (update) => updates.push(update),
            {
                checkpoints: [
                    {
                        taskId: "cleanup-task",
                        direction: "receive",
                        finalPath,
                        temporaryPath,
                        transferredBytes: 0,
                        totalBytes: contents.length,
                        sourceSize: contents.length,
                        sourceModifiedAt: modifiedAt,
                    },
                ],
                onCleanup: (result) => cleanupResults.push(result),
            },
        );
        removeSpy.mockRestore();

        expect(response.ok).toBe(false);
        expect(updates.at(-1)).toMatchObject({
            status: "failed",
            errorCode: "RESUME_STATE_INVALID",
            retryable: false,
        });
        expect(cleanupResults).toEqual([
            { taskId: "cleanup-task", completed: false },
        ]);
    });

    it("removes an invalid oversized partial file", async () => {
        const contents = Buffer.from("short");
        const sourcePath = path.join(temporaryDirectory, "short.txt");
        await fs.writeFile(sourcePath, contents);
        const sourceStat = await fs.stat(sourcePath);
        const finalPath = "/home/test/inbox/short.txt";
        const temporaryPath =
            "/home/test/inbox/.short.txt.transmit-short-task.part";
        remoteState.files.set(temporaryPath, Buffer.from("too-long"));
        const updates: TransferProgressEvent[] = [];
        const cleanupResults: Array<{ taskId: string; completed: boolean }> = [];

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "short-task",
                        name: "short.txt",
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => updates.push(update),
            {
                checkpoints: [
                    {
                        taskId: "short-task",
                        direction: "send",
                        finalPath,
                        temporaryPath,
                        transferredBytes: 1,
                        totalBytes: contents.length,
                        sourceSize: contents.length,
                        sourceModifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
                onCleanup: (result) => cleanupResults.push(result),
            },
        );

        expect(response.ok).toBe(false);
        expect(remoteState.files.has(temporaryPath)).toBe(false);
        expect(updates.at(-1)).toMatchObject({
            status: "failed",
            errorCode: "RESUME_STATE_INVALID",
            retryable: false,
        });
        expect(cleanupResults).toEqual([
            { taskId: "short-task", completed: true },
        ]);
    });

    it("reports an unsuccessful remote cleanup without hiding the failure", async () => {
        const contents = Buffer.from("short");
        const sourcePath = path.join(temporaryDirectory, "blocked-cleanup.txt");
        await fs.writeFile(sourcePath, contents);
        const sourceStat = await fs.stat(sourcePath);
        const finalPath = "/home/test/inbox/blocked-cleanup.txt";
        const temporaryPath =
            "/home/test/inbox/.blocked-cleanup.txt.transmit-blocked-cleanup-task.part";
        remoteState.files.set(temporaryPath, Buffer.from("too-long"));
        remoteState.nextUnlinkErrorCode = "EACCES";
        const updates: TransferProgressEvent[] = [];
        const cleanupResults: Array<{ taskId: string; completed: boolean }> = [];

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "blocked-cleanup-task",
                        name: "blocked-cleanup.txt",
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => updates.push(update),
            {
                checkpoints: [
                    {
                        taskId: "blocked-cleanup-task",
                        direction: "send",
                        finalPath,
                        temporaryPath,
                        transferredBytes: 1,
                        totalBytes: contents.length,
                        sourceSize: contents.length,
                        sourceModifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
                onCleanup: (result) => cleanupResults.push(result),
            },
        );

        expect(response.ok).toBe(false);
        expect(remoteState.files.has(temporaryPath)).toBe(true);
        expect(updates.at(-1)).toMatchObject({
            status: "failed",
            errorCode: "RESUME_STATE_INVALID",
        });
        expect(cleanupResults).toEqual([
            { taskId: "blocked-cleanup-task", completed: false },
        ]);
    });

    it("reuses the serialized folder layout instead of creating a numbered copy", async () => {
        const contents = Buffer.from("folder-layout");
        const remotePath = "/home/test/project/file.txt";
        remoteState.files.set(remotePath, contents);
        const restoredRoot = path.join(temporaryDirectory, "restored-project");
        const competingRoot = path.join(temporaryDirectory, "project");
        await fs.mkdir(competingRoot);
        const modifiedAt = new Date(
            remoteState.mtime * 1000,
        ).toISOString();
        const layouts: Array<Record<string, Record<string, string>>> = [];

        const response = await downloadFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                localDirectory: temporaryDirectory,
                directories: [
                    {
                        relativePath: "project",
                        folderGroupId: "project-group",
                        folderName: "project",
                    },
                ],
                files: [
                    {
                        id: "folder-file-task",
                        name: "file.txt",
                        path: remotePath,
                        size: contents.length,
                        modifiedAt,
                        relativePath: "project/file.txt",
                        folderGroupId: "project-group",
                        folderName: "project",
                    },
                ],
            },
            () => undefined,
            {
                downloadDirectoryLayout: {
                    "project-group": { project: restoredRoot },
                },
                onDirectoryLayout: (layout) => layouts.push(layout),
            },
        );

        expect(response.ok).toBe(true);
        expect(await fs.readFile(path.join(restoredRoot, "file.txt"))).toEqual(
            contents,
        );
        expect(layouts.at(-1)).toEqual({
            "project-group": { project: restoredRoot },
        });
        await expect(
            fs.access(path.join(temporaryDirectory, "project (1)")),
        ).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("runs at most two files in one batch and ensures a shared directory once", async () => {
        remoteState.writeDelayMs = 25;
        const files = await Promise.all(
            Array.from({ length: 5 }, async (_, index) => {
                const name = `file-${index}.txt`;
                const sourcePath = path.join(temporaryDirectory, name);
                const contents = Buffer.from(`contents-${index}`);
                await fs.writeFile(sourcePath, contents);
                const attributes = await fs.stat(sourcePath);
                return {
                    id: `batch-limit-${index}`,
                    name,
                    path: sourcePath,
                    relativePath: `shared/${name}`,
                    size: contents.length,
                    modifiedAt: attributes.mtime.toISOString(),
                };
            }),
        );

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files,
            },
            () => undefined,
        );

        expect(response.ok).toBe(true);
        expect(remoteState.maxActiveWriteStreams).toBe(2);
        expect(remoteState.mkdirCalls.get("/home/test/inbox/shared")).toBe(1);
    });

    it("limits active streams across batches to four", async () => {
        remoteState.writeDelayMs = 25;
        const makeFiles = async (prefix: string) =>
            Promise.all(
                Array.from({ length: 3 }, async (_, index) => {
                    const name = `${prefix}-${index}.txt`;
                    const sourcePath = path.join(temporaryDirectory, name);
                    const contents = Buffer.from(`${prefix}-${index}`);
                    await fs.writeFile(sourcePath, contents);
                    const attributes = await fs.stat(sourcePath);
                    return {
                        id: `${prefix}-task-${index}`,
                        name,
                        path: sourcePath,
                        size: contents.length,
                        modifiedAt: attributes.mtime.toISOString(),
                    };
                }),
            );
        const [firstFiles, secondFiles] = await Promise.all([
            makeFiles("first"),
            makeFiles("second"),
        ]);

        const responses = await Promise.all([
            sendFilesWithSftp(
                {
                    targetId: "first-target",
                    targetName: "First",
                    host: "127.0.0.1",
                    dest: "~/inbox",
                    files: firstFiles,
                },
                () => undefined,
            ),
            sendFilesWithSftp(
                {
                    targetId: "second-target",
                    targetName: "Second",
                    host: "127.0.0.1",
                    dest: "~/inbox",
                    files: secondFiles,
                },
                () => undefined,
            ),
        ]);

        expect(responses.every((response) => response.ok)).toBe(true);
        expect(remoteState.maxActiveWriteStreams).toBe(4);
    });

    it("releases no slot for a paused waiter until it is resumed", async () => {
        remoteState.writeDelayMs = 40;
        const files = await Promise.all(
            Array.from({ length: 3 }, async (_, index) => {
                const name = `paused-${index}.txt`;
                const sourcePath = path.join(temporaryDirectory, name);
                const contents = Buffer.from(`paused-${index}`);
                await fs.writeFile(sourcePath, contents);
                const attributes = await fs.stat(sourcePath);
                return {
                    id: `paused-task-${index}`,
                    name,
                    path: sourcePath,
                    size: contents.length,
                    modifiedAt: attributes.mtime.toISOString(),
                };
            }),
        );
        const running = new Set<string>();
        let pauseResult: ReturnType<typeof pauseTransfer> | undefined;

        const transfer = sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files,
            },
            (update) => {
                if (update.status === "running") {
                    running.add(update.id);
                }
                if (running.size === 2 && !pauseResult) {
                    pauseResult = pauseTransfer("paused-task-2");
                }
            },
        );

        await vi.waitFor(() => expect(pauseResult).toEqual({ ok: true }));
        await vi.waitFor(() =>
            expect(remoteState.activeWriteStreams).toBe(0),
        );
        expect(
            remoteState.writeOptions.some((item) =>
                item.path.includes("paused-2.txt"),
            ),
        ).toBe(false);
        expect(remoteState.maxActiveWriteStreams).toBe(2);

        expect(resumeTransfer("paused-task-2")).toEqual({ ok: true });
        const response = await transfer;
        expect(response.ok).toBe(true);
        expect(
            remoteState.writeOptions.some((item) =>
                item.path.includes("paused-2.txt"),
            ),
        ).toBe(true);
    });

    it("reserves same-name destinations and keeps failures in request order", async () => {
        const firstPath = path.join(temporaryDirectory, "source-a.txt");
        const secondPath = path.join(temporaryDirectory, "source-b.txt");
        await fs.writeFile(firstPath, "first");
        await fs.writeFile(secondPath, "second");
        const [firstStat, secondStat] = await Promise.all([
            fs.stat(firstPath),
            fs.stat(secondPath),
        ]);

        const sameNameResponse = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "same-name-a",
                        name: "same.txt",
                        path: firstPath,
                        size: firstStat.size,
                        modifiedAt: firstStat.mtime.toISOString(),
                    },
                    {
                        id: "same-name-b",
                        name: "same.txt",
                        path: secondPath,
                        size: secondStat.size,
                        modifiedAt: secondStat.mtime.toISOString(),
                    },
                ],
            },
            () => undefined,
        );

        expect(sameNameResponse.ok).toBe(true);
        expect(remoteState.files.has("/home/test/inbox/same.txt")).toBe(true);
        expect(remoteState.files.has("/home/test/inbox/same (1).txt")).toBe(
            true,
        );

        const validPath = path.join(temporaryDirectory, "valid.txt");
        await fs.writeFile(validPath, "valid");
        const validStat = await fs.stat(validPath);
        const failureResponse = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "missing-a",
                        name: "missing-a.txt",
                        path: path.join(temporaryDirectory, "missing-a.txt"),
                        size: 1,
                    },
                    {
                        id: "valid-between",
                        name: "valid.txt",
                        path: validPath,
                        size: validStat.size,
                        modifiedAt: validStat.mtime.toISOString(),
                    },
                    {
                        id: "missing-b",
                        name: "missing-b.txt",
                        path: path.join(temporaryDirectory, "missing-b.txt"),
                        size: 1,
                    },
                ],
            },
            () => undefined,
        );

        expect(failureResponse.ok).toBe(false);
        expect(failureResponse.taskIds).toEqual([
            "missing-a",
            "valid-between",
            "missing-b",
        ]);
        expect(failureResponse.message).toBe(
            "传输失败：missing-a.txt、missing-b.txt",
        );
        expect(remoteState.files.get("/home/test/inbox/valid.txt")).toEqual(
            Buffer.from("valid"),
        );
    });

    it("reserves same-name local destinations for concurrent downloads", async () => {
        const firstRemotePath = "/home/test/first/shared.txt";
        const secondRemotePath = "/home/test/second/shared.txt";
        remoteState.files.set(firstRemotePath, Buffer.from("first"));
        remoteState.files.set(secondRemotePath, Buffer.from("other"));
        const modifiedAt = new Date(remoteState.mtime * 1000).toISOString();

        const response = await downloadFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                localDirectory: temporaryDirectory,
                files: [
                    {
                        id: "download-same-a",
                        name: "shared.txt",
                        path: firstRemotePath,
                        size: 5,
                        modifiedAt,
                    },
                    {
                        id: "download-same-b",
                        name: "shared.txt",
                        path: secondRemotePath,
                        size: 5,
                        modifiedAt,
                    },
                ],
            },
            () => undefined,
        );

        expect(response.ok).toBe(true);
        const downloaded = await Promise.all([
            fs.readFile(path.join(temporaryDirectory, "shared.txt"), "utf-8"),
            fs.readFile(
                path.join(temporaryDirectory, "shared (1).txt"),
                "utf-8",
            ),
        ]);
        expect(new Set(downloaded)).toEqual(new Set(["first", "other"]));
    });

    it("rejects duplicate recovered paths without deleting the first task's data", async () => {
        const firstPath = path.join(temporaryDirectory, "recovered-a.txt");
        const secondPath = path.join(temporaryDirectory, "recovered-b.txt");
        await fs.writeFile(firstPath, "first");
        await fs.writeFile(secondPath, "other");
        const [firstStat, secondStat] = await Promise.all([
            fs.stat(firstPath),
            fs.stat(secondPath),
        ]);
        const finalPath = "/home/test/inbox/recovered.txt";
        const temporaryPath =
            "/home/test/inbox/.recovered.txt.transmit-recovered-a.part";
        const cleanupResults: Array<{ taskId: string; completed: boolean }> = [];

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files: [
                    {
                        id: "recovered-a",
                        name: "recovered.txt",
                        path: firstPath,
                        size: firstStat.size,
                        modifiedAt: firstStat.mtime.toISOString(),
                    },
                    {
                        id: "recovered-b",
                        name: "recovered.txt",
                        path: secondPath,
                        size: secondStat.size,
                        modifiedAt: secondStat.mtime.toISOString(),
                    },
                ],
            },
            () => undefined,
            {
                checkpoints: [
                    {
                        taskId: "recovered-a",
                        direction: "send",
                        finalPath,
                        temporaryPath,
                        transferredBytes: 0,
                        totalBytes: firstStat.size,
                        sourceSize: firstStat.size,
                        sourceModifiedAt: firstStat.mtime.toISOString(),
                    },
                    {
                        taskId: "recovered-b",
                        direction: "send",
                        finalPath,
                        temporaryPath,
                        transferredBytes: 0,
                        totalBytes: secondStat.size,
                        sourceSize: secondStat.size,
                        sourceModifiedAt: secondStat.mtime.toISOString(),
                    },
                ],
                onCleanup: (result) => cleanupResults.push(result),
            },
        );

        expect(response.ok).toBe(false);
        expect(response.message).toBe("传输失败：recovered.txt");
        expect(remoteState.files.get(finalPath)).toEqual(Buffer.from("first"));
        expect(cleanupResults).toEqual(
            expect.arrayContaining([
                { taskId: "recovered-a", completed: true },
                { taskId: "recovered-b", completed: false },
            ]),
        );
    });

    it("handles a second socket error after a failed SFTP connection", async () => {
        remoteState.connectErrorMessage = "All configured authentication methods failed";
        const result = await prepareRemoteUploadDestination({
            host: "127.0.0.1", destination: "~/inbox",
        });
        expect(result.ok).toBe(false);
        expect(remoteState.clients.length).toBeGreaterThan(0);
        for (const client of remoteState.clients) {
            expect(() => client.emit("error", new Error("read ECONNRESET"))).not.toThrow();
        }
    });

    it("interrupts the whole batch when its shared SSH connection closes", async () => {
        remoteState.writeDelayMs = 100;
        const files = await Promise.all(
            Array.from({ length: 5 }, async (_, index) => {
                const name = `closed-${index}.txt`;
                const sourcePath = path.join(temporaryDirectory, name);
                const contents = Buffer.from(`closed-${index}`);
                await fs.writeFile(sourcePath, contents);
                const attributes = await fs.stat(sourcePath);
                return {
                    id: `closed-task-${index}`,
                    name,
                    path: sourcePath,
                    size: contents.length,
                    modifiedAt: attributes.mtime.toISOString(),
                };
            }),
        );
        const running = new Set<string>();
        let connectionClosed = false;

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                dest: "~/inbox",
                files,
            },
            (update) => {
                if (update.status === "running") {
                    running.add(update.id);
                }
                if (running.size === 2 && !connectionClosed) {
                    connectionClosed = true;
                    remoteState.clients[0]?.emit("error", new Error("Connection lost"));
                    remoteState.clients[0]?.emit("error", new Error("read ECONNRESET"));
                    remoteState.clients[0]?.emit("close");
                }
            },
        );

        expect(response.ok).toBe(false);
        expect(response.message).toBe(
            `传输已中断，可继续：${files.map((file) => file.name).join("、")}`,
        );
        expect(remoteState.writeOptions).toHaveLength(2);
        expect(remoteState.maxActiveWriteStreams).toBe(2);
    });

    it("checks and creates remote upload destinations without changing them during inspection", async () => {
        const missing = await prepareRemoteUploadDestination({
            host: "127.0.0.1",
            destination: "~/new/nested",
        });
        expect(missing).toEqual({
            ok: true,
            state: "missing",
            resolvedPath: "/home/test/new/nested",
        });
        expect(remoteState.mkdirCalls.size).toBe(0);

        remoteState.mkdirErrorAfterCreatePath = "/home/test/new";
        const created = await prepareRemoteUploadDestination({
            host: "127.0.0.1",
            destination: "~/new/nested",
            createIfMissing: true,
        });
        expect(created).toEqual({
            ok: true,
            state: "created",
            resolvedPath: "/home/test/new/nested",
        });
        expect(remoteState.directories.has("/home/test/new/nested")).toBe(true);

        const home = await prepareRemoteUploadDestination({
            host: "127.0.0.1",
            destination: "",
        });
        expect(home).toEqual({
            ok: true,
            state: "exists",
            resolvedPath: "/home/test",
        });
    });

    it("rejects a remote destination that is an ordinary file", async () => {
        remoteState.files.set("/home/test/occupied", Buffer.from("file"));

        const response = await prepareRemoteUploadDestination({
            host: "127.0.0.1",
            destination: "~/occupied",
            createIfMissing: true,
        });

        expect(response).toEqual({
            ok: false,
            state: "not-directory",
            resolvedPath: "/home/test/occupied",
            errorCode: "INVALID_PATH",
            message: "远端目标路径已存在，但不是目录",
        });

        remoteState.files.set("/home/test/parent-file", Buffer.from("file"));
        const nestedResponse = await prepareRemoteUploadDestination({
            host: "127.0.0.1",
            destination: "~/parent-file/child",
            createIfMissing: true,
        });
        expect(nestedResponse).toMatchObject({
            ok: false,
            state: "not-directory",
            resolvedPath: "/home/test/parent-file/child",
            errorCode: "INVALID_PATH",
        });
    });

    it("prefers a deferred passphrase error after the SSH agent fails", async () => {
        const encryptedIdentity = ssh2.utils.generateKeyPairSync("ed25519", {
            passphrase: "locked-for-test",
            cipher: "aes256-cbc",
            rounds: 4,
            comment: "transfer-deferred-passphrase",
        });
        const identityPath = path.join(temporaryDirectory, "locked-identity");
        await fs.writeFile(identityPath, encryptedIdentity.private);
        const sourcePath = path.join(temporaryDirectory, "deferred.txt");
        await fs.writeFile(sourcePath, "deferred");
        const sourceStat = await fs.stat(sourcePath);
        process.env.SSH_AUTH_SOCK = "test-agent";
        remoteState.connectErrorMessage =
            "All configured authentication methods failed";
        const updates: TransferProgressEvent[] = [];

        const response = await sendFilesWithSftp(
            {
                targetId: "macbook",
                targetName: "Macbook",
                host: "127.0.0.1",
                identityFile: identityPath,
                dest: "~/inbox",
                files: [
                    {
                        id: "deferred-passphrase-task",
                        name: "deferred.txt",
                        path: sourcePath,
                        size: sourceStat.size,
                        modifiedAt: sourceStat.mtime.toISOString(),
                    },
                ],
            },
            (update) => updates.push(update),
        );

        expect(response.ok).toBe(false);
        expect(updates.at(-1)).toMatchObject({
            status: "interrupted",
            errorCode: "PRIVATE_KEY_PASSPHRASE_REQUIRED",
            retryable: true,
        });
    });
});
