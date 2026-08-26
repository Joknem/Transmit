import { describe, expect, it } from "vitest";
import {
    validateAuthorizeSshKeyRequest,
    validateBrowseRemoteDirectoryRequest,
    validateIdentityStatusRequest,
    validatePrepareRemoteDestinationRequest,
    validatePrepareRemoteDownloadRequest,
    validateSshAuthenticationRequest,
    validateTransferConnectionEnvelope,
    validateUnlockSshIdentityRequest,
} from "../electron/ssh-ipc-validation";

const connection = {
    host: " 192.0.2.10 ",
    port: 22,
    username: " tester ",
    identityFile: " C:\\Users\\Tester\\.ssh\\id_ed25519 ",
    hostKeyFingerprint: " SHA256:test ",
};

describe("SSH IPC request validation", () => {
    it("normalizes a bounded authentication request", () => {
        expect(validateSshAuthenticationRequest(connection)).toEqual({
            ok: true,
            value: {
                host: "192.0.2.10",
                port: 22,
                username: "tester",
                identityFile: "C:\\Users\\Tester\\.ssh\\id_ed25519",
                hostKeyFingerprint: "SHA256:test",
            },
        });
    });

    it("rejects malformed fields and unexpected credential fields", () => {
        expect(validateSshAuthenticationRequest(null).ok).toBe(false);
        expect(
            validateSshAuthenticationRequest({ host: 123 }).ok,
        ).toBe(false);
        expect(
            validateSshAuthenticationRequest({ host: "server", port: 0 }).ok,
        ).toBe(false);
        expect(
            validateSshAuthenticationRequest({
                host: "server",
                password: "must-not-be-here",
            }).ok,
        ).toBe(false);
        expect(
            validateSshAuthenticationRequest({
                host: "server",
                identityFile: "x".repeat(32_769),
            }).ok,
        ).toBe(false);
    });

    it("bounds remote account passwords without trimming valid content", () => {
        expect(
            validateAuthorizeSshKeyRequest({
                host: "server",
                password: " password with spaces ",
            }),
        ).toMatchObject({
            ok: true,
            value: { password: " password with spaces " },
        });
        expect(
            validateAuthorizeSshKeyRequest({
                host: "server",
                password: "x".repeat(4_097),
            }).ok,
        ).toBe(false);
    });

    it("strictly validates identity status and unlock requests", () => {
        expect(
            validateIdentityStatusRequest({ identityFile: " ~/.ssh/id_rsa " }),
        ).toEqual({
            ok: true,
            value: { identityFile: "~/.ssh/id_rsa" },
        });
        expect(validateIdentityStatusRequest({})).toEqual({
            ok: true,
            value: {},
        });
        expect(
            validateUnlockSshIdentityRequest({
                identityFile: "~/.ssh/id_rsa",
                passphrase: "",
            }),
        ).toMatchObject({
            ok: false,
            field: "passphrase",
            identityFile: "~/.ssh/id_rsa",
        });
        expect(
            validateUnlockSshIdentityRequest({
                identityFile: "~/.ssh/id_rsa",
                passphrase: "secret",
                remember: true,
            }).ok,
        ).toBe(false);
    });

    it("validates browse and destination operations as strict DTOs", () => {
        expect(
            validateBrowseRemoteDirectoryRequest({
                targetId: "macbook",
                host: "server",
                path: "/home/tester",
            }).ok,
        ).toBe(true);
        expect(
            validateBrowseRemoteDirectoryRequest({
                targetId: "macbook",
                host: "server",
                passphrase: "leak",
            }).ok,
        ).toBe(false);
        expect(
            validatePrepareRemoteDestinationRequest({
                host: "server",
                destination: "~/inbox",
                createIfMissing: "yes",
            }).ok,
        ).toBe(false);
    });

    it("bounds remote download selections", () => {
        expect(
            validatePrepareRemoteDownloadRequest({
                targetId: "macbook",
                host: "server",
                paths: ["/home/tester/report.pdf"],
            }).ok,
        ).toBe(true);
        expect(
            validatePrepareRemoteDownloadRequest({
                targetId: "macbook",
                host: "server",
                paths: [123],
            }).ok,
        ).toBe(false);
    });

    it("rejects credential fields before transfer preflight", () => {
        expect(
            validateTransferConnectionEnvelope(
                {
                    host: "server",
                    files: [],
                    passphrase: "must-not-cross-this-boundary",
                },
                "send",
            ).ok,
        ).toBe(false);
        expect(
            validateTransferConnectionEnvelope(
                {
                    host: "server",
                    targetId: "macbook",
                    targetName: "Macbook",
                    files: [],
                },
                "send",
            ).ok,
        ).toBe(true);
        expect(
            validateTransferConnectionEnvelope(
                {
                    host: "server",
                    targetId: "macbook",
                    targetName: "Macbook",
                    localDirectory: "C:\\Downloads",
                    files: [],
                    directories: [{ relativePath: 123 }],
                },
                "receive",
            ).ok,
        ).toBe(false);
    });
});
