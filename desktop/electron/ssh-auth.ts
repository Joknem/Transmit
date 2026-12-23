import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ssh2, {
    type Client as SshClient,
    type ConnectConfig,
    type ParsedKey,
    type SFTPWrapper,
} from "ssh2";
import type {
    AuthorizeSshKeyRequest,
    SshAuthenticationRequest,
    SshAuthenticationResponse,
    SshIdentityAccessResponse,
    SshIdentitySummary,
    UnlockSshIdentityResponse,
} from "./ipc.js";
import {
    deleteSshSessionPassphrase,
    expandSshIdentityPath,
    getSshSessionPassphrase,
    setSshSessionPassphrase,
    SshSessionCredentialsSealedError,
} from "./ssh-session-credentials.js";
import {
    installWindowsAdminKey,
    usesWindowsAdminKeys,
} from "./windows-ssh-keys.js";

export {
    beginSshCredentialShutdown,
    clearSshSessionCredentials,
} from "./ssh-session-credentials.js";

const { Client, utils } = ssh2;

export type SshIdentityMaterial = {
    privateKey: Buffer;
    passphrase?: Buffer;
    publicKeyLine: string;
    summary: SshIdentitySummary;
};

type ConnectionCandidate = {
    config: ConnectConfig;
    identity?: SshIdentitySummary;
};

type ConnectionCandidates = {
    items: ConnectionCandidate[];
    passphraseError?: SshPassphraseRequiredError;
};

const defaultIdentityNames = ["id_ed25519", "id_ecdsa", "id_rsa"];

export class SshPassphraseRequiredError extends Error {
    readonly code = "PRIVATE_KEY_PASSPHRASE_REQUIRED";
    readonly identityFile: string;

    constructor(identityFile: string) {
        super("该 SSH 私钥已加密，请输入私钥口令");
        this.name = "SshPassphraseRequiredError";
        this.identityFile = identityFile;
    }
}

function fingerprintKey(key: Buffer) {
    return `SHA256:${crypto
        .createHash("sha256")
        .update(key)
        .digest("base64")
        .replace(/=+$/, "")}`;
}

export function fingerprintHostKey(key: Buffer) {
    return fingerprintKey(key);
}

function parsePublicKeyLine(publicKeyText: string) {
    const line = publicKeyText
        .split(/\r?\n/)
        .map((item) => item.trim())
        .find((item) => item && !item.startsWith("#"));
    const [algorithm, encodedKey] = line?.split(/\s+/) ?? [];
    if (!algorithm || !encodedKey) {
        throw new Error("公钥文件格式无效");
    }

    const publicKey = Buffer.from(encodedKey, "base64");
    if (publicKey.length === 0) {
        throw new Error("公钥文件内容为空");
    }

    return {
        algorithm,
        publicKey,
        publicKeyLine: `${algorithm} ${encodedKey}`,
    };
}

async function fileExists(filePath: string) {
    try {
        await fs.access(filePath);
        return true;
    } catch {
        return false;
    }
}

function resolveIdentityFilePaths(selectedPath: string) {
    const resolvedPath = expandSshIdentityPath(selectedPath);
    const selectedPublicKey = resolvedPath.toLowerCase().endsWith(".pub");
    const publicKeyFile = selectedPublicKey
        ? resolvedPath
        : `${resolvedPath}.pub`;
    const identityFile = selectedPublicKey
        ? resolvedPath.slice(0, -4)
        : resolvedPath;

    return { identityFile, publicKeyFile };
}

/**
 * Resolves the identity whose lock state should be checked before a transfer.
 * Only a local path is returned; no key or passphrase material leaves this
 * module. When no identity is selected, OpenSSH's standard identity priority
 * is used.
 */
export async function resolveSshIdentityPathForPreflight(
    selectedPath?: string,
) {
    if (selectedPath?.trim()) {
        return resolveIdentityFilePaths(selectedPath.trim()).identityFile;
    }

    let passphraseRequiredIdentity: string | undefined;
    for (const fileName of defaultIdentityNames) {
        const identityFile = path.join(os.homedir(), ".ssh", fileName);
        if (!(await fileExists(identityFile))) {
            continue;
        }
        const access = await getSshIdentityStatus(identityFile);
        if (access.ok && access.status === "ready") {
            return access.identityFile ?? identityFile;
        }
        if (
            access.status === "passphrase-required" &&
            !passphraseRequiredIdentity
        ) {
            passphraseRequiredIdentity = access.identityFile ?? identityFile;
        }
    }
    return passphraseRequiredIdentity;
}

function parsePrivateKey(
    privateKey: Buffer,
    passphrase?: Buffer,
): ParsedKey | Error {
    const parsedKey = utils.parseKey(privateKey, passphrase);
    if (parsedKey instanceof Error) {
        return parsedKey;
    }
    if (Array.isArray(parsedKey)) {
        return new Error("私钥文件包含多个密钥");
    }
    if (!parsedKey.isPrivateKey()) {
        return new Error("所选文件不包含私钥");
    }
    return parsedKey;
}

function isMissingPassphraseError(error: Error) {
    return /encrypted.+private.+key.+(?:no passphrase|passphrase given)/i.test(
        error.message,
    );
}

function formatPrivateKeyError(error: Error) {
    if (error.message === "私钥文件包含多个密钥") {
        return error;
    }
    if (error.message === "所选文件不包含私钥") {
        return error;
    }
    return new Error(`无法读取私钥：${error.message}`);
}

async function readIdentitySource(selectedPath: string) {
    const { identityFile, publicKeyFile } =
        resolveIdentityFilePaths(selectedPath);

    if (!(await fileExists(identityFile))) {
        throw new Error("找不到与公钥对应的私钥文件");
    }

    const privateKey = await fs.readFile(identityFile);
    return { identityFile, publicKeyFile, privateKey };
}

async function buildIdentityMaterial(
    source: Awaited<ReturnType<typeof readIdentitySource>>,
    parsedPrivateKey: ParsedKey,
    passphrase?: Buffer,
): Promise<SshIdentityMaterial> {
    let publicKeyInfo: ReturnType<typeof parsePublicKeyLine>;
    const publicKeyExists = await fileExists(source.publicKeyFile);

    if (publicKeyExists) {
        publicKeyInfo = parsePublicKeyLine(
            await fs.readFile(source.publicKeyFile, "utf-8"),
        );
        if (!parsedPrivateKey.getPublicSSH().equals(publicKeyInfo.publicKey)) {
            throw new Error("公钥与私钥不匹配");
        }
    } else {
        const publicKey = Buffer.from(parsedPrivateKey.getPublicSSH());
        publicKeyInfo = {
            algorithm: parsedPrivateKey.type,
            publicKey,
            publicKeyLine: `${parsedPrivateKey.type} ${publicKey.toString("base64")}`,
        };
    }

    return {
        privateKey: source.privateKey,
        ...(passphrase ? { passphrase } : {}),
        publicKeyLine: publicKeyInfo.publicKeyLine,
        summary: {
            identityFile: source.identityFile,
            ...(publicKeyExists
                ? { publicKeyFile: source.publicKeyFile }
                : {}),
            algorithm: publicKeyInfo.algorithm,
            fingerprint: fingerprintKey(publicKeyInfo.publicKey),
            label: path.basename(source.identityFile),
        },
    };
}

export async function loadSshIdentityForConnection(
    selectedPath: string,
): Promise<SshIdentityMaterial> {
    const source = await readIdentitySource(selectedPath);
    const parsedWithoutPassphrase = parsePrivateKey(source.privateKey);
    if (!(parsedWithoutPassphrase instanceof Error)) {
        // An identity replaced with an unencrypted key must not retain a secret.
        await deleteSshSessionPassphrase(source.identityFile);
        return buildIdentityMaterial(source, parsedWithoutPassphrase);
    }
    if (!isMissingPassphraseError(parsedWithoutPassphrase)) {
        throw formatPrivateKeyError(parsedWithoutPassphrase);
    }

    const passphrase = await getSshSessionPassphrase(source.identityFile);
    if (!passphrase) {
        throw new SshPassphraseRequiredError(source.identityFile);
    }

    const parsedWithPassphrase = parsePrivateKey(
        source.privateKey,
        passphrase,
    );
    if (parsedWithPassphrase instanceof Error) {
        await deleteSshSessionPassphrase(source.identityFile);
        throw new SshPassphraseRequiredError(source.identityFile);
    }
    return buildIdentityMaterial(
        source,
        parsedWithPassphrase,
        passphrase,
    );
}

export const inspectSshIdentity = loadSshIdentityForConnection;

function accessErrorResponse(
    identityFile: string,
    error: unknown,
): SshIdentityAccessResponse {
    if (error instanceof SshPassphraseRequiredError) {
        return {
            ok: false,
            status: "passphrase-required",
            identityFile: error.identityFile,
            message: error.message,
        };
    }
    return {
        ok: false,
        status: "error",
        identityFile,
        message: error instanceof Error ? error.message : "无法读取 SSH 私钥",
    };
}

export async function getSshIdentityStatus(
    identityFile: string,
): Promise<SshIdentityAccessResponse> {
    const resolvedIdentityFile =
        resolveIdentityFilePaths(identityFile).identityFile;
    try {
        const identity = await loadSshIdentityForConnection(identityFile);
        return {
            ok: true,
            status: "ready",
            identityFile: identity.summary.identityFile,
            identity: identity.summary,
        };
    } catch (error) {
        return accessErrorResponse(resolvedIdentityFile, error);
    }
}

export async function unlockSshIdentity(
    identityFile: string,
    passphrase: string,
): Promise<UnlockSshIdentityResponse> {
    const resolvedIdentityFile =
        resolveIdentityFilePaths(identityFile).identityFile;
    if (!passphrase || passphrase.length > 4096) {
        return {
            ok: false,
            status: "passphrase-required",
            identityFile: resolvedIdentityFile,
            message: passphrase ? "私钥口令过长" : "请输入私钥口令",
        };
    }

    const temporaryPassphrase = Buffer.from(passphrase, "utf-8");
    try {
        const source = await readIdentitySource(identityFile);
        const parsedWithoutPassphrase = parsePrivateKey(source.privateKey);
        if (!(parsedWithoutPassphrase instanceof Error)) {
            await deleteSshSessionPassphrase(source.identityFile);
            const identity = await buildIdentityMaterial(
                source,
                parsedWithoutPassphrase,
            );
            return {
                ok: true,
                status: "ready",
                identityFile: identity.summary.identityFile,
                identity: identity.summary,
                message: "该私钥无需口令",
            };
        }
        if (!isMissingPassphraseError(parsedWithoutPassphrase)) {
            throw formatPrivateKeyError(parsedWithoutPassphrase);
        }

        const parsedWithPassphrase = parsePrivateKey(
            source.privateKey,
            temporaryPassphrase,
        );
        if (parsedWithPassphrase instanceof Error) {
            return {
                ok: false,
                status: "passphrase-required",
                identityFile: source.identityFile,
                message: "私钥口令不正确，请重试",
            };
        }

        // Validate the optional .pub file before retaining the passphrase.
        await buildIdentityMaterial(
            source,
            parsedWithPassphrase,
            temporaryPassphrase,
        );
        await setSshSessionPassphrase(
            source.identityFile,
            temporaryPassphrase,
        );
        // Re-read after caching so a key replaced during unlock cannot be
        // reported as ready under the new file signature.
        const identity = await loadSshIdentityForConnection(
            source.identityFile,
        );
        return {
            ok: true,
            status: "ready",
            identityFile: identity.summary.identityFile,
            identity: identity.summary,
            message: "私钥已在本次会话中解锁",
        };
    } catch (error) {
        if (error instanceof SshSessionCredentialsSealedError) {
            return {
                ok: false,
                status: "error",
                identityFile: resolvedIdentityFile,
                message: error.message,
            };
        }
        return accessErrorResponse(resolvedIdentityFile, error);
    } finally {
        temporaryPassphrase.fill(0);
    }
}

async function getPreferredIdentity(identityFile?: string) {
    if (identityFile?.trim()) {
        return inspectSshIdentity(identityFile.trim());
    }

    let passphraseError: SshPassphraseRequiredError | undefined;
    for (const fileName of defaultIdentityNames) {
        const candidatePath = path.join(os.homedir(), ".ssh", fileName);
        if (await fileExists(candidatePath)) {
            try {
                return await inspectSshIdentity(candidatePath);
            } catch (error) {
                if (
                    error instanceof SshPassphraseRequiredError &&
                    !passphraseError
                ) {
                    passphraseError = error;
                }
                // Try the next conventional identity.
            }
        }
    }

    if (passphraseError) {
        throw passphraseError;
    }
    throw new Error("没有找到可用的 SSH 密钥，请先选择私钥");
}

function createBaseConfig(
    request: SshAuthenticationRequest,
    hostVerifier: (key: Buffer) => boolean,
): ConnectConfig {
    return {
        host: request.host.trim(),
        port: request.port ?? 22,
        username: request.username?.trim() || os.userInfo().username,
        readyTimeout: 10_000,
        keepaliveInterval: 5_000,
        keepaliveCountMax: 3,
        hostVerifier,
    };
}

function connectOnce(config: ConnectConfig, remotePassword?: string) {
    return new Promise<SshClient>((resolve, reject) => {
        const client = new Client();
        let settled = false;
        const fail = (error: Error) => {
            if (!settled) {
                settled = true;
                reject(error);
            }
        };

        if (remotePassword) {
            client.on(
                "keyboard-interactive",
                (_name, _instructions, _language, prompts, finish) => {
                    finish(prompts.map(() => remotePassword));
                },
            );
        }
        client.once("ready", () => {
            if (!settled) {
                settled = true;
                resolve(client);
            }
        });
        // A rejected host key can produce a handshake error followed by a
        // socket reset. Keep listening for this client's lifetime. Only the
        // first failure settles the attempt.
        client.on("error", fail);
        client.once("close", () => fail(new Error("SSH 连接已关闭")));

        try {
            client.connect(config);
        } catch (error) {
            fail(error instanceof Error ? error : new Error("SSH 连接失败"));
        }
    });
}

async function createKeyCandidates(
    request: SshAuthenticationRequest,
    hostVerifier: (key: Buffer) => boolean,
): Promise<ConnectionCandidates> {
    const baseConfig = createBaseConfig(request, hostVerifier);
    const candidates: ConnectionCandidate[] = [];

    if (request.identityFile?.trim()) {
        const identity = await inspectSshIdentity(request.identityFile.trim());
        return {
            items: [{
                config: {
                    ...baseConfig,
                    privateKey: identity.privateKey,
                    ...(identity.passphrase
                        ? { passphrase: identity.passphrase }
                        : {}),
                },
                identity: identity.summary,
            }],
        };
    }

    if (process.env.SSH_AUTH_SOCK) {
        candidates.push({
            config: { ...baseConfig, agent: process.env.SSH_AUTH_SOCK },
        });
    }

    let passphraseError: SshPassphraseRequiredError | undefined;
    for (const fileName of defaultIdentityNames) {
        const identityPath = path.join(os.homedir(), ".ssh", fileName);
        if (!(await fileExists(identityPath))) {
            continue;
        }
        try {
            const identity = await inspectSshIdentity(identityPath);
            candidates.push({
                config: {
                    ...baseConfig,
                    privateKey: identity.privateKey,
                    ...(identity.passphrase
                        ? { passphrase: identity.passphrase }
                        : {}),
                },
                identity: identity.summary,
            });
        } catch (error) {
            if (
                error instanceof SshPassphraseRequiredError &&
                !passphraseError
            ) {
                passphraseError = error;
            }
            // Ignore unusable defaults so another identity can still work.
        }
    }

    if (candidates.length === 0 && passphraseError) {
        throw passphraseError;
    }
    return {
        items: candidates.length > 0 ? candidates : [{ config: baseConfig }],
        ...(passphraseError ? { passphraseError } : {}),
    };
}

function passphraseRequiredResponse(
    error: SshPassphraseRequiredError,
    hostKeyFingerprint?: string,
): SshAuthenticationResponse {
    return {
        ok: false,
        status: "passphrase-required",
        ...(hostKeyFingerprint ? { hostKeyFingerprint } : {}),
        identityFile: error.identityFile,
        message: error.message,
    };
}

function isConnectionReset(error: unknown) {
    return error instanceof Error && "code" in error && error.code === "ECONNRESET";
}

function getConnectionMessage(error: unknown) {
    if (isConnectionReset(error)) {
        return "SSH 连接被重置，请检查网络和远端 SSH 服务后重试";
    }
    const message = error instanceof Error ? error.message : "SSH 连接失败";
    if (message.includes("All configured authentication methods failed")) {
        return "远端尚未授权当前密钥";
    }
    if (message.includes("Timed out")) {
        return "连接超时，请检查地址、端口和网络";
    }
    if (message.includes("ECONNREFUSED")) {
        return "SSH 连接被拒绝，请检查远端 SSH 服务";
    }
    return message;
}

export async function testSshAuthentication(
    request: SshAuthenticationRequest,
): Promise<SshAuthenticationResponse> {
    let observedFingerprint: string | undefined;
    const expectedFingerprint = request.hostKeyFingerprint?.trim();
    const hostVerifier = (key: Buffer) => {
        observedFingerprint = fingerprintHostKey(key);
        return Boolean(
            expectedFingerprint && observedFingerprint === expectedFingerprint,
        );
    };

    if (!request.host.trim()) {
        return { ok: false, status: "error", message: "Host 不能为空" };
    }

    if (!expectedFingerprint) {
        const probeConfig = createBaseConfig(request, hostVerifier);
        try {
            const client = await connectOnce(probeConfig);
            client.end();
        } catch (error) {
            // Only a rejection after observing the key is an expected probe result.
            if (!observedFingerprint && isConnectionReset(error)) {
                return { ok: false, status: "error", message: getConnectionMessage(error) };
            }
        }
        return observedFingerprint
            ? {
                  ok: false,
                  status: "host-untrusted",
                  hostKeyFingerprint: observedFingerprint,
                  message: "请确认这是目标设备的主机指纹",
              }
            : {
                  ok: false,
                  status: "error",
                  message: "无法读取远端主机指纹",
              };
    }

    let lastError: unknown;
    let candidates: ConnectionCandidates;
    try {
        candidates = await createKeyCandidates(request, hostVerifier);
    } catch (error) {
        if (error instanceof SshPassphraseRequiredError) {
            return passphraseRequiredResponse(
                error,
                observedFingerprint ?? expectedFingerprint,
            );
        }
        return {
            ok: false,
            status: "error",
            message: getConnectionMessage(error),
        };
    }

    for (const candidate of candidates.items) {
        try {
            const client = await connectOnce(candidate.config);
            client.end();
            return {
                ok: true,
                status: "connected",
                hostKeyFingerprint: observedFingerprint ?? expectedFingerprint,
                ...(candidate.identity ? { identity: candidate.identity } : {}),
                message: "SSH 鉴权成功",
            };
        } catch (error) {
            lastError = error;
            if (
                observedFingerprint &&
                observedFingerprint !== expectedFingerprint
            ) {
                return {
                    ok: false,
                    status: "host-mismatch",
                    hostKeyFingerprint: observedFingerprint,
                    message: "主机指纹已变化，为保护密码已停止连接",
                };
            }
            if (isConnectionReset(error)) {
                return { ok: false, status: "error", message: getConnectionMessage(error) };
            }
        }
    }

    if (candidates.passphraseError) {
        return passphraseRequiredResponse(
            candidates.passphraseError,
            observedFingerprint ?? expectedFingerprint,
        );
    }

    return {
        ok: false,
        status: "authentication-failed",
        hostKeyFingerprint: observedFingerprint ?? expectedFingerprint,
        message: getConnectionMessage(lastError),
    };
}

function openSftp(client: SshClient) {
    return new Promise<SFTPWrapper>((resolve, reject) => {
        client.sftp((error, sftp) => {
            if (error) {
                reject(error);
                return;
            }
            resolve(sftp);
        });
    });
}

function getRemoteHome(sftp: SFTPWrapper) {
    return new Promise<string>((resolve, reject) => {
        sftp.realpath(".", (error, remoteHome) => {
            if (error) {
                reject(error);
                return;
            }
            resolve(remoteHome);
        });
    });
}

function ensureDirectory(sftp: SFTPWrapper, directoryPath: string) {
    return new Promise<void>((resolve, reject) => {
        sftp.mkdir(directoryPath, { mode: 0o700 }, (mkdirError) => {
            sftp.chmod(directoryPath, 0o700, (chmodError) => {
                if (chmodError && mkdirError) {
                    reject(chmodError);
                    return;
                }
                resolve();
            });
        });
    });
}

function readRemoteFile(sftp: SFTPWrapper, filePath: string) {
    return new Promise<Buffer>((resolve, reject) => {
        sftp.readFile(filePath, (error, data) => {
            if (error) {
                const code = (error as Error & { code?: number }).code;
                if (code === 2 || error.message === "No such file") {
                    resolve(Buffer.alloc(0));
                    return;
                }
                reject(error);
                return;
            }
            resolve(data);
        });
    });
}

function writeAuthorizedKeys(
    sftp: SFTPWrapper,
    filePath: string,
    content: Buffer,
) {
    return new Promise<void>((resolve, reject) => {
        sftp.writeFile(filePath, content, { mode: 0o600 }, (writeError) => {
            if (writeError) {
                reject(writeError);
                return;
            }
            sftp.chmod(filePath, 0o600, (chmodError) => {
                if (chmodError) {
                    reject(chmodError);
                    return;
                }
                resolve();
            });
        });
    });
}

async function installUserKey(
    sftp: SFTPWrapper,
    remoteHome: string,
    publicKeyLine: string,
) {
    const sshDirectory = path.posix.join(remoteHome, ".ssh");
    const authorizedKeysPath = path.posix.join(
        sshDirectory,
        "authorized_keys",
    );
    await ensureDirectory(sftp, sshDirectory);
    const existing = await readRemoteFile(sftp, authorizedKeysPath);
    if (existing.length > 1024 * 1024) {
        throw new Error("远端 authorized_keys 文件过大，已停止自动修改");
    }

    const [algorithm, encodedKey] = publicKeyLine.split(/\s+/);
    const alreadyAuthorized = existing
        .toString("utf-8")
        .split(/\r?\n/)
        .some((line) => {
            const [lineAlgorithm, lineKey] = line.trim().split(/\s+/);
            return lineAlgorithm === algorithm && lineKey === encodedKey;
        });
    if (alreadyAuthorized) {
        await writeAuthorizedKeys(sftp, authorizedKeysPath, existing);
        return;
    }

    const separator = existing.length > 0 && !existing.toString().endsWith("\n")
        ? "\n"
        : "";
    const nextContent = Buffer.concat([
        existing,
        Buffer.from(`${separator}${publicKeyLine}\n`),
    ]);
    await writeAuthorizedKeys(sftp, authorizedKeysPath, nextContent);
}

export async function authorizeSshKey(
    request: AuthorizeSshKeyRequest,
    confirmAdminKey?: (identity: SshIdentitySummary) => Promise<boolean>,
): Promise<SshAuthenticationResponse> {
    const password = request.password;
    const expectedFingerprint = request.hostKeyFingerprint?.trim();
    if (!password) {
        return { ok: false, status: "error", message: "请输入远端登录密码" };
    }
    if (!expectedFingerprint) {
        return {
            ok: false,
            status: "host-untrusted",
            message: "授权前必须先确认主机指纹",
        };
    }

    let observedFingerprint: string | undefined;
    const hostVerifier = (key: Buffer) => {
        observedFingerprint = fingerprintHostKey(key);
        return observedFingerprint === expectedFingerprint;
    };
    let client: SshClient | undefined;

    try {
        const identity = await getPreferredIdentity(request.identityFile);
        const config: ConnectConfig = {
            ...createBaseConfig(request, hostVerifier),
            password,
            tryKeyboard: true,
        };
        client = await connectOnce(config, password);
        const sftp = await openSftp(client);
        const home = await getRemoteHome(sftp);
        const shared = await usesWindowsAdminKeys(client, home);
        if (shared) {
            if (!(await confirmAdminKey?.(identity.summary))) {
                return {
                    ok: false,
                    status: "authentication-failed",
                    message: "已取消 Windows 管理员授权，未写入公钥",
                };
            }
            await installWindowsAdminKey(client, identity.publicKeyLine);
        } else {
            await installUserKey(sftp, home, identity.publicKeyLine);
        }
        client.end();
        client = undefined;

        const verification = await testSshAuthentication({
            host: request.host,
            ...(request.port !== undefined ? { port: request.port } : {}),
            ...(request.username !== undefined
                ? { username: request.username }
                : {}),
            identityFile: identity.summary.identityFile,
            hostKeyFingerprint: expectedFingerprint,
        });
        if (shared && verification.status === "authentication-failed") {
            return {
                ...verification,
                message: `管理员公钥已写入，但复验失败。请检查远端 OpenSSH 配置及文件权限。\n${verification.message}`,
            };
        }
        return verification.ok
            ? {
                  ...verification,
                  identity: identity.summary,
                  message: "公钥已授权，SSH 鉴权成功",
              }
            : verification;
    } catch (error) {
        if (
            observedFingerprint &&
            observedFingerprint !== expectedFingerprint
        ) {
            return {
                ok: false,
                status: "host-mismatch",
                hostKeyFingerprint: observedFingerprint,
                message: "主机指纹已变化，未发送密码",
            };
        }
        if (isConnectionReset(error)) {
            return { ok: false, status: "error", message: getConnectionMessage(error) };
        }
        if (error instanceof SshPassphraseRequiredError) {
            return passphraseRequiredResponse(
                error,
                observedFingerprint ?? expectedFingerprint,
            );
        }
        return {
            ok: false,
            status: "authentication-failed",
            hostKeyFingerprint: observedFingerprint ?? expectedFingerprint,
            message:
                error instanceof Error
                    ? `授权失败：${error.message}`
                    : "授权失败，请检查密码和远端设置",
        };
    } finally {
        client?.end();
    }
}
