import { app } from "electron";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
    getDurableJsonPaths,
    readDurableJson,
    writeDurableJson,
    type DurableJsonFallbackReason,
    type DurableJsonOptions,
} from "./durable-json.js";
import type { TargetSource, TargetType } from "./ipc.js";

export const DEVICE_CONFIG_VERSION = 1;

export type TargetConfigRecord = {
    id: string;
    name: string;
    type: TargetType;
    host: string;
    port?: number;
    username?: string;
    destination?: string;
    identityFile?: string;
    hostKeyFingerprint?: string;
    source: TargetSource;
    sshAlias?: string;
};

export type DeviceConfig = {
    version: typeof DEVICE_CONFIG_VERSION;
    defaultTargetId?: string;
    targets: TargetConfigRecord[];
};

const CONFIG_KEYS = new Set(["version", "defaultTargetId", "targets"]);
const TARGET_KEYS = new Set([
    "id",
    "name",
    "type",
    "host",
    "port",
    "username",
    "destination",
    "identityFile",
    "hostKeyFingerprint",
    "source",
    "sshAlias",
]);

let mutationQueue: Promise<unknown> = Promise.resolve();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowedKeys: Set<string>) {
    return Object.keys(value).every((key) => allowedKeys.has(key));
}

function isTargetType(value: unknown): value is TargetType {
    return value === "pc" || value === "nas" || value === "smartphone";
}

function isTargetSource(value: unknown): value is TargetSource {
    return value === "manual" || value === "ssh-import";
}

function strictString(value: unknown) {
    return typeof value === "string" && value.length > 0 && value === value.trim()
        ? value
        : null;
}

function legacyString(value: unknown) {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function strictOptionalString(
    target: Record<string, unknown>,
    key: string,
): string | null | undefined {
    return key in target ? strictString(target[key]) : undefined;
}

function validPort(value: unknown) {
    return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 65535;
}

function decodeTarget(value: unknown): TargetConfigRecord | null {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, TARGET_KEYS)) {
        return null;
    }

    const id = strictString(value.id);
    const name = strictString(value.name);
    const host = strictString(value.host);
    if (!id || !name || !host || !isTargetType(value.type) || !isTargetSource(value.source)) {
        return null;
    }

    if ("port" in value && !validPort(value.port)) {
        return null;
    }

    const username = strictOptionalString(value, "username");
    const destination = strictOptionalString(value, "destination");
    const identityFile = strictOptionalString(value, "identityFile");
    const hostKeyFingerprint = strictOptionalString(
        value,
        "hostKeyFingerprint",
    );
    const sshAlias = strictOptionalString(value, "sshAlias");
    if (
        username === null ||
        destination === null ||
        identityFile === null ||
        hostKeyFingerprint === null ||
        sshAlias === null
    ) {
        return null;
    }

    return {
        id,
        name,
        type: value.type,
        host,
        source: value.source,
        ...("port" in value ? { port: Number(value.port) } : {}),
        ...(username ? { username } : {}),
        ...(destination ? { destination } : {}),
        ...(identityFile ? { identityFile } : {}),
        ...(hostKeyFingerprint ? { hostKeyFingerprint } : {}),
        ...(sshAlias ? { sshAlias } : {}),
    };
}

function decodeVersionedConfig(value: unknown): DeviceConfig | null {
    if (!isPlainRecord(value) || !hasOnlyKeys(value, CONFIG_KEYS)) {
        return null;
    }
    if (value.version !== DEVICE_CONFIG_VERSION || !Array.isArray(value.targets)) {
        return null;
    }

    const targets: TargetConfigRecord[] = [];
    const targetIds = new Set<string>();
    const targetNames = new Set<string>();
    for (const rawTarget of value.targets) {
        const target = decodeTarget(rawTarget);
        if (!target) {
            return null;
        }
        const normalizedName = target.name.toLowerCase();
        if (targetIds.has(target.id) || targetNames.has(normalizedName)) {
            return null;
        }
        targetIds.add(target.id);
        targetNames.add(normalizedName);
        targets.push(target);
    }

    const defaultTargetId = strictOptionalString(value, "defaultTargetId");
    if (
        defaultTargetId === null ||
        (defaultTargetId !== undefined && !targetIds.has(defaultTargetId))
    ) {
        return null;
    }

    return {
        version: DEVICE_CONFIG_VERSION,
        targets,
        ...(defaultTargetId ? { defaultTargetId } : {}),
    };
}

function migrateLegacyConfig(value: unknown): DeviceConfig | null {
    if (!isPlainRecord(value) || !isPlainRecord(value.targets)) {
        return null;
    }

    const targets: TargetConfigRecord[] = [];
    const targetNames = new Set<string>();
    for (const [rawName, rawTarget] of Object.entries(value.targets)) {
        if (!isPlainRecord(rawTarget)) {
            return null;
        }

        const name = rawName.trim();
        const host = legacyString(rawTarget.host);
        const destination = legacyString(rawTarget.dest);
        if (!name || !host) {
            return null;
        }
        if ("port" in rawTarget && !validPort(rawTarget.port)) {
            return null;
        }
        if ("type" in rawTarget && !isTargetType(rawTarget.type)) {
            return null;
        }
        if ("dest" in rawTarget && destination === undefined) {
            return null;
        }

        const normalizedName = name.toLowerCase();
        if (targetNames.has(normalizedName)) {
            return null;
        }
        targetNames.add(normalizedName);
        targets.push({
            id: crypto.randomUUID(),
            name,
            host,
            type: isTargetType(rawTarget.type) ? rawTarget.type : "pc",
            source: "manual",
            ...("port" in rawTarget ? { port: Number(rawTarget.port) } : {}),
            ...(destination ? { destination } : {}),
        });
    }

    let defaultTargetId: string | undefined;
    if ("default_target" in value) {
        const defaultTargetName = legacyString(value.default_target);
        if (!defaultTargetName) {
            return null;
        }
        defaultTargetId = targets.find(
            (target) => target.name === defaultTargetName,
        )?.id;
        if (!defaultTargetId) {
            return null;
        }
    }

    return {
        version: DEVICE_CONFIG_VERSION,
        targets,
        ...(defaultTargetId ? { defaultTargetId } : {}),
    };
}

function decodeConfig(value: unknown) {
    const current = decodeVersionedConfig(value);
    if (current) {
        return { value: current };
    }

    const migrated = migrateLegacyConfig(value);
    return migrated ? { value: migrated, rewrite: true } : null;
}

export function getDeviceConfigPath() {
    return path.join(app.getPath("userData"), "config.json");
}

export function getDeviceConfigBackupPath() {
    return getDurableJsonPaths(getDeviceConfigPath()).backupPath;
}

export function getDeviceConfigRecoveryDirectory() {
    return getDurableJsonPaths(getDeviceConfigPath()).recoveryDirectory;
}

export function getLegacyDeviceConfigPath() {
    return path.join(os.homedir(), ".config", "transmit", "config.json");
}

async function readLegacyConfig() {
    try {
        const value = JSON.parse(
            await fs.readFile(getLegacyDeviceConfigPath(), "utf-8"),
        ) as unknown;
        return migrateLegacyConfig(value);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return null;
        }
        return null;
    }
}

async function createDefaultConfig(reason: DurableJsonFallbackReason) {
    if (reason === "missing") {
        const migrated = await readLegacyConfig();
        if (migrated) {
            return migrated;
        }
    }

    return {
        version: DEVICE_CONFIG_VERSION,
        targets: [],
    } satisfies DeviceConfig;
}

function getDeviceConfigOptions(): DurableJsonOptions<DeviceConfig> {
    return {
        primaryPath: getDeviceConfigPath(),
        label: "设备配置",
        decode: decodeConfig,
        createDefault: createDefaultConfig,
    };
}

async function readDeviceConfigNow() {
    return readDurableJson(getDeviceConfigOptions());
}

async function writeDeviceConfigNow(config: DeviceConfig) {
    await writeDurableJson(getDeviceConfigOptions(), config);
}

function enqueueConfigOperation<T>(operation: () => Promise<T>) {
    const nextOperation = mutationQueue.then(operation, operation);
    mutationQueue = nextOperation.catch(() => undefined);
    return nextOperation;
}

export function readDeviceConfig(): Promise<DeviceConfig> {
    return enqueueConfigOperation(readDeviceConfigNow);
}

export function writeDeviceConfig(config: DeviceConfig) {
    return enqueueConfigOperation(() => writeDeviceConfigNow(config));
}

export function mutateDeviceConfig<T>(
    mutation: (config: DeviceConfig) => T | Promise<T>,
) {
    return enqueueConfigOperation(async () => {
        const config = await readDeviceConfigNow();
        const result = await mutation(config);
        await writeDeviceConfigNow(config);
        return result;
    });
}

export async function flushDeviceConfig() {
    await mutationQueue;
}
