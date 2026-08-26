import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    clearSshSessionCredentials,
    getSshSessionPassphrase,
    normalizeSshIdentityPathKey,
    setSshSessionPassphrase,
} from "../electron/ssh-session-credentials";

let temporaryDirectory = "";
let identityFile = "";

beforeEach(async () => {
    clearSshSessionCredentials();
    temporaryDirectory = await fs.mkdtemp(
        path.join(os.tmpdir(), "transmit-ssh-credentials-"),
    );
    identityFile = path.join(temporaryDirectory, "id_ed25519");
    await fs.writeFile(identityFile, "test identity contents");
});

afterEach(async () => {
    vi.restoreAllMocks();
    clearSshSessionCredentials();
    await fs.rm(temporaryDirectory, { force: true, recursive: true });
});

describe("SSH session credential store", () => {
    it("canonicalizes equivalent paths and lowercases Windows keys", async () => {
        const equivalentPath = path.join(
            temporaryDirectory,
            "nested",
            "..",
            path.basename(identityFile),
        );
        await setSshSessionPassphrase(
            equivalentPath,
            Buffer.from("session-only"),
        );

        expect((await getSshSessionPassphrase(identityFile))?.toString()).toBe(
            "session-only",
        );
        const mixedCaseKey = normalizeSshIdentityPathKey(
            "C:\\Users\\Admin\\.SSH\\ID_ED25519",
            "win32",
        );
        expect(mixedCaseKey).toBe(mixedCaseKey.toLowerCase());
    });

    it("uses realpath so symlinked and canonical identity paths share one entry", async () => {
        const actualDirectory = path.join(temporaryDirectory, "actual");
        const linkedDirectory = path.join(temporaryDirectory, "linked");
        await fs.mkdir(actualDirectory);
        const actualIdentity = path.join(actualDirectory, "id_rsa");
        await fs.writeFile(actualIdentity, "linked identity contents");
        await fs.symlink(
            actualDirectory,
            linkedDirectory,
            process.platform === "win32" ? "junction" : "dir",
        );

        await setSshSessionPassphrase(
            path.join(linkedDirectory, "id_rsa"),
            Buffer.from("shared-secret"),
        );

        expect((await getSshSessionPassphrase(actualIdentity))?.toString()).toBe(
            "shared-secret",
        );
    });

    it("copies secrets and zeroes cached buffers on replacement and clear", async () => {
        const callerOwnedSecret = Buffer.from("first-secret");
        await setSshSessionPassphrase(identityFile, callerOwnedSecret);
        const firstCachedSecret = await getSshSessionPassphrase(identityFile);
        const fillSpy = vi.spyOn(Buffer.prototype, "fill");

        await setSshSessionPassphrase(
            identityFile,
            Buffer.from("second-secret"),
        );
        expect(fillSpy).toHaveBeenCalledWith(0);
        expect(firstCachedSecret?.every((byte) => byte === 0)).toBe(true);
        expect(callerOwnedSecret.toString()).toBe("first-secret");

        const secondCachedSecret = await getSshSessionPassphrase(identityFile);
        const callsAfterReplacement = fillSpy.mock.calls.length;
        clearSshSessionCredentials();
        expect(fillSpy.mock.calls.length).toBeGreaterThan(
            callsAfterReplacement,
        );
        expect(secondCachedSecret?.every((byte) => byte === 0)).toBe(true);
        expect(await getSshSessionPassphrase(identityFile)).toBeUndefined();
    });

    it("invalidates and zeroes a passphrase when the identity signature changes", async () => {
        await setSshSessionPassphrase(
            identityFile,
            Buffer.from("stale-secret"),
        );
        const fillSpy = vi.spyOn(Buffer.prototype, "fill");
        await fs.appendFile(identityFile, " changed");

        expect(await getSshSessionPassphrase(identityFile)).toBeUndefined();
        expect(fillSpy).toHaveBeenCalledWith(0);
    });

    it("seals writes first and only zeroes existing credentials on clear", async () => {
        vi.resetModules();
        const isolatedStore = await import(
            "../electron/ssh-session-credentials"
        );
        await isolatedStore.setSshSessionPassphrase(
            identityFile,
            Buffer.from("active-connection-secret"),
        );
        const activeConnectionSecret =
            await isolatedStore.getSshSessionPassphrase(identityFile);
        const inFlightWrite = isolatedStore.setSshSessionPassphrase(
            identityFile,
            Buffer.from("too-late"),
        );

        isolatedStore.beginSshCredentialShutdown();

        await expect(inFlightWrite).rejects.toBeInstanceOf(
            isolatedStore.SshSessionCredentialsSealedError,
        );
        await expect(
            isolatedStore.setSshSessionPassphrase(
                identityFile,
                Buffer.from("later"),
            ),
        ).rejects.toBeInstanceOf(
            isolatedStore.SshSessionCredentialsSealedError,
        );
        expect(isolatedStore.areSshSessionCredentialsSealed()).toBe(true);
        expect(
            await isolatedStore.getSshSessionPassphrase(identityFile),
        ).toBe(activeConnectionSecret);
        expect(activeConnectionSecret?.toString()).toBe(
            "active-connection-secret",
        );

        isolatedStore.clearSshSessionCredentials();
        expect(activeConnectionSecret?.every((byte) => byte === 0)).toBe(true);
        expect(
            await isolatedStore.getSshSessionPassphrase(identityFile),
        ).toBeUndefined();
    });
});
