import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ssh2 from "ssh2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authorizeSshKey, fingerprintHostKey } from "../electron/ssh-auth.js";
import { installWindowsAdminKey, usesWindowsAdminKeys } from "../electron/windows-ssh-keys.js";

const host = ssh2.utils.generateKeyPairSync("ed25519");
const user = ssh2.utils.generateKeyPairSync("ed25519");
const publicKey = user.public.split(/\s+/).slice(0, 2).join(" ");
const userKey = ssh2.utils.parseKey(user.private);
if (userKey instanceof Error) throw userKey;

let root: string;
beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "transmit-admin-keys-"));
});
afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
});

describe("Windows administrator authorization over SSH", () => {
    it("checks the host, asks before granting shared access, and verifies the selected key on a new connection", async () => {
        const scripts: string[] = [];
        const commands: string[] = [];
        const logins: string[] = [];
        const clients = new Set<ssh2.Connection>();
        let installed = false;
        let probe = "admin";
        let write = "added";
        const server = new ssh2.Server({ hostKeys: [host.private] }, (client) => {
            clients.add(client);
            client.on("error", () => {}).on("close", () => clients.delete(client));
            client.on("authentication", (auth) => {
                if (auth.method === "password" && auth.password === "test-password") {
                    logins.push(auth.method);
                    return auth.accept();
                }
                if (auth.method === "publickey" && installed &&
                    auth.key.data.equals(userKey.getPublicSSH())) {
                    if (!auth.signature) return auth.accept();
                    if (userKey.verify(auth.blob!, auth.signature) === true) {
                        logins.push(auth.method);
                        return auth.accept();
                    }
                }
                auth.reject();
            });
            client.on("ready", () => client.on("session", (accept) => {
                const session = accept();
                session.on("sftp", (acceptSftp) => {
                    const sftp = acceptSftp();
                    sftp.on("REALPATH", (id) => {
                        sftp.name(id, [{
                            filename: "/C:/Users/test",
                            longname: "",
                            attrs: { mode: 0o40700, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 },
                        }]);
                    });
                });
                session.on("exec", (acceptExec, _reject, info) => {
                    const channel = acceptExec();
                    commands.push(info.command);
                    let script = "";
                    channel.on("data", (data: Buffer) => { script += data; });
                    channel.on("end", () => {
                        scripts.push(script);
                        const isWrite = script.includes(publicKey);
                        if (isWrite && write === "added") installed = true;
                        channel.exit(0);
                        channel.end((isWrite ? write : probe) + "\r\n");
                    });
                });
            }));
        });

        try {
            const identityFile = path.join(root, "identity");
            await fs.writeFile(identityFile, user.private, { mode: 0o600 });
            await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
            const address = server.address();
            if (!address || typeof address === "string") throw new Error("缺少测试端口");
            const request = {
                host: "127.0.0.1",
                port: address.port,
                username: "tester",
                password: "test-password",
                identityFile,
                hostKeyFingerprint: fingerprintHostKey(Buffer.from(host.public.split(" ")[1], "base64")),
            };
            const approve = vi.fn(async () => true);
            expect(await authorizeSshKey({ ...request, hostKeyFingerprint: "SHA256:other" }, approve))
                .toMatchObject({ status: "host-mismatch" });
            expect(logins).toEqual([]);
            expect(scripts).toEqual([]);

            expect((await authorizeSshKey(request, async () => false)).message).toContain("已取消");
            expect(scripts).toHaveLength(1);
            expect(installed).toBe(false);

            probe = "denied";
            expect((await authorizeSshKey(request, approve)).message).toContain("管理员写入权限");
            expect(approve).not.toHaveBeenCalled();
            expect(scripts).toHaveLength(2);

            probe = "admin";
            write = "unsafe";
            expect((await authorizeSshKey(request, approve)).message).toContain("不安全");
            expect(installed).toBe(false);

            write = "present";
            expect((await authorizeSshKey(request, approve)).message).toContain("复验失败");

            write = "added";
            expect(await authorizeSshKey(request, approve)).toMatchObject({
                ok: true, status: "connected", identity: { identityFile },
            });
            expect(logins.slice(-2)).toEqual(["password", "publickey"]);
            expect(approve).toHaveBeenLastCalledWith(expect.objectContaining({
                fingerprint: fingerprintHostKey(userKey.getPublicSSH()),
            }));
            expect(new Set(commands).size).toBe(1);
            expect(commands[0]).not.toContain(publicKey);
            expect(scripts.join("")).not.toContain(request.password);
            expect(scripts.join("")).not.toContain("PRIVATE KEY");
        } finally {
            for (const client of clients) client.end();
            server.close();
        }
    }, 20_000);

    it("never invokes PowerShell on Unix and rejects malformed keys before executing anything", async () => {
        const client = { exec: vi.fn() } as unknown as ssh2.Client;
        expect(await usesWindowsAdminKeys(client, "/Users/test")).toBe(false);
        expect(await usesWindowsAdminKeys(client, "/home/test")).toBe(false);
        await expect(installWindowsAdminKey(client, "ssh-ed25519 AQID'\nexit")).rejects.toThrow("格式");
        expect(client.exec).not.toHaveBeenCalled();
    });
});

// Run the shipped script in Windows PowerShell. Redirect all I/O to an isolated
// directory and stand in for the admin group with the test user's SID.
it.skipIf(process.platform !== "win32")("uses the effective group, preserves existing entries and enforces the file ACL", async () => {
    const dir = path.join(root, "ssh");
    const config = path.join(dir, "sshd_config");
    const file = path.join(dir, "administrators_authorized_keys");
    await fs.mkdir(dir);
    // Git Bash also ships a whoami.exe, without the Windows SID options.
    const whoami = path.join(process.env.SystemRoot!, "System32", "whoami.exe");
    const sid = spawnSync(whoami, ["/user", "/fo", "csv", "/nh"], {
        encoding: "utf8", windowsHide: true,
    }).stdout.match(/S-1-[\d-]+/)![0];
    let group = "S-1-5-32-544";
    const client = {
        exec(command: string, callback: (error: null, channel: unknown) => void) {
            const channel = Object.assign(new EventEmitter(), { stderr: { resume() {} }, end: (_: string) => {} });
            channel.end = (input: string) => {
                const script = input
                    .replace("([Environment]::GetFolderPath('CommonApplicationData'))", "$env:TestRoot")
                    .replace(/^    \$service = .*/m, "    $service = 'sshd.exe'")
                    .replace(/^    \$groups = .*/m, `    $groups = '"${group}"'; $LASTEXITCODE = 0`)
                    .replace(/^    if \(!\$principal.IsInRole.*/m, "")
                    .replace(";;;BA)", `;;;${sid})`)
                    .replace(",'S-1-5-32-544')", `,'${sid}')`);
                expect(script).toContain("$ssh = Join-Path $env:TestRoot ");
                expect(script).not.toMatch(/CommonApplicationData|ProgramData\\/i);
                const [exe, ...args] = command.split(" ");
                const result = spawnSync(exe, args, {
                    input: script,
                    env: { ...process.env, TestRoot: root },
                    windowsHide: true,
                    timeout: 8_000,
                });
                channel.emit("data", result.stdout);
                channel.emit("close", result.status);
            };
            callback(null, channel);
        },
    } as unknown as ssh2.Client;
    const home = "D:\\Users\\test";
    const standard = "AuthorizedKeysFile .ssh/authorized_keys\r\n";
    const shared = standard + "Match Group administrators\r\n  AuthorizedKeysFile __PROGRAMDATA__/ssh/administrators_authorized_keys\r\n";
    await fs.writeFile(config, standard);
    expect(await usesWindowsAdminKeys(client, home)).toBe(false);
    await fs.writeFile(config, "Include unusual.conf\n" + shared);
    await expect(usesWindowsAdminKeys(client, home)).rejects.toThrow("自定义");
    await fs.writeFile(config, shared);
    group = "S-1-5-32-545";
    expect(await usesWindowsAdminKeys(client, home)).toBe(false);
    group = "S-1-5-32-544";
    expect(await usesWindowsAdminKeys(client, home)).toBe(true);
    await installWindowsAdminKey(client, publicKey);
    expect(await fs.readFile(file, "utf8")).toBe(publicKey + "\n");
    const existing = "# existing access\r\n" + host.public.trim() + " Mac";
    await fs.writeFile(file, existing);
    await installWindowsAdminKey(client, publicKey);
    await installWindowsAdminKey(client, publicKey);
    expect(await fs.readFile(file, "utf8")).toBe(existing + "\n" + publicKey + "\n");
    const restricted = `from="127.0.0.1" ${publicKey} restricted\r\n`;
    await fs.writeFile(file, restricted);
    await installWindowsAdminKey(client, publicKey);
    expect(await fs.readFile(file, "utf8")).toBe(restricted);
    await fs.unlink(file);
    await fs.writeFile(file, existing);
    await expect(installWindowsAdminKey(client, publicKey)).rejects.toThrow("不安全");
    expect(await fs.readFile(file, "utf8")).toBe(existing);
}, 25_000);
