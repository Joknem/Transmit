export type TransferErrorCode =
    | "AUTHENTICATION_FAILED"
    | "HOST_KEY_MISMATCH"
    | "DNS_LOOKUP_FAILED"
    | "CONNECTION_REFUSED"
    | "CONNECTION_TIMEOUT"
    | "CONNECTION_LOST"
    | "PRIVATE_KEY_UNREADABLE"
    | "PRIVATE_KEY_PASSPHRASE_REQUIRED"
    | "SOURCE_NOT_FOUND"
    | "DESTINATION_NOT_FOUND"
    | "SOURCE_CHANGED"
    | "LOCAL_PERMISSION_DENIED"
    | "REMOTE_PERMISSION_DENIED"
    | "LOCAL_DISK_FULL"
    | "REMOTE_DISK_FULL"
    | "LOCAL_IO_ERROR"
    | "REMOTE_IO_ERROR"
    | "REMOTE_OPERATION_UNSUPPORTED"
    | "INVALID_PATH"
    | "DESTINATION_CONFLICT"
    | "TASK_CONFLICT"
    | "RESUME_STATE_INVALID"
    | "SIZE_MISMATCH"
    | "CHECKSUM_MISMATCH"
    | "UNKNOWN";

export type TransferErrorCategory =
    | "network"
    | "authentication"
    | "filesystem"
    | "integrity"
    | "configuration"
    | "task"
    | "unknown";

export type TransferErrorPhase =
    | "connect"
    | "prepare"
    | "transfer"
    | "verify"
    | "commit";

export type TransferErrorContext = {
    direction?: "send" | "receive";
    phase?: TransferErrorPhase;
    location?: "local" | "remote";
    operation?: "connect" | "read" | "write" | "resume" | "verify";
    resource?: "source" | "destination" | "identity" | "temporary";
};

export type TransferErrorInfo = {
    code: TransferErrorCode;
    category: TransferErrorCategory;
    phase: TransferErrorPhase;
    retryable: boolean;
    message: string;
};

export type TransferIntegrityErrorCode =
    | "SIZE_MISMATCH"
    | "CHECKSUM_MISMATCH";

export type TransferIntegrityErrorOptions = {
    expected?: number | string;
    actual?: number | string;
    message?: string;
};

export class TransferIntegrityError extends Error {
    readonly expected?: number | string;
    readonly actual?: number | string;

    constructor(
        readonly integrityCode: TransferIntegrityErrorCode,
        options: TransferIntegrityErrorOptions = {},
    ) {
        const defaultMessage =
            integrityCode === "SIZE_MISMATCH"
                ? "文件大小校验失败，传输结果可能不完整"
                : "SHA-256 校验失败，源文件与传输结果不一致";
        super(options.message ?? defaultMessage);
        this.name = "TransferIntegrityError";
        this.expected = options.expected;
        this.actual = options.actual;
    }
}

export class TransferSourceChangedError extends Error {
    readonly code = "SOURCE_CHANGED" as const;

    constructor(message = "传输期间源文件发生变化，请重新开始传输") {
        super(message);
        this.name = "TransferSourceChangedError";
    }
}

type ErrorRecord = {
    message?: unknown;
    code?: unknown;
    errno?: unknown;
    level?: unknown;
    name?: unknown;
};

const numericSftpCodes = {
    noSuchFile: 2,
    permissionDenied: 3,
    failure: 4,
    noConnection: 6,
    connectionLost: 7,
    operationUnsupported: 8,
    fileAlreadyExists: 11,
} as const;

function asErrorRecord(error: unknown): ErrorRecord {
    return error && typeof error === "object"
        ? (error as ErrorRecord)
        : {};
}

function getOriginalMessage(error: unknown) {
    if (error instanceof Error && error.message.trim()) {
        return error.message.trim();
    }

    if (typeof error === "string" && error.trim()) {
        return error.trim();
    }

    const message = asErrorRecord(error).message;
    return typeof message === "string" && message.trim()
        ? message.trim()
        : "未知传输错误";
}

function getErrorCode(error: unknown) {
    const record = asErrorRecord(error);
    return record.code ?? record.errno;
}

function createInfo(
    code: TransferErrorCode,
    category: TransferErrorCategory,
    phase: TransferErrorPhase,
    retryable: boolean,
    message: string,
): TransferErrorInfo {
    return { code, category, phase, retryable, message };
}

function isRemote(context: TransferErrorContext) {
    return context.location === "remote";
}

function isReadingSource(context: TransferErrorContext) {
    return (
        context.resource === "source" ||
        context.operation === "read" ||
        (context.direction === "receive" && context.location === "remote")
    );
}

function getMissingPathInfo(
    context: TransferErrorContext,
): TransferErrorInfo {
    if (context.resource === "destination") {
        return createInfo(
            "DESTINATION_NOT_FOUND",
            "filesystem",
            context.phase ?? "prepare",
            false,
            isRemote(context)
                ? "远端目标目录不存在"
                : "本机保存位置不存在",
        );
    }

    return createInfo(
        "SOURCE_NOT_FOUND",
        "filesystem",
        context.phase ?? "transfer",
        false,
        isRemote(context) ? "远端源文件不存在" : "本机源文件不存在",
    );
}

function getPermissionInfo(
    context: TransferErrorContext,
): TransferErrorInfo {
    if (isRemote(context)) {
        return createInfo(
            "REMOTE_PERMISSION_DENIED",
            "filesystem",
            context.phase ?? "transfer",
            false,
            isReadingSource(context)
                ? "没有权限读取远端源文件"
                : "没有权限写入远端目标目录",
        );
    }

    return createInfo(
        "LOCAL_PERMISSION_DENIED",
        "filesystem",
        context.phase ?? "transfer",
        false,
        isReadingSource(context)
            ? "没有权限读取本机源文件"
            : "没有权限写入本机保存位置",
    );
}

function includesAny(message: string, fragments: string[]) {
    return fragments.some((fragment) => message.includes(fragment));
}

export function classifyTransferError(
    error: unknown,
    context: TransferErrorContext = {},
): TransferErrorInfo {
    if (error instanceof TransferIntegrityError) {
        return createInfo(
            error.integrityCode,
            "integrity",
            "verify",
            false,
            error.message,
        );
    }

    if (error instanceof TransferSourceChangedError) {
        return createInfo(
            "SOURCE_CHANGED",
            "integrity",
            context.phase ?? "verify",
            false,
            error.message,
        );
    }

    const record = asErrorRecord(error);
    const rawCode = getErrorCode(error);
    const stringCode =
        typeof rawCode === "string" ? rawCode.toUpperCase() : undefined;
    const numericCode =
        typeof rawCode === "number" ? rawCode : undefined;
    const originalMessage = getOriginalMessage(error);
    const message = originalMessage.toLocaleLowerCase();
    const level =
        typeof record.level === "string"
            ? record.level.toLocaleLowerCase()
            : "";

    if (
        stringCode === "PRIVATE_KEY_PASSPHRASE_REQUIRED" ||
        includesAny(message, [
            "private key passphrase required",
            "私钥已加密，请先解锁",
            "私钥口令",
        ])
    ) {
        return createInfo(
            "PRIVATE_KEY_PASSPHRASE_REQUIRED",
            "configuration",
            "connect",
            true,
            "私钥已加密，请解锁本次会话后继续",
        );
    }

    if (
        message.includes("host denied") ||
        includesAny(message, [
            "host key mismatch",
            "host key verification failed",
            "主机指纹与设备配置不一致",
            "远端主机指纹不一致",
        ])
    ) {
        return createInfo(
            "HOST_KEY_MISMATCH",
            "authentication",
            "connect",
            false,
            "远端主机指纹与设备配置不一致，已停止传输",
        );
    }

    if (
        level === "client-authentication" ||
        stringCode === "AUTHENTICATION_FAILED" ||
        includesAny(message, [
            "all configured authentication methods failed",
            "authentication failed",
            "permission denied (publickey",
            "ssh 公钥认证失败",
        ])
    ) {
        return createInfo(
            "AUTHENTICATION_FAILED",
            "authentication",
            "connect",
            false,
            "SSH 身份验证失败，请检查用户名、私钥和远端授权配置",
        );
    }

    if (
        context.resource === "identity" ||
        includesAny(message, [
            "无法读取私钥",
            "invalid private key",
            "cannot parse privatekey",
            "cannot parse private key",
            "unsupported key format",
        ])
    ) {
        return createInfo(
            "PRIVATE_KEY_UNREADABLE",
            "configuration",
            "connect",
            false,
            "无法读取 SSH 私钥，请检查文件是否存在、格式是否正确以及访问权限",
        );
    }

    if (
        message.includes("checksum mismatch") ||
        message.includes("sha-256 校验失败")
    ) {
        return createInfo(
            "CHECKSUM_MISMATCH",
            "integrity",
            "verify",
            false,
            "SHA-256 校验失败，源文件与传输结果不一致",
        );
    }

    if (
        message.includes("size mismatch") ||
        message.includes("文件大小校验失败")
    ) {
        return createInfo(
            "SIZE_MISMATCH",
            "integrity",
            "verify",
            false,
            "文件大小校验失败，传输结果可能不完整",
        );
    }

    if (
        message.includes("source changed") ||
        message.includes("源文件发生变化")
    ) {
        return createInfo(
            "SOURCE_CHANGED",
            "integrity",
            context.phase ?? "verify",
            false,
            "传输期间源文件发生变化，请重新开始传输",
        );
    }

    if (
        stringCode === "INVALID_PATH" ||
        includesAny(message, [
            "相对路径无效",
            "保存位置无效",
            "路径超出",
            "invalid path",
            "path traversal",
        ])
    ) {
        return createInfo(
            "INVALID_PATH",
            "configuration",
            context.phase ?? "prepare",
            false,
            "传输路径无效，请重新选择文件或目标位置",
        );
    }

    if (
        stringCode === "TASK_CONFLICT" ||
        includesAny(message, [
            "已经在传输队列中",
            "task already exists",
            "duplicate task",
        ])
    ) {
        return createInfo(
            "TASK_CONFLICT",
            "task",
            context.phase ?? "prepare",
            false,
            "相同的传输任务已经在队列中",
        );
    }

    if (
        stringCode === "RESUME_STATE_INVALID" ||
        includesAny(message, [
            "invalid resume state",
            "断点状态无效",
            "临时文件大于源文件",
        ])
    ) {
        return createInfo(
            "RESUME_STATE_INVALID",
            "task",
            context.phase ?? "prepare",
            false,
            "断点数据与当前文件不一致，请重新开始传输",
        );
    }

    if (
        stringCode === "ENOSPC" ||
        includesAny(message, ["no space left", "disk full", "磁盘空间不足"])
    ) {
        return isRemote(context)
            ? createInfo(
                  "REMOTE_DISK_FULL",
                  "filesystem",
                  context.phase ?? "transfer",
                  false,
                  "远端设备磁盘空间不足",
              )
            : createInfo(
                  "LOCAL_DISK_FULL",
                  "filesystem",
                  context.phase ?? "transfer",
                  false,
                  "本机磁盘空间不足",
              );
    }

    if (
        numericCode === numericSftpCodes.permissionDenied ||
        stringCode === "EACCES" ||
        stringCode === "EPERM" ||
        message === "permission denied"
    ) {
        return getPermissionInfo(
            numericCode === numericSftpCodes.permissionDenied
                ? { ...context, location: "remote" }
                : context,
        );
    }

    if (
        numericCode === numericSftpCodes.noSuchFile ||
        stringCode === "ENOENT" ||
        message === "no such file" ||
        message.includes("源文件不存在") ||
        message.includes("目标目录不存在") ||
        message.includes("保存位置不存在")
    ) {
        const location = message.includes("远端")
            ? "remote"
            : message.includes("本机")
              ? "local"
              : undefined;
        const resource =
            message.includes("目标") || message.includes("保存位置")
                ? "destination"
                : context.resource;
        return getMissingPathInfo(
            numericCode === numericSftpCodes.noSuchFile
                ? { ...context, location: "remote" }
                : { ...context, ...(location ? { location } : {}), resource },
        );
    }

    if (
        stringCode === "ENOTFOUND" ||
        stringCode === "EAI_NONAME" ||
        message.includes("getaddrinfo enotfound")
    ) {
        return createInfo(
            "DNS_LOOKUP_FAILED",
            "network",
            "connect",
            false,
            "无法解析设备地址，请检查 Host 配置",
        );
    }

    if (stringCode === "EAI_AGAIN") {
        return createInfo(
            "DNS_LOOKUP_FAILED",
            "network",
            "connect",
            true,
            "设备地址解析暂时失败，请稍后重试",
        );
    }

    if (
        stringCode === "ECONNREFUSED" ||
        message.includes("connection refused")
    ) {
        return createInfo(
            "CONNECTION_REFUSED",
            "network",
            "connect",
            true,
            "SSH 连接被拒绝，请检查设备端口和 SSH 服务",
        );
    }

    if (
        stringCode === "ETIMEDOUT" ||
        includesAny(message, [
            "timed out while waiting for handshake",
            "connection timed out",
            "连接超时",
        ])
    ) {
        return createInfo(
            "CONNECTION_TIMEOUT",
            "network",
            "connect",
            true,
            "SSH 连接超时，请检查设备地址、端口和网络状态",
        );
    }

    if (
        numericCode === numericSftpCodes.noConnection ||
        numericCode === numericSftpCodes.connectionLost ||
        stringCode === "ECONNRESET" ||
        stringCode === "ECONNABORTED" ||
        stringCode === "EPIPE" ||
        includesAny(message, [
            "connection lost",
            "connection closed",
            "ssh 连接已关闭",
            "socket hang up",
        ])
    ) {
        return createInfo(
            "CONNECTION_LOST",
            "network",
            context.phase ?? "transfer",
            true,
            "SSH 连接已中断，可以从断点继续传输",
        );
    }

    if (numericCode === numericSftpCodes.operationUnsupported) {
        return createInfo(
            "REMOTE_OPERATION_UNSUPPORTED",
            "filesystem",
            context.phase ?? "transfer",
            false,
            "远端 SSH 服务不支持所需的文件操作",
        );
    }

    if (
        numericCode === numericSftpCodes.fileAlreadyExists ||
        stringCode === "EEXIST"
    ) {
        return createInfo(
            "DESTINATION_CONFLICT",
            "filesystem",
            context.phase ?? "commit",
            false,
            "目标位置已经存在同名文件",
        );
    }

    if (numericCode === numericSftpCodes.failure) {
        return createInfo(
            "REMOTE_IO_ERROR",
            "filesystem",
            context.phase ?? "transfer",
            true,
            "远端设备未能完成文件操作，请检查磁盘空间和目录状态",
        );
    }

    if (
        stringCode === "EIO" ||
        stringCode === "EBUSY" ||
        stringCode === "EMFILE" ||
        stringCode === "ENFILE"
    ) {
        return createInfo(
            isRemote(context) ? "REMOTE_IO_ERROR" : "LOCAL_IO_ERROR",
            "filesystem",
            context.phase ?? "transfer",
            true,
            isRemote(context)
                ? "远端设备暂时无法完成文件操作"
                : "本机暂时无法完成文件操作",
        );
    }

    return createInfo(
        "UNKNOWN",
        "unknown",
        context.phase ?? "transfer",
        false,
        originalMessage,
    );
}
