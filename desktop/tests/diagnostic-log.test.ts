import { describe, expect, it } from "vitest";
import { sanitizeDiagnosticData } from "../electron/diagnostic-log";

describe("diagnostic log sanitization", () => {
    it("redacts credentials and keeps useful non-sensitive fields", () => {
        expect(
            sanitizeDiagnosticData({
                targetId: "macbook",
                password: "secret-password",
                privateKey: "private-key-content",
                accessToken: "token-value",
                errorCode: "AUTH_FAILED",
            }),
        ).toEqual({
            targetId: "macbook",
            password: "[redacted]",
            privateKey: "[redacted]",
            accessToken: "[redacted]",
            errorCode: "AUTH_FAILED",
        });
    });

    it("reduces paths to their basename", () => {
        expect(
            sanitizeDiagnosticData({
                localPath: "C:\\Users\\Example\\Desktop\\report.pdf",
                remotePath: "/home/user/inbox/report.pdf",
                identityFile: "C:\\Users\\Example\\.ssh\\id_ed25519",
            }),
        ).toEqual({
            localPath: "…/report.pdf",
            remotePath: "…/report.pdf",
            identityFile: "…/id_ed25519",
        });
    });

    it("serializes errors without their stack", () => {
        const error = Object.assign(new Error("connection failed"), {
            code: "ECONNRESET",
        });
        expect(sanitizeDiagnosticData(error)).toEqual({
            name: "Error",
            message: "connection failed",
            code: "ECONNRESET",
        });
    });

    it("handles circular arrays without recursing forever", () => {
        const details: unknown[] = ["transfer"];
        details.push(details);

        expect(sanitizeDiagnosticData(details)).toEqual([
            "transfer",
            "[circular]",
        ]);
    });
});
