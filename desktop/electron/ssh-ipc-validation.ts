import type {
    AuthorizeSshKeyRequest,
    BrowseRemoteDirectoryRequest,
    DownloadDirectoryPayload,
    DownloadFilesRequest,
    GetSshIdentityStatusRequest,
    PickedFilePayload,
    PrepareRemoteDestinationRequest,
    PrepareRemoteDownloadRequest,
    SendFilesRequest,
    SshAuthenticationRequest,
    UnlockSshIdentityRequest,
} from "./ipc.js";

type ValidationSuccess<T> = { ok: true; value: T };
type ValidationFailure = {
    ok: false;
    message: string;
    field?: "passphrase";
    identityFile?: string;
};
export type IpcValidationResult<T> =
    | ValidationSuccess<T>
    | ValidationFailure;

const MAX_HOST_LENGTH = 1_024;
const MAX_USERNAME_LENGTH = 1_024;
const MAX_IDENTITY_FILE_LENGTH = 32_768;
const MAX_FINGERPRINT_LENGTH = 1_024;
const MAX_REMOTE_PATH_LENGTH = 32_768;
const MAX_TARGET_ID_LENGTH = 1_024;
const MAX_TARGET_NAME_LENGTH = 1_024;
const MAX_FILE_NAME_LENGTH = 4_096;
const MAX_FILE_TYPE_LENGTH = 1_024;
const MAX_PASSPHRASE_LENGTH = 4_096;
const MAX_REMOTE_SELECTIONS = 4_096;
const MAX_TRANSFER_FILES = 16_384;

const authenticationKeys = new Set([
    "host",
    "port",
    "username",
    "identityFile",
    "hostKeyFingerprint",
]);
const authorizationKeys = new Set([...authenticationKeys, "password"]);
const identityStatusKeys = new Set(["identityFile"]);
const unlockIdentityKeys = new Set(["identityFile", "passphrase"]);
const browseKeys = new Set([
    "targetId",
    ...authenticationKeys,
    "path",
]);
const prepareDownloadKeys = new Set([...browseKeys, "paths"]);
const prepareDestinationKeys = new Set([
    ...authenticationKeys,
    "destination",
    "createIfMissing",
]);
const sendTransferKeys = new Set([
    "targetId",
    "targetName",
    ...authenticationKeys,
    "dest",
    "verification",
    "files",
]);
const receiveTransferKeys = new Set([
    "targetId",
    "targetName",
    ...authenticationKeys,
    "localDirectory",
    "verification",
    "files",
    "directories",
]);
const transferFileKeys = new Set([
    "id",
    "name",
    "size",
    "path",
    "type",
    "relativePath",
    "folderGroupId",
    "folderName",
    "modifiedAt",
]);
const downloadDirectoryKeys = new Set([
    "relativePath",
    "folderGroupId",
    "folderName",
]);

function success<T>(value: T): ValidationSuccess<T> {
    return { ok: true, value };
}

function failure(
    message: string,
    field?: ValidationFailure["field"],
    identityFile?: string,
): ValidationFailure {
    return {
        ok: false,
        message,
        ...(field ? { field } : {}),
        ...(identityFile ? { identityFile } : {}),
    };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function hasOnlyKeys(value: Record<string, unknown>, allowedKeys: Set<string>) {
    return Object.keys(value).every((key) => allowedKeys.has(key));
}

function isBoundedString(
    value: unknown,
    maximumLength: number,
    allowEmpty = false,
): value is string {
    return (
        typeof value === "string" &&
        value.length <= maximumLength &&
        (allowEmpty || value.trim().length > 0) &&
        !value.includes("\0")
    );
}

function isOptionalBoundedString(value: unknown, maximumLength: number) {
    return (
        value === undefined ||
        isBoundedString(value, maximumLength, true)
    );
}

function parseConnectionFields(
    value: Record<string, unknown>,
): IpcValidationResult<SshAuthenticationRequest> {
    if (!isBoundedString(value.host, MAX_HOST_LENGTH)) {
        return failure("Host 无效");
    }
    if (
        value.port !== undefined &&
        (!Number.isInteger(value.port) ||
            Number(value.port) < 1 ||
            Number(value.port) > 65_535)
    ) {
        return failure("SSH 端口无效");
    }
    if (!isOptionalBoundedString(value.username, MAX_USERNAME_LENGTH)) {
        return failure("SSH 用户名无效");
    }
    if (
        !isOptionalBoundedString(
            value.identityFile,
            MAX_IDENTITY_FILE_LENGTH,
        )
    ) {
        return failure("私钥路径无效");
    }
    if (
        !isOptionalBoundedString(
            value.hostKeyFingerprint,
            MAX_FINGERPRINT_LENGTH,
        )
    ) {
        return failure("主机指纹无效");
    }

    const username = (value.username as string | undefined)?.trim();
    const identityFile = (value.identityFile as string | undefined)?.trim();
    const hostKeyFingerprint = (
        value.hostKeyFingerprint as string | undefined
    )?.trim();
    return success({
        host: value.host.trim(),
        ...(value.port === undefined ? {} : { port: Number(value.port) }),
        ...(username ? { username } : {}),
        ...(identityFile ? { identityFile } : {}),
        ...(hostKeyFingerprint ? { hostKeyFingerprint } : {}),
    });
}

export function validateSshAuthenticationRequest(
    value: unknown,
): IpcValidationResult<SshAuthenticationRequest> {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, authenticationKeys)) {
        return failure("SSH 鉴权请求无效");
    }
    return parseConnectionFields(value);
}

export function validateAuthorizeSshKeyRequest(
    value: unknown,
): IpcValidationResult<AuthorizeSshKeyRequest> {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, authorizationKeys)) {
        return failure("SSH 授权请求无效");
    }
    const connection = parseConnectionFields(value);
    if (!connection.ok) {
        return connection;
    }
    if (
        typeof value.password !== "string" ||
        value.password.length === 0 ||
        value.password.length > MAX_PASSPHRASE_LENGTH
    ) {
        return failure(
            typeof value.password === "string" &&
                value.password.length > MAX_PASSPHRASE_LENGTH
                ? "远端登录密码过长"
                : "请输入远端登录密码",
        );
    }
    return success({ ...connection.value, password: value.password });
}

export function validateIdentityStatusRequest(
    value: unknown,
): IpcValidationResult<GetSshIdentityStatusRequest> {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, identityStatusKeys)) {
        return failure("私钥状态请求无效");
    }
    if (
        !isOptionalBoundedString(
            value.identityFile,
            MAX_IDENTITY_FILE_LENGTH,
        )
    ) {
        return failure("私钥路径无效");
    }
    const identityFile = (value.identityFile as string | undefined)?.trim();
    return success(identityFile ? { identityFile } : {});
}

export function validateUnlockSshIdentityRequest(
    value: unknown,
): IpcValidationResult<UnlockSshIdentityRequest> {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, unlockIdentityKeys)) {
        return failure("私钥解锁请求无效");
    }
    if (!isBoundedString(value.identityFile, MAX_IDENTITY_FILE_LENGTH)) {
        return failure("私钥路径无效");
    }
    if (
        typeof value.passphrase !== "string" ||
        value.passphrase.length === 0 ||
        value.passphrase.length > MAX_PASSPHRASE_LENGTH
    ) {
        return failure(
            typeof value.passphrase === "string" &&
                value.passphrase.length > MAX_PASSPHRASE_LENGTH
                ? "私钥口令过长"
                : "请输入私钥口令",
            "passphrase",
            value.identityFile.trim(),
        );
    }
    return success({
        identityFile: value.identityFile.trim(),
        passphrase: value.passphrase,
    });
}

export function validateBrowseRemoteDirectoryRequest(
    value: unknown,
): IpcValidationResult<BrowseRemoteDirectoryRequest> {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, browseKeys)) {
        return failure("远端目录请求无效");
    }
    const connection = parseConnectionFields(value);
    if (!connection.ok) {
        return connection;
    }
    if (!isBoundedString(value.targetId, MAX_TARGET_ID_LENGTH)) {
        return failure("目标设备无效");
    }
    if (!isOptionalBoundedString(value.path, MAX_REMOTE_PATH_LENGTH)) {
        return failure("远端路径无效");
    }
    const remotePath = (value.path as string | undefined)?.trim();
    return success({
        ...connection.value,
        targetId: value.targetId.trim(),
        ...(remotePath ? { path: remotePath } : {}),
    });
}

export function validatePrepareRemoteDestinationRequest(
    value: unknown,
): IpcValidationResult<PrepareRemoteDestinationRequest> {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, prepareDestinationKeys)) {
        return failure("远端目标目录请求无效");
    }
    const connection = parseConnectionFields(value);
    if (!connection.ok) {
        return connection;
    }
    if (
        !isOptionalBoundedString(
            value.destination,
            MAX_REMOTE_PATH_LENGTH,
        )
    ) {
        return failure("远端目标路径无效");
    }
    if (
        value.createIfMissing !== undefined &&
        typeof value.createIfMissing !== "boolean"
    ) {
        return failure("创建目录选项无效");
    }
    const destination = (value.destination as string | undefined)?.trim();
    return success({
        ...connection.value,
        ...(destination ? { destination } : {}),
        ...(value.createIfMissing === undefined
            ? {}
            : { createIfMissing: value.createIfMissing }),
    });
}

export function validatePrepareRemoteDownloadRequest(
    value: unknown,
): IpcValidationResult<PrepareRemoteDownloadRequest> {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, prepareDownloadKeys)) {
        return failure("远端下载请求无效");
    }
    const browse = validateBrowseRemoteDirectoryRequest(
        Object.fromEntries(
            Object.entries(value).filter(([key]) => key !== "paths"),
        ),
    );
    if (!browse.ok) {
        return browse;
    }
    if (
        !Array.isArray(value.paths) ||
        value.paths.length > MAX_REMOTE_SELECTIONS ||
        !value.paths.every((item) =>
            isBoundedString(item, MAX_REMOTE_PATH_LENGTH),
        )
    ) {
        return failure("远端下载路径无效");
    }
    return success({ ...browse.value, paths: [...value.paths] });
}

export function validateTransferConnectionEnvelope<
    T extends SendFilesRequest | DownloadFilesRequest,
>(
    value: unknown,
    direction: "send" | "receive",
): IpcValidationResult<T> {
    const allowedKeys =
        direction === "send" ? sendTransferKeys : receiveTransferKeys;
    if (
        !isPlainRecord(value) ||
        !hasOnlyKeys(value, allowedKeys) ||
        !Array.isArray(value.files) ||
        value.files.length > MAX_TRANSFER_FILES
    ) {
        return failure("传输请求无效");
    }
    const connection = parseConnectionFields(value);
    if (!connection.ok) {
        return connection;
    }
    if (!isBoundedString(value.targetId, MAX_TARGET_ID_LENGTH)) {
        return failure("目标设备无效");
    }
    if (!isBoundedString(value.targetName, MAX_TARGET_NAME_LENGTH)) {
        return failure("目标设备名称无效");
    }
    if (
        value.verification !== undefined &&
        value.verification !== "size" &&
        value.verification !== "sha256"
    ) {
        return failure("传输校验方式无效");
    }

    const files: PickedFilePayload[] = [];
    const taskIds = new Set<string>();
    for (const item of value.files) {
        if (!isPlainRecord(item) || !hasOnlyKeys(item, transferFileKeys)) {
            return failure("传输文件无效");
        }
        if (
            !isBoundedString(item.id, MAX_TARGET_ID_LENGTH) ||
            !isBoundedString(item.name, MAX_FILE_NAME_LENGTH) ||
            !isBoundedString(item.path, MAX_REMOTE_PATH_LENGTH) ||
            !Number.isSafeInteger(item.size) ||
            Number(item.size) < 0 ||
            !isOptionalBoundedString(item.type, MAX_FILE_TYPE_LENGTH) ||
            !isOptionalBoundedString(
                item.relativePath,
                MAX_REMOTE_PATH_LENGTH,
            ) ||
            !isOptionalBoundedString(item.folderGroupId, MAX_TARGET_ID_LENGTH) ||
            !isOptionalBoundedString(item.folderName, MAX_FILE_NAME_LENGTH) ||
            (item.modifiedAt !== undefined &&
                (typeof item.modifiedAt !== "string" ||
                    Number.isNaN(Date.parse(item.modifiedAt)) ||
                    new Date(item.modifiedAt).toISOString() !== item.modifiedAt))
        ) {
            return failure("传输文件无效");
        }
        const id = item.id.trim();
        if (taskIds.has(id)) {
            return failure("传输任务中存在重复文件");
        }
        taskIds.add(id);
        files.push({
            id,
            name: item.name,
            size: Number(item.size),
            path: item.path,
            ...(item.type === undefined ? {} : { type: item.type as string }),
            ...(item.relativePath === undefined
                ? {}
                : { relativePath: item.relativePath as string }),
            ...(item.folderGroupId === undefined
                ? {}
                : { folderGroupId: item.folderGroupId as string }),
            ...(item.folderName === undefined
                ? {}
                : { folderName: item.folderName as string }),
            ...(item.modifiedAt === undefined
                ? {}
                : { modifiedAt: item.modifiedAt as string }),
        });
    }

    const base = {
        ...connection.value,
        targetId: value.targetId.trim(),
        targetName: value.targetName.trim(),
        ...(value.verification === undefined
            ? {}
            : { verification: value.verification }),
        files,
    };
    if (direction === "send") {
        if (!isOptionalBoundedString(value.dest, MAX_REMOTE_PATH_LENGTH)) {
            return failure("远端目标路径无效");
        }
        const dest = (value.dest as string | undefined)?.trim();
        return success({
            ...base,
            ...(dest ? { dest } : {}),
        } as T);
    }

    if (!isBoundedString(value.localDirectory, MAX_REMOTE_PATH_LENGTH)) {
        return failure("本机保存路径无效");
    }
    if (
        value.directories !== undefined &&
        (!Array.isArray(value.directories) ||
            value.directories.length > MAX_REMOTE_SELECTIONS)
    ) {
        return failure("下载目录结构无效");
    }
    const directories: DownloadDirectoryPayload[] = [];
    for (const item of (value.directories ?? []) as unknown[]) {
        if (
            !isPlainRecord(item) ||
            !hasOnlyKeys(item, downloadDirectoryKeys) ||
            !isBoundedString(item.relativePath, MAX_REMOTE_PATH_LENGTH) ||
            !isBoundedString(item.folderGroupId, MAX_TARGET_ID_LENGTH) ||
            !isBoundedString(item.folderName, MAX_FILE_NAME_LENGTH)
        ) {
            return failure("下载目录结构无效");
        }
        directories.push({
            relativePath: item.relativePath,
            folderGroupId: item.folderGroupId,
            folderName: item.folderName,
        });
    }
    return success({
        ...base,
        localDirectory: value.localDirectory as string,
        ...(value.directories === undefined ? {} : { directories }),
    } as T);
}
