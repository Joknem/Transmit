import { describe, expect, it } from "vitest";
import {
    classifyTransferError,
    TransferIntegrityError,
    TransferSourceChangedError,
    type TransferErrorCode,
} from "../electron/transfer-errors";

function codedError(code: string | number, message = "operation failed") {
    return Object.assign(new Error(message), { code });
}

function expectCode(
    error: unknown,
    expectedCode: TransferErrorCode,
    context?: Parameters<typeof classifyTransferError>[1],
) {
    const classified = classifyTransferError(error, context);
    expect(classified.code).toBe(expectedCode);
    return classified;
}

describe("classifyTransferError", () => {
    it("classifies SSH authentication and host-key failures as non-retryable", () => {
        const authentication = classifyTransferError(
            Object.assign(new Error("authentication failed"), {
                level: "client-authentication",
            }),
        );
        const hostKey = classifyTransferError(
            new Error("Host denied (verification failed)"),
        );

        expect(authentication).toMatchObject({
            code: "AUTHENTICATION_FAILED",
            category: "authentication",
            phase: "connect",
            retryable: false,
        });
        expect(hostKey).toMatchObject({
            code: "HOST_KEY_MISMATCH",
            category: "authentication",
            phase: "connect",
            retryable: false,
        });
    });

    it("keeps an encrypted private key recoverable after session unlock", () => {
        const classified = classifyTransferError(
            codedError(
                "PRIVATE_KEY_PASSPHRASE_REQUIRED",
                "private key passphrase required",
            ),
            { phase: "connect", resource: "identity" },
        );

        expect(classified).toMatchObject({
            code: "PRIVATE_KEY_PASSPHRASE_REQUIRED",
            category: "configuration",
            phase: "connect",
            retryable: true,
            message: "私钥已加密，请解锁本次会话后继续",
        });
    });

    it.each([
        [codedError("ENOTFOUND", "getaddrinfo ENOTFOUND macbook"), "DNS_LOOKUP_FAILED", false],
        [codedError("EAI_AGAIN"), "DNS_LOOKUP_FAILED", true],
        [codedError("ECONNREFUSED"), "CONNECTION_REFUSED", true],
        [codedError("ETIMEDOUT"), "CONNECTION_TIMEOUT", true],
        [codedError("ECONNRESET"), "CONNECTION_LOST", true],
        [codedError(7), "CONNECTION_LOST", true],
    ] as const)(
        "classifies network error %#",
        (error, expectedCode, retryable) => {
            expect(classifyTransferError(error)).toMatchObject({
                code: expectedCode,
                category: "network",
                retryable,
            });
        },
    );

    it("distinguishes local and remote permission failures", () => {
        const local = classifyTransferError(codedError("EACCES"), {
            direction: "receive",
            location: "local",
            operation: "write",
        });
        const remote = classifyTransferError(codedError(3), {
            direction: "receive",
            operation: "read",
        });

        expect(local).toMatchObject({
            code: "LOCAL_PERMISSION_DENIED",
            category: "filesystem",
            retryable: false,
            message: "没有权限写入本机保存位置",
        });
        expect(remote).toMatchObject({
            code: "REMOTE_PERMISSION_DENIED",
            category: "filesystem",
            retryable: false,
            message: "没有权限读取远端源文件",
        });
    });

    it("distinguishes local and remote disk exhaustion", () => {
        expectCode(codedError("ENOSPC"), "LOCAL_DISK_FULL", {
            location: "local",
        });
        expectCode(
            new Error("No space left on device"),
            "REMOTE_DISK_FULL",
            { location: "remote" },
        );
    });

    it("uses resource context to distinguish missing sources and destinations", () => {
        expect(
            classifyTransferError(codedError("ENOENT"), {
                resource: "source",
                location: "local",
            }),
        ).toMatchObject({
            code: "SOURCE_NOT_FOUND",
            message: "本机源文件不存在",
        });
        expect(
            classifyTransferError(codedError(2), {
                resource: "destination",
            }),
        ).toMatchObject({
            code: "DESTINATION_NOT_FOUND",
            message: "远端目标目录不存在",
        });
        expect(classifyTransferError(new Error("远端源文件不存在"))).toMatchObject({
            code: "SOURCE_NOT_FOUND",
            message: "远端源文件不存在",
        });
    });

    it("classifies private-key read failures before generic filesystem errors", () => {
        expect(classifyTransferError(codedError("EACCES"), {
            resource: "identity",
        })).toMatchObject({
            code: "PRIVATE_KEY_UNREADABLE",
            category: "configuration",
            phase: "connect",
            retryable: false,
        });
    });

    it("classifies SFTP status codes without relying on English messages", () => {
        expectCode(codedError(4), "REMOTE_IO_ERROR");
        expectCode(codedError(8), "REMOTE_OPERATION_UNSUPPORTED");
        expectCode(codedError(11), "DESTINATION_CONFLICT");
    });

    it("classifies invalid paths, duplicate tasks, and invalid resume state", () => {
        expectCode(new Error("下载相对路径无效"), "INVALID_PATH");
        expectCode(
            new Error("任务 demo 已经在传输队列中"),
            "TASK_CONFLICT",
        );
        expectCode(
            new Error("临时文件大于源文件"),
            "RESUME_STATE_INVALID",
        );
    });

    it("classifies integrity failures with a stable verify phase", () => {
        const sizeMismatch = classifyTransferError(
            new TransferIntegrityError("SIZE_MISMATCH", {
                expected: 1024,
                actual: 768,
            }),
            { phase: "commit" },
        );
        const checksumMismatch = classifyTransferError(
            new TransferIntegrityError("CHECKSUM_MISMATCH"),
        );

        expect(sizeMismatch).toMatchObject({
            code: "SIZE_MISMATCH",
            category: "integrity",
            phase: "verify",
            retryable: false,
        });
        expect(checksumMismatch).toMatchObject({
            code: "CHECKSUM_MISMATCH",
            category: "integrity",
            phase: "verify",
            retryable: false,
        });
    });

    it("classifies changed sources as non-retryable without a fresh task", () => {
        expect(
            classifyTransferError(new TransferSourceChangedError()),
        ).toMatchObject({
            code: "SOURCE_CHANGED",
            category: "integrity",
            phase: "verify",
            retryable: false,
        });
    });

    it("preserves an unknown error message and caller phase", () => {
        expect(classifyTransferError(new Error("unexpected failure"), {
            phase: "commit",
        })).toEqual({
            code: "UNKNOWN",
            category: "unknown",
            phase: "commit",
            retryable: false,
            message: "unexpected failure",
        });
    });
});
