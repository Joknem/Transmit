import fs from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    parseSshConfig,
    readUserSshTargets,
} from "../electron/ssh-config";

afterEach(() => {
    vi.restoreAllMocks();
});

describe("OpenSSH config discovery", () => {
    it("applies wildcard defaults but only returns concrete hosts", () => {
        expect(
            parseSshConfig(`
Host *
    User shared-user
    Port 2222

Host macbook
    HostName 192.0.2.20
    IdentityFile ~/.ssh/id_ed25519

Host dev-*
    User ignored
`),
        ).toEqual([
            {
                alias: "macbook",
                hostName: "192.0.2.20",
                user: "shared-user",
                port: 2222,
                identityFile: "~/.ssh/id_ed25519",
            },
        ]);
    });

    it("treats a missing config as an empty candidate list", async () => {
        vi.spyOn(fs, "readFile").mockRejectedValue(
            Object.assign(new Error("missing"), { code: "ENOENT" }),
        );

        await expect(readUserSshTargets()).resolves.toEqual([]);
    });

    it("surfaces permission and I/O errors instead of pretending the config is empty", async () => {
        vi.spyOn(fs, "readFile").mockRejectedValue(
            Object.assign(new Error("denied"), { code: "EACCES" }),
        );

        await expect(readUserSshTargets()).rejects.toMatchObject({
            code: "EACCES",
        });
    });
});
