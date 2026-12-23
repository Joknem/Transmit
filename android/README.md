# 万事屋快传 Android 0.8.0

支持 Android 10 及以上。应用使用 Kotlin、Jetpack Compose 和 ZXing，复用桌面端 0.7.0 的 HTTPS 中转服务。手机可以使用移动流量。

## 首次使用

1. 在手机浏览器「接收」下载签名 APK，打开文件安装。安装成功后可在网页确认领取。
2. 在电脑「互传 → ＋ → 手机快传 → 云端」点「绑定其他手机」或「生成绑定二维码」。在应用内点「扫码绑定」，允许相机权限。核对两端的六位码，在电脑点「允许绑定」。
3. 从微信文件菜单选「用其他应用打开 → 万事屋快传」，或在相册、文件管理器中分享一个或多个文件。如果微信未提供系统打开菜单，可先保存到本机，再用应用内「选择文件」。分享纯文本会生成一个 txt 文件。
4. 导入完成前保持应用在前台。检查待发送列表和目标电脑，再点击发送。允许通知后可在通知栏查看进度或停止传输。应用记住上次选择的电脑。中断后重新发送可从云端已有分片继续。
5. 从电脑发送时，按应用「接收」页的四位标识选择手机。浏览器和应用有独立的收件箱，可同时保留。应用中点「保存并领取」，校验成功后自动确认领取，文件保存到「下载 / 万事屋」。

## 文件和绑定

- 仅导入系统授予读取权限的 content URI 和分享文本。单次最多 100 个文件，单文件最多 2 GB。待发送副本占用应用私有空间，发送成功或手动移除后清理。
- 绑定凭据由 Android Keystore 保护。应用只连接桌面端生成的 HTTPS IPv4 绑定链接。若手机丢失，请在电脑上解绑。
- 中转服务器可读取文件。未领取文件最多暂存 24 小时。手机领取前验证大小和 SHA-256。手机向电脑投递后以「电脑已领取」为准。

## Windows 构建和签名

使用 JDK 17、Android SDK Platform 35、Build Tools 35.0.0 和 Gradle 8.11.1。在仓库根目录运行以下 PowerShell 命令。本机工具安装在用户目录，也可以替换为其他 SDK 和 JDK 路径。

```powershell
$base = Join-Path $env:LOCALAPPDATA 'TransmitAndroid'
$env:JAVA_HOME = Join-Path $base 'jdk'
$env:ANDROID_HOME = Join-Path $base 'sdk'
Set-Location android
.\gradlew.bat testReleaseUnitTest lintRelease assembleRelease
if ($LASTEXITCODE) { throw 'Build failed' }
.\sign-release.ps1
```

签名脚本在 `out/` 生成安装包并验证签名。首次运行生成发布密钥，后续复用。保留 `%LOCALAPPDATA%\TransmitAndroid\signing`，密码受 Windows DPAPI 保护。迁移电脑或重装系统前应在当前用户下安全备份签名密钥和可恢复的密码。换签名将无法直接覆盖升级。不要将签名文件、密码、APK 或本机路径配置提交到 Git。
