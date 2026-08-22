import { app } from "electron";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_LOG_BYTES = 50 * 1024 * 1024;
const LOG_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const sensitiveKeyPattern =
    /password|passphrase|private.?key|secret|token|authorization/i;
const pathKeyPattern =
    /(?:path|directory|identityFile|publicKeyFile|validatedURL)$/i;

export type DiagnosticLevel = "info" | "warn" | "error";

export type DiagnosticRecord = {
    time: string;
    level: DiagnosticLevel;
    scope: string;
    event: string;
    details?: unknown;
};

let writeQueue: Promise<void> = Promise.resolve();
let initialized = false;

export function getDiagnosticLogDirectory() {
    return path.join(app.getPath("userData"), "logs");
}

function getDailyLogPath(date = new Date()) {
    return path.join(
        getDiagnosticLogDirectory(),
        `transmit-${date.toISOString().slice(0, 10)}.log`,
    );
}

function redactString(value: string) {
    const homeDirectory = os.homedir();
    const applicationDirectory = process.cwd();
    return value
        .replaceAll(homeDirectory, "~")
        .replaceAll(applicationDirectory, "[app]")
        .slice(0, 2_000);
}

function summarizePath(value: string) {
    const normalized = value.replaceAll("\\", "/");
    const name = normalized.split("/").filter(Boolean).at(-1);
    return name ? `…/${name}` : "…";
}

export function sanitizeDiagnosticData(
    value: unknown,
    key = "",
    seen = new WeakSet<object>(),
): unknown {
    if (sensitiveKeyPattern.test(key)) {
        return "[redacted]";
    }
    if (typeof value === "string") {
        return pathKeyPattern.test(key)
            ? summarizePath(value)
            : redactString(value);
    }
    if (
        value === null ||
        typeof value === "number" ||
        typeof value === "boolean" ||
        value === undefined
    ) {
        return value;
    }
    if (value instanceof Error) {
        const codedError = value as NodeJS.ErrnoException;
        return {
            name: value.name,
            message: redactString(value.message),
            ...(codedError.code ? { code: codedError.code } : {}),
        };
    }
    if (Array.isArray(value)) {
        if (seen.has(value)) {
            return "[circular]";
        }
        seen.add(value);
        return value
            .slice(0, 100)
            .map((item) => sanitizeDiagnosticData(item, key, seen));
    }
    if (typeof value === "object") {
        if (seen.has(value)) {
            return "[circular]";
        }
        seen.add(value);
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
                .slice(0, 100)
                .map(([entryKey, entryValue]) => [
                    entryKey,
                    sanitizeDiagnosticData(entryValue, entryKey, seen),
                ]),
        );
    }
    return String(value);
}

async function rotateCurrentLogIfNeeded(logPath: string) {
    try {
        const stat = await fs.stat(logPath);
        if (stat.size < MAX_LOG_FILE_BYTES) {
            return;
        }
        const extension = path.extname(logPath);
        const baseName = path.basename(logPath, extension);
        const rotatedPath = path.join(
            path.dirname(logPath),
            `${baseName}-${Date.now()}${extension}`,
        );
        await fs.rename(logPath, rotatedPath);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            throw error;
        }
    }
}

async function pruneLogs() {
    const logDirectory = getDiagnosticLogDirectory();
    const entries = await fs.readdir(logDirectory, { withFileTypes: true });
    const files = (
        await Promise.all(
            entries
                .filter(
                    (entry) =>
                        entry.isFile() &&
                        entry.name.startsWith("transmit-") &&
                        entry.name.endsWith(".log"),
                )
                .map(async (entry) => {
                    const filePath = path.join(logDirectory, entry.name);
                    const stat = await fs.stat(filePath);
                    return { filePath, size: stat.size, mtimeMs: stat.mtimeMs };
                }),
        )
    ).sort((left, right) => right.mtimeMs - left.mtimeMs);

    let totalBytes = 0;
    const now = Date.now();
    for (const file of files) {
        totalBytes += file.size;
        if (
            now - file.mtimeMs > LOG_RETENTION_MS ||
            totalBytes > MAX_TOTAL_LOG_BYTES
        ) {
            await fs.rm(file.filePath, { force: true });
        }
    }
}

export async function initializeDiagnosticLogging() {
    const logDirectory = getDiagnosticLogDirectory();
    await fs.mkdir(logDirectory, { recursive: true });
    await pruneLogs();
    initialized = true;
}

export function logDiagnostic(
    level: DiagnosticLevel,
    scope: string,
    event: string,
    details?: unknown,
) {
    const record: DiagnosticRecord = {
        time: new Date().toISOString(),
        level,
        scope,
        event,
        ...(details === undefined
            ? {}
            : { details: sanitizeDiagnosticData(details) }),
    };

    const write = async () => {
        if (!initialized) {
            await initializeDiagnosticLogging();
        }
        const logPath = getDailyLogPath();
        await rotateCurrentLogIfNeeded(logPath);
        await fs.appendFile(logPath, `${JSON.stringify(record)}\n`, {
            encoding: "utf-8",
            mode: 0o600,
        });
    };

    const nextWrite = writeQueue.then(write, write);
    writeQueue = nextWrite.catch(() => undefined);
    return nextWrite;
}

export async function flushDiagnosticLogs() {
    await writeQueue;
}
