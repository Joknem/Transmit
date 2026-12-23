import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { releasePublicKey } from "./release-key.js";

const releases = "https://github.com/Joknem/Transmit/releases";
export const manifestUrl = releases + "/latest/download/transmit-update.json";
export const channels = ["win32-x64", "darwin-arm64", "darwin-x64"] as const;
export type Target = typeof channels[number];
export type Asset = { name: string; size: number; sha512: string };
export type Release = { version: string; notes: string; assets: Record<Target, Asset> };
export class VerificationError extends Error {}

export function targetFor(platform: string, arch: string): Target | undefined {
    return channels.find(value => value === platform + "-" + arch);
}

export function assetName(target: Target, version: string) {
    return target === "win32-x64"
        ? "Transmit-Setup-" + version + "-x64.exe"
        : "Transmit-" + version + "-" + target.split("-")[1] + ".dmg";
}

export function assetUrl(version: string, target: Target) {
    return releases + "/download/v" + version + "/" + assetName(target, version);
}

export function stableVersion(value: unknown): value is string {
    return typeof value === "string" && /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(value);
}

export function newer(candidate: string, current: string) {
    if (!stableVersion(candidate) || !stableVersion(current)) return false;
    const right = current.split(".").map(Number);
    for (const [i, value] of candidate.split(".").map(Number).entries()) {
        if (value !== right[i]) return value > right[i];
    }
    return false;
}

// Authenticate the exact JSON bytes before reading any file name, hash or release text.
export function verifyManifest(raw: string, publicKey = releasePublicKey): Release {
    try {
        if (raw.length > 65536) throw new VerificationError();
        const { payload, signature } = JSON.parse(raw);
        const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
        if (typeof payload !== "string" || typeof signature !== "string" ||
            !verify(null, Buffer.from(payload), key, Buffer.from(signature, "base64"))) throw new VerificationError();
        const data = JSON.parse(payload);
        if (data.app !== "dev.joknem.transmit" || data.schema !== 1 || !stableVersion(data.version) ||
            typeof data.notes !== "string" || data.notes.length > 4000) throw new VerificationError();
        for (const target of channels) {
            const asset = data.assets[target];
            if (asset.name !== assetName(target, data.version) || !Number.isSafeInteger(asset.size) ||
                asset.size <= 0 || asset.size > 1024 ** 3 ||
                typeof asset.sha512 !== "string" || !/^[a-zA-Z0-9+/]{86}==$/.test(asset.sha512)) throw new VerificationError();
        }
        return data;
    } catch {
        throw new VerificationError("更新清单签名或格式无效");
    }
}

export async function verifyDownload(file: string, asset: Asset) {
    const info = await lstat(file);
    if (!info.isFile() || info.size !== asset.size) throw new VerificationError();
    const hash = createHash("sha512");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    if (hash.digest("base64") !== asset.sha512) throw new VerificationError();
}
