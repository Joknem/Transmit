import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type SshConfigTarget = {
    alias: string;
    hostName?: string;
    user?: string;
    port?: number;
    identityFile?: string;
};

type SshBlockOptions = Omit<SshConfigTarget, "alias">;

function stripComment(line: string) {
    let quote: "'" | '"' | null = null;

    for (let index = 0; index < line.length; index += 1) {
        const character = line[index];

        if ((character === "'" || character === '"') && quote === null) {
            quote = character;
            continue;
        }

        if (character === quote) {
            quote = null;
            continue;
        }

        if (character === "#" && quote === null) {
            return line.slice(0, index);
        }
    }

    return line;
}

function splitArguments(value: string) {
    return (value.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []).map(
        (argument) => {
            if (
                (argument.startsWith('"') && argument.endsWith('"')) ||
                (argument.startsWith("'") && argument.endsWith("'"))
            ) {
                return argument.slice(1, -1);
            }

            return argument;
        },
    );
}

function isConcreteAlias(alias: string) {
    return (
        alias.length > 0 &&
        !alias.startsWith("!") &&
        !alias.includes("*") &&
        !alias.includes("?")
    );
}

function assignOption(
    options: SshBlockOptions,
    key: string,
    value: string,
) {
    if (key === "hostname" && options.hostName === undefined) {
        options.hostName = value;
        return;
    }

    if (key === "user" && options.user === undefined) {
        options.user = value;
        return;
    }

    if (key === "identityfile" && options.identityFile === undefined) {
        options.identityFile = value;
        return;
    }

    if (key === "port" && options.port === undefined) {
        const port = Number(value);
        if (Number.isInteger(port) && port >= 1 && port <= 65535) {
            options.port = port;
        }
    }
}

export function parseSshConfig(content: string): SshConfigTarget[] {
    const targets = new Map<string, SshConfigTarget>();
    const wildcardDefaults: SshBlockOptions = {};
    let aliases: string[] = [];
    let blockOptions: SshBlockOptions = {};
    let isWildcardBlock = false;
    let hasHostBlock = false;

    function finishBlock() {
        if (isWildcardBlock) {
            Object.assign(wildcardDefaults, {
                ...blockOptions,
                ...wildcardDefaults,
            });
        }

        for (const alias of aliases.filter(isConcreteAlias)) {
            const current = targets.get(alias);
            targets.set(alias, {
                alias,
                ...wildcardDefaults,
                ...blockOptions,
                ...current,
            });
        }
    }

    for (const rawLine of content.split(/\r?\n/)) {
        const line = stripComment(rawLine).trim();
        if (!line) {
            continue;
        }

        const match = line.match(/^([a-zA-Z][a-zA-Z0-9]*)\s*(?:=|\s)\s*(.+)$/);
        if (!match) {
            continue;
        }

        const key = match[1].toLowerCase();
        const values = splitArguments(match[2]);
        if (values.length === 0) {
            continue;
        }

        if (key === "host") {
            finishBlock();
            aliases = values;
            blockOptions = {};
            isWildcardBlock = values.every((value) => !isConcreteAlias(value));
            hasHostBlock = true;
            continue;
        }

        if (key === "match") {
            finishBlock();
            aliases = [];
            blockOptions = {};
            isWildcardBlock = false;
            hasHostBlock = true;
            continue;
        }

        if (!hasHostBlock) {
            assignOption(wildcardDefaults, key, values[0]);
        } else if (aliases.length > 0) {
            assignOption(blockOptions, key, values[0]);
        }
    }

    finishBlock();

    return Array.from(targets.values()).map((target) => ({
        ...wildcardDefaults,
        ...target,
    }));
}

export function getUserSshConfigPath() {
    return path.join(os.homedir(), ".ssh", "config");
}

export async function readUserSshTargets(): Promise<SshConfigTarget[]> {
    try {
        const content = await fs.readFile(getUserSshConfigPath(), "utf-8");
        return parseSshConfig(content);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            console.warn("[ssh-config] 读取 SSH 配置失败", error);
        }
        return [];
    }
}
