import crypto from "node:crypto";
import { BlockList, isIP } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import path from "node:path";

const deliveryKey =
    /^(\d{13})-([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})-([1-9]\d{0,4})-([A-Za-z0-9_-]{1,144})$/;

export type RelayDelivery = {
    mailbox: string;
    key: string;
};

export function createDeliveryKey(name: string, count: number) {
    const label = Array.from(name).slice(0, 27).join("") || "文件";
    return [
        Date.now(),
        crypto.randomUUID(),
        count,
        Buffer.from(label).toString("base64url"),
    ].join("-");
}

export function parseDeliveryKey(key: string) {
    const match = deliveryKey.exec(key);
    if (!match || Number(match[3]) > 20_000) {
        return null;
    }
    const label = Buffer.from(match[4], "base64url").toString("utf8");
    return {
        id: match[2],
        count: Number(match[3]),
        title: Number(match[3]) === 1 ? label : `${label} 等 ${match[3]} 个文件`,
    };
}

export function isRelayDelivery(value: unknown): value is RelayDelivery {
    if (!value || typeof value !== "object" || !("mailbox" in value) || !("key" in value)) {
        return false;
    }
    return (
        typeof value.key === "string" &&
        Boolean(parseDeliveryKey(value.key)) &&
        typeof value.mailbox === "string" &&
        path.posix.isAbsolute(value.mailbox) &&
        path.posix.normalize(value.mailbox) === value.mailbox &&
        /\/\.transmit-relay-v1\/[AB]$/.test(value.mailbox)
    );
}

export function isOnLocalNetwork(
    address: string,
    interfaces: (NetworkInterfaceInfo | undefined)[],
) {
    const ip = address.split("%")[0];
    const family = isIP(ip);
    if (!family) return false;
    return interfaces.some((nic) => {
        if (!nic || nic.internal || !nic.cidr || isIP(nic.address.split("%")[0]) !== family)
            return false;
        const prefix = Number(nic.cidr.split("/")[1]);
        if (!Number.isInteger(prefix) || prefix <= 0) return false;
        const block = new BlockList();
        const type = family === 4 ? "ipv4" : "ipv6";
        block.addSubnet(nic.address.split("%")[0], prefix, type);
        return block.check(ip, type);
    });
}
