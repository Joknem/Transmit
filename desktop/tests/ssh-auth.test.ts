import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ssh2 from "ssh2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    authorizeSshKey,
    getSshIdentityStatus,
    loadSshIdentityForConnection,
    resolveSshIdentityPathForPreflight,
    SshPassphraseRequiredError,
    testSshAuthentication,
    unlockSshIdentity,
} from "../electron/ssh-auth";
import { clearSshSessionCredentials } from "../electron/ssh-session-credentials";

const { utils } = ssh2;

let temporaryDirectory = "";
let identityFile = "";

function generateEncryptedIdentity(passphrase: string, comment: string) {
    return utils.generateKeyPairSync("ed25519", {
        passphrase,
        cipher: "aes256-cbc",
        rounds: 4,
        comment,
    });
}

async function writeIdentity(
    privateKey: string,
    publicKey: string,
) {
    await fs.writeFile(identityFile, privateKey, { mode: 0o600 });
    await fs.writeFile(`${identityFile}.pub`, `${publicKey}\n`);
}

beforeEach(async () => {
    clearSshSessionCredentials();
    temporaryDirectory = await fs.mkdtemp(
        path.join(os.tmpdir(), "transmit-ssh-auth-"),
    );
    identityFile = path.join(temporaryDirectory, "id_ed25519");
});

afterEach(async () => {
    vi.restoreAllMocks();
    clearSshSessionCredentials();
    await fs.rm(temporaryDirectory, { force: true, recursive: true });
});

describe("encrypted SSH identities", () => {
    it("resolves an explicit or default identity for transfer preflight", async () => {
        expect(
            await resolveSshIdentityPathForPreflight(`${identityFile}.pub`),
        ).toBe(identityFile);

        const fakeHome = path.join(temporaryDirectory, "home");
        const defaultIdentity = path.join(
            fakeHome,
            ".ssh",
            "id_ed25519",
        );
        await fs.mkdir(path.dirname(defaultIdentity), { recursive: true });
        const defaultKeys = utils.generateKeyPairSync("ed25519", {
            comment: "default-preflight",
        });
        await fs.writeFile(defaultIdentity, defaultKeys.private);
        vi.spyOn(os, "homedir").mockReturnValue(fakeHome);

        expect(await resolveSshIdentityPathForPreflight()).toBe(
            defaultIdentity,
        );
    });

    it("prefers a later ready default identity over an earlier locked one", async () => {
        const fakeHome = path.join(temporaryDirectory, "fallback-home");
        const sshDirectory = path.join(fakeHome, ".ssh");
        const lockedIdentity = path.join(sshDirectory, "id_ed25519");
        const readyIdentity = path.join(sshDirectory, "id_ecdsa");
        await fs.mkdir(sshDirectory, { recursive: true });
        const lockedKeys = generateEncryptedIdentity(
            "locked-default",
            "locked-default",
        );
        const readyKeys = utils.generateKeyPairSync("ed25519", {
            comment: "ready-fallback",
        });
        await fs.writeFile(lockedIdentity, lockedKeys.private);
        await fs.writeFile(readyIdentity, readyKeys.private);
        vi.spyOn(os, "homedir").mockReturnValue(fakeHome);

        expect(await resolveSshIdentityPathForPreflight()).toBe(
            readyIdentity,
        );
    });

    it("requires an explicit session unlock and then loads connection material", async () => {
        const passphrase = "correct horse battery staple";
        const keys = generateEncryptedIdentity(passphrase, "runtime-test-key");
        await writeIdentity(keys.private, keys.public);

        await expect(
            loadSshIdentityForConnection(identityFile),
        ).rejects.toMatchObject({
            name: "SshPassphraseRequiredError",
            code: "PRIVATE_KEY_PASSPHRASE_REQUIRED",
            identityFile,
        });
        expect(await getSshIdentityStatus(identityFile)).toMatchObject({
            ok: false,
            status: "passphrase-required",
            identityFile,
        });
        expect(await unlockSshIdentity(identityFile, "wrong passphrase"))
            .toMatchObject({
                ok: false,
                status: "passphrase-required",
                identityFile,
            });

        const unlocked = await unlockSshIdentity(identityFile, passphrase);
        expect(unlocked).toMatchObject({
            ok: true,
            status: "ready",
            identityFile,
            identity: {
                identityFile,
                algorithm: "ssh-ed25519",
                label: "id_ed25519",
            },
        });

        const material = await loadSshIdentityForConnection(identityFile);
        expect(material.passphrase?.toString()).toBe(passphrase);
        expect(material.summary.fingerprint).toMatch(/^SHA256:/);
        expect(material.publicKeyLine).toMatch(/^ssh-ed25519\s/);
    });

    it("invalidates an unlocked identity after its private key is replaced", async () => {
        const first = generateEncryptedIdentity("first-passphrase", "first");
        await writeIdentity(first.private, first.public);
        expect(
            (await unlockSshIdentity(identityFile, "first-passphrase")).ok,
        ).toBe(true);

        const replacement = generateEncryptedIdentity(
            "replacement-passphrase",
            "replacement",
        );
        await writeIdentity(replacement.private, replacement.public);
        const future = new Date(Date.now() + 2_000);
        await fs.utimes(identityFile, future, future);

        await expect(
            loadSshIdentityForConnection(identityFile),
        ).rejects.toBeInstanceOf(SshPassphraseRequiredError);
        expect(
            (
                await unlockSshIdentity(
                    identityFile,
                    "replacement-passphrase",
                )
            ).status,
        ).toBe("ready");
    });

    it("keeps the remote login password separate from the private-key passphrase", async () => {
        const passphrase = "same-text-for-regression-check";
        const keys = generateEncryptedIdentity(passphrase, "separation-test");
        await writeIdentity(keys.private, keys.public);

        const authorization = await authorizeSshKey({
            host: "127.0.0.1",
            port: 1,
            username: "nobody",
            identityFile,
            hostKeyFingerprint: "SHA256:test-only",
            // Even identical text is only a remote account password here.
            password: passphrase,
        });

        expect(authorization).toMatchObject({
            status: "passphrase-required",
            identityFile,
        });
        expect(await getSshIdentityStatus(identityFile)).toMatchObject({
            ok: false,
            status: "passphrase-required",
        });
    });

    it("lets authentication tests consume the unlocked cache", async () => {
        const passphrase = "test-chain-passphrase";
        const keys = generateEncryptedIdentity(passphrase, "test-chain");
        await writeIdentity(keys.private, keys.public);
        const request = {
            host: "127.0.0.1",
            port: 1,
            username: "nobody",
            identityFile,
            hostKeyFingerprint: "SHA256:test-only",
        };

        expect(await testSshAuthentication(request)).toMatchObject({
            status: "passphrase-required",
            identityFile,
        });
        expect((await unlockSshIdentity(identityFile, passphrase)).ok).toBe(
            true,
        );
        expect((await testSshAuthentication(request)).status).not.toBe(
            "passphrase-required",
        );
    });
});
