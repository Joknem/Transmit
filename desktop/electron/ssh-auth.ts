import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ssh2, {
    type Client as SshClient,
    type ConnectConfig,
    type SFTPWrapper,
} from "ssh2";
import type {
    AuthorizeSshKeyRequest,
    SshAuthenticationRequest,
    SshAuthenticationResponse,
    SshIdentitySummary,
} from "./ipc.js";

const { Client, utils } = ssh2;

type IdentityMaterial = {
    privateKey: Buffer;
    publicKeyLine: string;
    summary: SshIdentitySummary;
};

type ConnectionCandidate = {
    config: ConnectConfig;
    identity?: SshIdentitySummary;
};

const defaultIdentityNames = ["id_ed25519", "id_ecdsa", "id_rsa"];

function expandUserPath(filePath: string) {
    if (filePath === "~") {
        return os.homedir();
    }
    if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
        return path.join(os.homedir(), filePath.slice(2));
    }
    return path.resolve(filePath);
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

export async function inspectSshIdentity(
    selectedPath: string,
): Promise<IdentityMaterial> {
    const resolvedPath = expandUserPath(selectedPath);
    const publicKeyFile = resolvedPath.endsWith(".pub")
        ? resolvedPath
        : `${resolvedPath}.pub`;
    const identityFile = resolvedPath.endsWith(".pub")
        ? resolvedPath.slice(0, -4)
        : resolvedPath;

    if (!(await fileExists(identityFile))) {
        throw new Error("找不到与公钥对应的私钥文件");
    }

    const privateKey = await fs.readFile(identityFile);
    const parsedPrivateKey = utils.parseKey(privateKey);
    if (
        parsedPrivateKey instanceof Error ||
        Array.isArray(parsedPrivateKey)
    ) {
        throw new Error(
            parsedPrivateKey instanceof Error
                ? `无法读取私钥：${parsedPrivateKey.message}`
                : "私钥文件包含多个密钥",
        );
    }
    let publicKeyInfo: ReturnType<typeof parsePublicKeyLine>;

    if (await fileExists(publicKeyFile)) {
        publicKeyInfo = parsePublicKeyLine(
            await fs.readFile(publicKeyFile, "utf-8"),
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
        privateKey,
        publicKeyLine: publicKeyInfo.publicKeyLine,
        summary: {
            identityFile,
            ...(await fileExists(publicKeyFile) ? { publicKeyFile } : {}),
            algorithm: publicKeyInfo.algorithm,
            fingerprint: fingerprintKey(publicKeyInfo.publicKey),
            label: path.basename(identityFile),
        },
    };
}

async function getPreferredIdentity(identityFile?: string) {
    if (identityFile?.trim()) {
        return inspectSshIdentity(identityFile.trim());
    }

    for (const fileName of defaultIdentityNames) {
        const candidatePath = path.join(os.homedir(), ".ssh", fileName);
        if (await fileExists(candidatePath)) {
            try {
                return await inspectSshIdentity(candidatePath);
            } catch {
                // Try the next conventional identity.
            }
        }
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

function connectOnce(config: ConnectConfig, password?: string) {
    return new Promise<SshClient>((resolve, reject) => {
        const client = new Client();
        let settled = false;
        const fail = (error: Error) => {
            if (!settled) {
                settled = true;
                reject(error);
            }
        };

        if (password) {
            client.on(
                "keyboard-interactive",
                (_name, _instructions, _language, prompts, finish) => {
                    finish(prompts.map(() => password));
                },
            );
        }
        client.once("ready", () => {
            if (!settled) {
                settled = true;
                resolve(client);
            }
        });
        client.once("error", fail);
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
) {
    const baseConfig = createBaseConfig(request, hostVerifier);
    const candidates: ConnectionCandidate[] = [];

    if (request.identityFile?.trim()) {
        const identity = await inspectSshIdentity(request.identityFile.trim());
        return [
            {
                config: { ...baseConfig, privateKey: identity.privateKey },
                identity: identity.summary,
            },
        ];
    }

    if (process.env.SSH_AUTH_SOCK) {
        candidates.push({
            config: { ...baseConfig, agent: process.env.SSH_AUTH_SOCK },
        });
    }

    for (const fileName of defaultIdentityNames) {
        const identityPath = path.join(os.homedir(), ".ssh", fileName);
        if (!(await fileExists(identityPath))) {
            continue;
        }
        try {
            const identity = await inspectSshIdentity(identityPath);
            candidates.push({
                config: { ...baseConfig, privateKey: identity.privateKey },
                identity: identity.summary,
            });
        } catch {
            // Ignore unusable defaults so another identity can still work.
        }
    }

    return candidates.length > 0 ? candidates : [{ config: baseConfig }];
}

function getConnectionMessage(error: unknown) {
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
        } catch {
            // Rejection is expected because an untrusted host key is not accepted.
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
    let candidates: ConnectionCandidate[];
    try {
        candidates = await createKeyCandidates(request, hostVerifier);
    } catch (error) {
        return {
            ok: false,
            status: "error",
            message: getConnectionMessage(error),
        };
    }

    for (const candidate of candidates) {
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
        }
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

async function installPublicKey(
    sftp: SFTPWrapper,
    publicKeyLine: string,
) {
    const remoteHome = await getRemoteHome(sftp);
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
        await installPublicKey(sftp, identity.publicKeyLine);
        client.end();
        client = undefined;

        const verification = await testSshAuthentication({
            ...request,
            identityFile: identity.summary.identityFile,
            hostKeyFingerprint: expectedFingerprint,
        });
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
