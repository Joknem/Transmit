import type { Client } from "ssh2";

// Windows OpenSSH uses drive-qualified SFTP paths, even from a Mac client.
// Only recognize the stock per-user and shared configurations. Guessing the
// effect of a custom Match/Include could grant access to other accounts.
const selectTarget = String.raw`
$ssh = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'ssh'
function Get-KeyTarget {
    $groups = & "$env:SystemRoot\System32\whoami.exe" /groups /fo csv /nh
    if ($LASTEXITCODE -ne 0 -or !$groups) { throw 'groups' }
    if (!($groups -match '"S-1-5-32-544"')) { return 'user' }
    $service = [Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services\sshd', 'ImagePath', '')
    if ($service -match '\s+"?-[fo]') { return 'custom' }
    $config = Join-Path $ssh 'sshd_config'
    $rules = @([IO.File]::ReadAllLines($config) | ForEach-Object {
        (($_ -replace '#.*','').Trim() -replace '\s+',' ').Replace('\','/')
    } | Where-Object { $_ -match '^(Match|Include|AuthorizedKeysFile)\b' })
    if ($rules[0] -eq 'AuthorizedKeysFile .ssh/authorized_keys') {
        $rules = @($rules | Select-Object -Skip 1)
    }
    if (!$rules.Count) { return 'user' }
    if ($rules.Count -ne 2 -or $rules[0] -ne 'Match Group administrators' -or
        $rules[1] -ne 'AuthorizedKeysFile __PROGRAMDATA__/ssh/administrators_authorized_keys') {
        return 'custom'
    }
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { return 'denied' }
    return 'admin'
}
$target = Get-KeyTarget
`;

// The DACL is applied at creation only. Lock the file while checking existing
// permissions and appending, and never truncate or chmod a shared keys file.
const appendKey = String.raw`
if ($target -ne 'admin') { return 'changed' }
$file = Join-Path $ssh 'administrators_authorized_keys'
$link = [IO.FileAttributes]::ReparsePoint
if (([IO.File]::GetAttributes($ssh) -band $link) -or
    ([IO.File]::Exists($file) -and ([IO.File]::GetAttributes($file) -band $link))) { return 'unsafe' }
$acl = [Security.AccessControl.FileSecurity]::new()
$acl.SetSecurityDescriptorSddlForm('D:P(A;;FA;;;SY)(A;;FA;;;BA)')
$rights = [Security.AccessControl.FileSystemRights]::Read -bor [Security.AccessControl.FileSystemRights]::Write
$stream = [IO.FileStream]::new($file, 'OpenOrCreate', $rights, 'None', 4096, 'None', $acl)
try {
    $access = $stream.GetAccessControl()
    $sid = [Security.Principal.SecurityIdentifier]
    $trusted = @('S-1-5-18','S-1-5-32-544')
    $owner = $access.GetOwner($sid).Value
    if ($owner -notin $trusted -and $owner -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { return 'unsafe' }
    $systemFull = $false
    foreach ($rule in $access.GetAccessRules($true,$true,$sid)) {
        if ($rule.IdentityReference.Value -notin $trusted -or $rule.AccessControlType -ne 'Allow') { return 'unsafe' }
        if ($rule.IdentityReference.Value -eq 'S-1-5-18' -and $rule.FileSystemRights -eq 'FullControl') { $systemFull = $true }
    }
    if (!$systemFull) { return 'unsafe' }
    if ($stream.Length -gt 1MB) { return 'large' }
    $data = [IO.BinaryReader]::new($stream).ReadBytes([int]$stream.Length)
    $text = [Text.Encoding]::UTF8.GetString($data).TrimStart([char]0xfeff)
    if ($text.Contains([char]0)) { return 'encoding' }
    $pattern = '(?:^|\s)' + [regex]::Escape($key.Split(' ')[1]) + '(?:\s|$)'
    foreach ($line in $text -split '\n') {
        if ($line -notmatch '^\s*#' -and $line -cmatch $pattern) { return 'present' }
    }
    $lf = [char]10
    if ($data.Length -and $data[-1] -ne 10) { $key = "$lf$key" }
    $bytes = [Text.Encoding]::ASCII.GetBytes("$key$lf")
    $stream.Write($bytes,0,$bytes.Length)
    $stream.Flush()
    return 'added'
} finally {
    $stream.Dispose()
}
`;

const messages: Record<string, string> = {
    custom: "远端使用自定义 OpenSSH 配置，请核对 AuthorizedKeysFile 并手动授权",
    denied: "远端 SSH 会话没有管理员写入权限，请在远端以管理员身份添加公钥",
    changed: "远端管理员配置或权限已变化，请重新验证",
    unsafe: "远端管理员授权文件或权限不安全，请检查文件和 SYSTEM、Administrators 的访问权限",
    large: "远端 administrators_authorized_keys 超过 1 MB，已停止追加",
    encoding: "远端管理员授权文件编码异常，请检查是否为 UTF-8",
};

function runWindowsScript(client: Client, action: string): Promise<string> {
    // Send a single ASCII block over stdin. No user input in the shell command,
    // no password or private key in the script, and no remote output in errors.
    const script = [
        "& {",
        "$ErrorActionPreference = 'Stop'",
        "try {",
        selectTarget,
        action,
        "} catch [UnauthorizedAccessException] { 'denied' } catch { 'failed' }",
        "}",
    ].join("\n").replace(/\r?\n+/g, "\r\n");
    const command = "powershell.exe -NoLogo -NoProfile -NonInteractive -Command -";
    const failure = new Error(
        "无法确认 Windows 授权结果，请检查远端 PowerShell、SSH 命令执行权限和管理员公钥文件",
    );
    let timer: ReturnType<typeof setTimeout>;
    let finished = false;
    return new Promise<string>((resolve, reject) => {
        timer = setTimeout(() => reject(failure), 15_000);
        client.exec(command, (error, channel) => {
            if (error) {
                reject(failure);
                return;
            }
            if (finished) {
                channel.close();
                return;
            }
            let output = "";
            channel.on("data", (chunk: Buffer) => {
                if (output.length < 256) output += chunk.toString("utf8");
            });
            channel.stderr.resume();
            channel.once("error", () => reject(failure));
            channel.once("close", (code: number) => {
                const result = output.trim();
                if (code !== 0 || !/^(user|admin|present|added)$/.test(result)) {
                    reject(Object.hasOwn(messages, result)
                        ? new Error(messages[result]) : failure);
                } else {
                    resolve(result);
                }
            });
            channel.end(script + "\r\n\r\n");
        });
    }).finally(() => {
        finished = true;
        clearTimeout(timer);
    });
}

export async function usesWindowsAdminKeys(client: Client, remoteHome: string) {
    if (!/^\/?[a-z]:[\\/]/i.test(remoteHome)) return false;
    const target = await runWindowsScript(client, "return $target");
    if (target === "user") return false;
    if (target === "admin") return true;
    throw new Error("无法确认远端 Windows 公钥路径，已停止自动授权");
}

export async function installWindowsAdminKey(client: Client, key: string) {
    if (!/^[a-zA-Z0-9@._+-]+ [A-Za-z0-9+/]+=*$/.test(key)) {
        throw new Error("公钥格式无效");
    }
    const result = await runWindowsScript(client, `$key = '${key}'\n${appendKey}`);
    if (result !== "added" && result !== "present") {
        throw new Error("未能确认管理员公钥已写入");
    }
}
