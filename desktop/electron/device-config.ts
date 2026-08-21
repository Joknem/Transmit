import { app } from "electron";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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

type LegacyTargetConfig = {
    type?: TargetType;
    host?: string;
    port?: number;
    dest?: string;
};

type LegacyDeviceConfig = {
    default_target?: string;
    targets?: Record<string, LegacyTargetConfig>;
};

function isTargetType(value: unknown): value is TargetType {
    return value === "pc" || value === "nas" || value === "smartphone";
}

function isTargetSource(value: unknown): value is TargetSource {
    return value === "manual" || value === "ssh-import";
}

function optionalString(value: unknown) {
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalPort(value: unknown) {
    return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 65535
        ? Number(value)
        : undefined;
}

function normalizeTarget(value: unknown): TargetConfigRecord | null {
    if (!value || typeof value !== "object") {
        return null;
    }

    const target = value as Record<string, unknown>;
    const name = optionalString(target.name);
    const host = optionalString(target.host);
    const port = optionalPort(target.port);
    const username = optionalString(target.username);
    const destination = optionalString(target.destination);
    const identityFile = optionalString(target.identityFile);
    const hostKeyFingerprint = optionalString(target.hostKeyFingerprint);
    const sshAlias = optionalString(target.sshAlias);
    if (!name || !host) {
        return null;
    }

    return {
        id: optionalString(target.id) ?? crypto.randomUUID(),
        name,
        host,
        type: isTargetType(target.type) ? target.type : "pc",
        source: isTargetSource(target.source) ? target.source : "manual",
        ...(port === undefined ? {} : { port }),
        ...(username ? { username } : {}),
        ...(destination ? { destination } : {}),
        ...(identityFile ? { identityFile } : {}),
        ...(hostKeyFingerprint ? { hostKeyFingerprint } : {}),
        ...(sshAlias ? { sshAlias } : {}),
    };
}

function normalizeVersionedConfig(value: unknown): DeviceConfig | null {
    if (!value || typeof value !== "object") {
        return null;
    }

    const config = value as Record<string, unknown>;
    if (config.version !== DEVICE_CONFIG_VERSION || !Array.isArray(config.targets)) {
        return null;
    }

    const targets = config.targets
        .map(normalizeTarget)
        .filter((target): target is TargetConfigRecord => target !== null);
    const targetIds = new Set(targets.map((target) => target.id));
    const defaultTargetId = optionalString(config.defaultTargetId);

    return {
        version: DEVICE_CONFIG_VERSION,
        targets,
        ...(defaultTargetId && targetIds.has(defaultTargetId)
            ? { defaultTargetId }
            : {}),
    };
}

function migrateLegacyConfig(value: unknown): DeviceConfig | null {
    if (!value || typeof value !== "object") {
        return null;
    }

    const legacy = value as LegacyDeviceConfig;
    if (!legacy.targets || Array.isArray(legacy.targets)) {
        return null;
    }

    const targets = Object.entries(legacy.targets).flatMap(
        ([name, target]): TargetConfigRecord[] => {
            const host = optionalString(target.host);
            const port = optionalPort(target.port);
            const destination = optionalString(target.dest);
            if (!name.trim() || !host) {
                return [];
            }

            return [
                {
                    id: crypto.randomUUID(),
                    name: name.trim(),
                    host,
                    type: isTargetType(target.type) ? target.type : "pc",
                    source: "manual",
                    ...(port === undefined ? {} : { port }),
                    ...(destination ? { destination } : {}),
                },
            ];
        },
    );
    const defaultTarget = targets.find(
        (target) => target.name === legacy.default_target,
    );

    return {
        version: DEVICE_CONFIG_VERSION,
        targets,
        ...(defaultTarget ? { defaultTargetId: defaultTarget.id } : {}),
    };
}

export function getDeviceConfigPath() {
    return path.join(app.getPath("userData"), "config.json");
}

export function getLegacyDeviceConfigPath() {
    return path.join(os.homedir(), ".config", "transmit", "config.json");
}

async function writeJsonAtomically(filePath: string, value: unknown) {
    const directoryPath = path.dirname(filePath);
    const temporaryPath = path.join(
        directoryPath,
        `.${path.basename(filePath)}.${process.pid}-${crypto.randomUUID()}.tmp`,
    );
    let committed = false;

    await fs.mkdir(directoryPath, { recursive: true });
    try {
        await fs.writeFile(
            temporaryPath,
            `${JSON.stringify(value, null, 4)}\n`,
            { encoding: "utf-8", flag: "wx" },
        );
        await fs.rename(temporaryPath, filePath);
        committed = true;
    } finally {
        if (!committed) {
            await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
        }
    }
}

export async function writeDeviceConfig(config: DeviceConfig) {
    const configPath = getDeviceConfigPath();
    await writeJsonAtomically(configPath, config);
}

async function readJsonFile(filePath: string) {
    try {
        return JSON.parse(await fs.readFile(filePath, "utf-8")) as unknown;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return undefined;
        }
        throw error;
    }
}

export async function readDeviceConfig(): Promise<DeviceConfig> {
    const configPath = getDeviceConfigPath();
    const currentValue = await readJsonFile(configPath);
    if (currentValue !== undefined) {
        const normalized = normalizeVersionedConfig(currentValue);
        if (normalized) {
            return normalized;
        }

        const migrated = migrateLegacyConfig(currentValue);
        if (!migrated) {
            throw new Error(`设备配置格式无效：${configPath}`);
        }
        await writeDeviceConfig(migrated);
        return migrated;
    }

    const legacyValue = await readJsonFile(getLegacyDeviceConfigPath());
    const migrated = migrateLegacyConfig(legacyValue);
    const config: DeviceConfig = migrated ?? {
        version: DEVICE_CONFIG_VERSION,
        targets: [],
    };
    await writeDeviceConfig(config);
    return config;
}
