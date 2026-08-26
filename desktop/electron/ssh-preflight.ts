import type {
    SshIdentityAccessResponse,
    TransferErrorCode,
} from "./ipc.js";
import {
    getSshIdentityStatus,
    resolveSshIdentityPathForPreflight,
} from "./ssh-auth.js";

export type SshIdentityPreflightResult =
    | { ok: true; identityFile?: string }
    | {
          ok: false;
          identityFile?: string;
          errorCode: TransferErrorCode;
          message: string;
      };

type SshIdentityPreflightDependencies = {
    hasAgent: boolean;
    resolveIdentityFile: (selectedPath?: string) => Promise<string | undefined>;
    getIdentityStatus: (
        identityFile: string,
    ) => Promise<SshIdentityAccessResponse>;
};

const defaultDependencies: SshIdentityPreflightDependencies = {
    hasAgent: Boolean(process.env.SSH_AUTH_SOCK),
    resolveIdentityFile: resolveSshIdentityPathForPreflight,
    getIdentityStatus: getSshIdentityStatus,
};

export async function preflightSshIdentity(
    selectedIdentityFile?: string,
    dependencies: SshIdentityPreflightDependencies = defaultDependencies,
): Promise<SshIdentityPreflightResult> {
    const explicitlySelected = Boolean(selectedIdentityFile?.trim());
    const resolvedIdentityFile = await dependencies.resolveIdentityFile(
        selectedIdentityFile,
    );

    if (!resolvedIdentityFile) {
        return dependencies.hasAgent
            ? { ok: true }
            : {
                  ok: false,
                  errorCode: "PRIVATE_KEY_UNREADABLE",
                  message: "未找到可用的 SSH 私钥",
              };
    }

    const access = await dependencies.getIdentityStatus(resolvedIdentityFile);
    const responseIdentityFile =
        access.identityFile ??
        access.identity?.identityFile ??
        resolvedIdentityFile;
    if (access.ok && access.status === "ready") {
        return { ok: true, identityFile: responseIdentityFile };
    }

    // With no explicit selection, let an available agent try first. Retaining
    // an encrypted default key path lets a failed transfer be resumed after
    // the renderer asks for that key's passphrase.
    if (dependencies.hasAgent && !explicitlySelected) {
        return access.status === "passphrase-required"
            ? { ok: true, identityFile: responseIdentityFile }
            : { ok: true };
    }

    return {
        ok: false,
        identityFile: responseIdentityFile,
        errorCode:
            access.status === "passphrase-required"
                ? "PRIVATE_KEY_PASSPHRASE_REQUIRED"
                : "PRIVATE_KEY_UNREADABLE",
        message:
            access.message ??
            (access.status === "passphrase-required"
                ? "私钥已加密，请解锁本次会话后继续"
                : "无法读取 SSH 私钥"),
    };
}
