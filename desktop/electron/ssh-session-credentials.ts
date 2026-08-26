import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

type IdentityFileSignature = {
    dev: number;
    ino: number;
    size: number;
    mtimeMs: number;
    ctimeMs: number;
};

type SessionCredentialEntry = {
    canonicalPath: string;
    signature: IdentityFileSignature;
    passphrase: Buffer;
};

const sessionCredentials = new Map<string, SessionCredentialEntry>();
const requestedPathAliases = new Map<string, string>();
let sealed = false;

export class SshSessionCredentialsSealedError extends Error {
    readonly code = "SSH_SESSION_CREDENTIALS_SEALED";

    constructor() {
        super("应用正在退出，不能再保存 SSH 私钥口令");
        this.name = "SshSessionCredentialsSealedError";
    }
}

export function expandSshIdentityPath(filePath: string) {
    const trimmedPath = filePath.trim();
    if (trimmedPath === "~") {
        return os.homedir();
    }
    if (trimmedPath.startsWith("~/") || trimmedPath.startsWith("~\\")) {
        return path.join(os.homedir(), trimmedPath.slice(2));
    }
    return path.resolve(trimmedPath);
}

export function normalizeSshIdentityPathKey(
    filePath: string,
    platform: NodeJS.Platform = process.platform,
) {
    const normalizedPath = path.normalize(path.resolve(filePath));
    return platform === "win32"
        ? normalizedPath.toLowerCase()
        : normalizedPath;
}

function signaturesMatch(
    left: IdentityFileSignature,
    right: IdentityFileSignature,
) {
    return (
        left.dev === right.dev &&
        left.ino === right.ino &&
        left.size === right.size &&
        left.mtimeMs === right.mtimeMs &&
        left.ctimeMs === right.ctimeMs
    );
}

async function resolveIdentityFile(identityFile: string) {
    const requestedPath = expandSshIdentityPath(identityFile);
    const canonicalPath = await fs.realpath(requestedPath);
    const stat = await fs.stat(canonicalPath);
    if (!stat.isFile()) {
        throw new Error("SSH 私钥路径不是文件");
    }

    return {
        requestedKey: normalizeSshIdentityPathKey(requestedPath),
        canonicalKey: normalizeSshIdentityPathKey(canonicalPath),
        canonicalPath,
        signature: {
            dev: stat.dev,
            ino: stat.ino,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            ctimeMs: stat.ctimeMs,
        } satisfies IdentityFileSignature,
    };
}

function eraseEntry(canonicalKey: string) {
    const entry = sessionCredentials.get(canonicalKey);
    if (entry) {
        entry.passphrase.fill(0);
        sessionCredentials.delete(canonicalKey);
    }
    for (const [aliasKey, targetKey] of requestedPathAliases) {
        if (targetKey === canonicalKey) {
            requestedPathAliases.delete(aliasKey);
        }
    }
}

function eraseRequestedPath(identityFile: string) {
    const requestedKey = normalizeSshIdentityPathKey(
        expandSshIdentityPath(identityFile),
    );
    const canonicalKey = requestedPathAliases.get(requestedKey);
    if (canonicalKey) {
        eraseEntry(canonicalKey);
    }
}

function assertStoreIsOpen() {
    if (sealed) {
        throw new SshSessionCredentialsSealedError();
    }
}

/**
 * Returns the in-memory passphrase buffer. Callers must treat it as read-only;
 * its lifetime is owned by this module so replacement and shutdown can zero it.
 */
export async function getSshSessionPassphrase(
    identityFile: string,
): Promise<Buffer | undefined> {
    let resolved: Awaited<ReturnType<typeof resolveIdentityFile>>;
    try {
        resolved = await resolveIdentityFile(identityFile);
    } catch (error) {
        eraseRequestedPath(identityFile);
        throw error;
    }

    const previousCanonicalKey = requestedPathAliases.get(
        resolved.requestedKey,
    );
    if (
        previousCanonicalKey &&
        previousCanonicalKey !== resolved.canonicalKey
    ) {
        eraseEntry(previousCanonicalKey);
    }

    const entry = sessionCredentials.get(resolved.canonicalKey);
    if (!entry) {
        return undefined;
    }
    if (!signaturesMatch(entry.signature, resolved.signature)) {
        eraseEntry(resolved.canonicalKey);
        return undefined;
    }

    requestedPathAliases.set(
        resolved.requestedKey,
        resolved.canonicalKey,
    );
    requestedPathAliases.set(
        normalizeSshIdentityPathKey(resolved.canonicalPath),
        resolved.canonicalKey,
    );
    return entry.passphrase;
}

export async function setSshSessionPassphrase(
    identityFile: string,
    passphrase: Buffer,
) {
    assertStoreIsOpen();
    if (!Buffer.isBuffer(passphrase) || passphrase.length === 0) {
        throw new Error("SSH 私钥口令不能为空");
    }

    const resolved = await resolveIdentityFile(identityFile);
    // A write that started before before-quit must not repopulate the store.
    assertStoreIsOpen();

    const previousCanonicalKey = requestedPathAliases.get(
        resolved.requestedKey,
    );
    if (
        previousCanonicalKey &&
        previousCanonicalKey !== resolved.canonicalKey
    ) {
        eraseEntry(previousCanonicalKey);
    }
    eraseEntry(resolved.canonicalKey);

    sessionCredentials.set(resolved.canonicalKey, {
        canonicalPath: resolved.canonicalPath,
        signature: resolved.signature,
        passphrase: Buffer.from(passphrase),
    });
    requestedPathAliases.set(
        resolved.requestedKey,
        resolved.canonicalKey,
    );
    requestedPathAliases.set(
        normalizeSshIdentityPathKey(resolved.canonicalPath),
        resolved.canonicalKey,
    );
}

export async function deleteSshSessionPassphrase(identityFile: string) {
    try {
        const resolved = await resolveIdentityFile(identityFile);
        eraseEntry(resolved.canonicalKey);
    } catch {
        eraseRequestedPath(identityFile);
    }
}

export function clearSshSessionCredentials() {
    for (const entry of sessionCredentials.values()) {
        entry.passphrase.fill(0);
    }
    sessionCredentials.clear();
    requestedPathAliases.clear();
}

export function beginSshCredentialShutdown() {
    sealed = true;
}

export function areSshSessionCredentialsSealed() {
    return sealed;
}
