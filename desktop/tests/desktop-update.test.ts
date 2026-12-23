import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { UpdateController, updateAction } from "../electron/update-controller";
import {
    assetName, assetUrl, channels, newer, targetFor, verifyDownload,
    verifyManifest, VerificationError, type Release, type Target,
} from "../electron/update-manifest";

const keys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64");
const digest = createHash("sha512").update("demo").digest("base64");

function fixture(version = "0.10.1"): Release {
    const assets = Object.fromEntries(channels.map(target => [target, {
        name: assetName(target, version), size: 4, sha512: digest,
    }])) as Release["assets"];
    return { version, notes: "更新内容", assets };
}

function seal(release: Release) {
    const payload = JSON.stringify({ ...release, app: "dev.joknem.transmit", schema: 1 });
    return JSON.stringify({ payload, signature: sign(null, Buffer.from(payload), keys.privateKey).toString("base64") });
}

function setup(target: Target = "win32-x64", preferences: unknown = {}) {
    const verify = vi.fn(async () => {});
    const install = vi.fn(async () => {});
    const options = {
        current: "0.10.0", target, preferences, save: vi.fn(), notify: vi.fn(),
        busy: vi.fn(() => false),
        fetchRelease: vi.fn(async () => fixture()),
        download: vi.fn(async (_release: Release, _target: Target, progress: (percent: number) => void) => {
            progress(36);
            return { verify, install };
        }),
    };
    return { controller: new UpdateController(options), options, verify, install };
}

describe("signed desktop releases", () => {
    it("only accepts the three stable packages bound to the exact release", () => {
        const valid = seal(fixture());
        expect(verifyManifest(valid, publicKey).version).toBe("0.10.1");
        expect(() => verifyManifest(valid)).toThrow(VerificationError);
        expect(() => verifyManifest(valid.replace("更新内容", "tampered"), publicKey)).toThrow(VerificationError);
        const invalid = fixture();
        invalid.assets["darwin-arm64"].name = "../bad.dmg";
        expect(() => verifyManifest(seal(invalid), publicKey)).toThrow(VerificationError);
        expect(() => verifyManifest(seal(fixture("0.11.0-beta")), publicKey)).toThrow(VerificationError);
    });

    it("matches Intel and Apple Silicon separately and never accepts an arbitrary URL", () => {
        expect(assetUrl("0.10.1", "darwin-arm64")).toBe("https://github.com/Joknem/Transmit/releases/download/v0.10.1/Transmit-0.10.1-arm64.dmg");
        expect(targetFor("darwin", "x64")).toBe("darwin-x64");
        expect(targetFor("darwin", "arm64")).toBe("darwin-arm64");
        expect(targetFor("win32", "x64")).toBe("win32-x64");
        expect(targetFor("linux", "x64")).toBeUndefined();
        expect(updateAction({ action: "install", url: "file://bad" })).toBe(false);
        expect(updateAction("install")).toBe(true);
    });

    it("compares 0.10 and 0.9 numerically without upgrades to the same or older version", () => {
        expect(newer("0.10.0", "0.9.3")).toBe(true);
        for (const value of ["0.10.0", "0.9.3", "v1.2.3", "1.2.3-rc.1", "1.01.1"]) {
            expect(newer(value, "0.10.0")).toBe(false);
        }
    });

    it("rejects both partial downloads and same-size replacements", async () => {
        const folder = await mkdtemp(path.join(tmpdir(), "transmit-update-"));
        try {
            const file = path.join(folder, "test.dmg");
            const asset = fixture().assets["darwin-x64"];
            await writeFile(file, "demo");
            await verifyDownload(file, asset);
            for (const contents of ["dem", "demoX", "Demo"]) {
                await writeFile(file, contents);
                await expect(verifyDownload(file, asset)).rejects.toThrow(VerificationError);
            }
        } finally { await rm(folder, { recursive: true, force: true }); }
    });

    it("keeps preferences across restarts, allows manual rechecks, and announces later versions", async () => {
        const { controller, options } = setup();
        await controller.run("disable");
        await controller.automaticCheck();
        expect(options.fetchRelease).not.toHaveBeenCalled();
        expect((await controller.run("check")).phase).toBe("available");
        await controller.run("enable");
        await controller.run("skip");
        const next = setup("win32-x64", options.save.mock.lastCall![0]);
        expect((await next.controller.automaticCheck()).phase).toBe("idle");
        expect((await next.controller.run("check")).phase).toBe("available");
        next.options.fetchRelease.mockResolvedValueOnce(fixture("0.11.0"));
        expect((await next.controller.automaticCheck()).version).toBe("0.11.0");
    });

    it("blocks concurrent checks, downloads, and installation during transfers", async () => {
        const { controller, options, install, verify } = setup();
        await controller.run("install");
        await Promise.all([controller.automaticCheck(), controller.run("check")]);
        await Promise.all([controller.run("download"), controller.run("download")]);
        expect(options.fetchRelease).toHaveBeenCalledTimes(1);
        expect(options.download).toHaveBeenCalledTimes(1);
        expect(options.notify).toHaveBeenCalledWith(expect.objectContaining({ phase: "downloading", percent: 36 }));
        options.busy.mockReturnValueOnce(true);
        expect((await controller.run("install")).phase).toBe("ready");
        expect(install).not.toHaveBeenCalled();
        await controller.run("install");
        expect(verify).toHaveBeenCalledTimes(3);
        expect(install).toHaveBeenCalledTimes(1);
    });

    it("does not launch a modified package, including after verification on download", async () => {
        const { controller, verify, install } = setup();
        await controller.run("check");
        await controller.run("download");
        verify.mockRejectedValueOnce(new VerificationError());
        expect((await controller.run("install")).phase).toBe("available");
        expect(install).not.toHaveBeenCalled();
    });

    it("shows the Mac replacement instruction and never triggers an automatic install", async () => {
        const { controller, install } = setup("darwin-arm64");
        await controller.run("check");
        await controller.run("download");
        await controller.automaticCheck();
        expect(install).not.toHaveBeenCalled();
        expect((await controller.run("install")).message).toContain("应用程序");
    });

    it("keeps the running app usable after check and download errors", async () => {
        const { controller, options, install } = setup();
        options.fetchRelease.mockRejectedValueOnce(new VerificationError());
        expect((await controller.run("check")).phase).toBe("error");
        await controller.run("check");
        options.download.mockRejectedValueOnce(new Error("offline"));
        expect((await controller.run("download")).phase).toBe("available");
        await controller.run("install");
        expect(install).not.toHaveBeenCalled();
        expect((await controller.run("download")).phase).toBe("ready");
    });
});
