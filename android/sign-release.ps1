param([string]$KeyDirectory = (Join-Path $env:LOCALAPPDATA 'TransmitAndroid\signing'))

$ErrorActionPreference = 'Stop'
$tools = Join-Path $env:ANDROID_HOME 'build-tools\35.0.0'
$signer = Join-Path $tools 'apksigner.bat'
$unsigned = Join-Path $PSScriptRoot 'app\build\outputs\apk\release\app-release-unsigned.apk'
if (!(Test-Path -LiteralPath $unsigned)) { throw 'Run assembleRelease first.' }
$version = (Select-String -LiteralPath (Join-Path $PSScriptRoot 'app\build.gradle') -Pattern 'versionName "([0-9.]+)"').Matches[0].Groups[1].Value
$dest = Join-Path $PSScriptRoot 'out'
New-Item -ItemType Directory -Force -Path $dest,$KeyDirectory | Out-Null
$apk = Join-Path $dest "Transmit-$version.apk"
$key = Join-Path $KeyDirectory 'transmit.p12'
$protected = Join-Path $KeyDirectory 'password.dpapi'
if ((Test-Path -LiteralPath $key) -ne (Test-Path -LiteralPath $protected)) {
    throw 'Missing signing file. Restore the existing signing pair before continuing.'
}
try {
    if (!(Test-Path -LiteralPath $key)) {
        $bytes = New-Object byte[] 36
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $env:TRANSMIT_SIGN_PASS = [Convert]::ToBase64String($bytes)
        ConvertTo-SecureString -String $env:TRANSMIT_SIGN_PASS -AsPlainText -Force |
            ConvertFrom-SecureString | Set-Content -LiteralPath $protected -Encoding ascii
        & (Join-Path $env:JAVA_HOME 'bin\keytool.exe') -genkeypair -storetype PKCS12 -alias transmit -keyalg RSA -keysize 3072 -validity 10000 -keystore $key -storepass:env TRANSMIT_SIGN_PASS -dname "CN=Transmit Android"
        if ($LASTEXITCODE) { throw 'Key generation failed' }
    } else {
        $secure = Get-Content -LiteralPath $protected | ConvertTo-SecureString
        $env:TRANSMIT_SIGN_PASS = [Net.NetworkCredential]::new('', $secure).Password
    }
    & $signer sign --ks $key --ks-key-alias transmit --ks-pass env:TRANSMIT_SIGN_PASS --v4-signing-enabled false --out $apk $unsigned
    if ($LASTEXITCODE) { throw 'Signing failed' }
} finally { Remove-Item Env:TRANSMIT_SIGN_PASS -ErrorAction SilentlyContinue }
& $signer verify --verbose --print-certs $apk
if ($LASTEXITCODE) { throw 'Signature verification failed' }
Get-FileHash -LiteralPath $apk
