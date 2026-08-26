import { describe, expect, it, vi } from "vitest";
import { preflightSshIdentity } from "../electron/ssh-preflight";

function dependencies(
    status: "ready" | "passphrase-required" | "error",
    options: { hasAgent?: boolean; resolvedIdentityFile?: string } = {},
) {
    const identityFile =
        options.resolvedIdentityFile === undefined
            ? "/home/tester/.ssh/id_ed25519"
            : options.resolvedIdentityFile;
    return {
        hasAgent: options.hasAgent ?? false,
        resolveIdentityFile: vi.fn(async () => identityFile || undefined),
        getIdentityStatus: vi.fn(async () => ({
            ok: status === "ready",
            status,
            ...(identityFile ? { identityFile } : {}),
        })),
    };
}

describe("SSH identity transfer preflight", () => {
    it("persists a ready default identity path even when an agent exists", async () => {
        const result = await preflightSshIdentity(
            undefined,
            dependencies("ready", { hasAgent: true }),
        );

        expect(result).toEqual({
            ok: true,
            identityFile: "/home/tester/.ssh/id_ed25519",
        });
    });

    it("lets the agent try an encrypted default while retaining its path", async () => {
        const result = await preflightSshIdentity(
            undefined,
            dependencies("passphrase-required", { hasAgent: true }),
        );

        expect(result).toEqual({
            ok: true,
            identityFile: "/home/tester/.ssh/id_ed25519",
        });
    });

    it("falls back to an agent without persisting an unreadable default", async () => {
        await expect(
            preflightSshIdentity(
                undefined,
                dependencies("error", { hasAgent: true }),
            ),
        ).resolves.toEqual({ ok: true });
        await expect(
            preflightSshIdentity(
                undefined,
                dependencies("error", {
                    hasAgent: true,
                    resolvedIdentityFile: "",
                }),
            ),
        ).resolves.toEqual({ ok: true });
    });

    it("requires the passphrase when no agent can try the default", async () => {
        const result = await preflightSshIdentity(
            undefined,
            dependencies("passphrase-required"),
        );

        expect(result).toMatchObject({
            ok: false,
            errorCode: "PRIVATE_KEY_PASSPHRASE_REQUIRED",
            identityFile: "/home/tester/.ssh/id_ed25519",
        });
    });

    it("does not silently replace an explicitly selected encrypted key with the agent", async () => {
        const result = await preflightSshIdentity(
            "/keys/selected",
            dependencies("passphrase-required", { hasAgent: true }),
        );

        expect(result).toMatchObject({
            ok: false,
            errorCode: "PRIVATE_KEY_PASSPHRASE_REQUIRED",
        });
    });
});
