# Transmit

Transmit 是一个基于 Electron + React + TypeScript 的个人 SSH/SFTP 文件传输桌面应用。

当前仓库只保留桌面前端和 Electron 主进程代码。旧 Python 核心、旧 PySide GUI 和 Python 项目配置已经移除；文件发送由 Electron 主进程中的 SSH/SFTP 传输层提供。

## 产品定位

- 这是个人自用工具，不以公开发布、账号体系或多人协作为当前目标。
- 当前只完成 PC 端，并保持 Windows 与 macOS 两端可用；项目提供两端的本地打包配置，但不建设公开发布流程。
- 手机端与多端配置/历史同步属于后续阶段；桌面端先把传输正确性、目录语义和日常体验打稳。

## 当前功能

- Electron 桌面窗口。
- React + TypeScript 前端界面。
- 远程目标卡片渲染。
- 手动添加、编辑和删除远程目标。
- 按需从 macOS 和 Windows 用户目录下的 OpenSSH 配置导入目标。
- 文件选择区域和文件卡片列表。
- 选择文件后点击在线设备，或拖拽文件到设备并通过 SFTP 发送。
- 拖入文件夹时先汇总确认，再递归加入全部普通文件；选择区按文件夹归组，上传时保留目录结构。
- 选择在线设备、浏览远端目录；文件与文件夹均可勾选，文件夹通过 SFTP 递归下载并保留空目录和层级结构。
- 真实字节进度、实时速度、暂停、继续、取消和结构化失败原因反馈。
- 网络中断后保留 `.part` 断点；应用重启后显示“待恢复”，由用户确认继续，不会在后台自动连接设备。
- 传输提交前默认校验文件大小，也可在队列中启用 SHA-256 全量校验。
- 发送、接收、历史三段式导航，以及可持久化的传输历史。
- 跨页面的底部传输队列；同一文件夹聚合为一项，支持整体进度、组级控制和按需展开文件明细。
- 一体化 SSH 鉴权：选择密钥、确认主机指纹、测试连接和一次性密码授权公钥。
- 统一的应用内确认框和轻提示，不依赖系统原生 `confirm/alert`。
- 可持久化的“万事屋模式”视觉主题；角色图片仅作为本地个人主题素材，不作为公开发行资源。
- 配置、历史和恢复队列采用原子写入并维护备份；损坏副本会保留到恢复目录。
- 本地诊断日志会脱敏记录传输状态和错误，可从历史页直接打开日志目录。
- Electron main 读取本机目标配置文件。

## 开发命令

第一次进入前端目录后安装依赖：

```bash
cd desktop
npm install
```

启动 Electron 开发环境：

```bash
cd desktop
npm run dev
```

开发命令会同时监听 React 和 Electron 主进程代码；修改 `desktop/electron/*.ts` 后会重新编译并自动重启 Electron。

只启动 React/Vite 网页预览：

```bash
cd desktop
npm run dev:web
```

运行完整测试并验证 Electron 应用构建：

```bash
cd desktop
npm run verify
```

运行传输边界的自动化测试：

```bash
cd desktop
npm test
```

生成 Windows x64 解包应用：

```bash
cd desktop
npm run pack:win
```

生成 Windows x64 安装版与便携版：

```bash
cd desktop
npm run dist:win
```

在 macOS 上生成当前架构的解包应用或 DMG/ZIP：

```bash
cd desktop
npm run pack:mac
npm run dist:mac
```

打包产物位于 `desktop/out/`。个人自用包默认不签名，因此 Windows 或 macOS 可能显示系统安全提示。

## 项目结构

```text
desktop/         Electron + React + TypeScript 桌面应用及自动化测试
docs/            学习记录和项目说明
```

重要入口：

```text
desktop/electron/main.ts       Electron 主进程
desktop/electron/preload.ts    preload 桥接层
desktop/src/main.tsx           React 渲染入口
desktop/src/App.tsx            当前主界面
```

## 目标配置

Electron main 使用版本化 JSON 保存设备，配置位于 Electron 的用户数据目录：

```text
Windows: %APPDATA%\Transmit\config.json
macOS:   ~/Library/Application Support/Transmit/config.json
```

示例：

```json
{
  "version": 1,
  "defaultTargetId": "2ab6d5d7-bd8a-40fe-a348-621c132be274",
  "targets": [
    {
      "id": "2ab6d5d7-bd8a-40fe-a348-621c132be274",
      "name": "Transformer",
      "type": "pc",
      "host": "192.0.2.10",
      "port": 22,
      "username": "user",
      "identityFile": "~/.ssh/id_ed25519",
      "hostKeyFingerprint": "SHA256:...",
      "destination": "~/inbox",
      "source": "manual"
    }
  ]
}
```

旧的 `~/.config/transmit/config.json` 会在首次启动时自动迁移，旧文件不会被删除。

完成、失败和取消的传输任务会写入同一用户数据目录下的 `history.json`。历史与当前队列相互独立，最多保留最近 500 条，可在历史页确认后清空。

同一目录还会保存以下运行数据：

```text
transfers.json          未完成任务、稳定目标路径和断点信息
backups/*.bak           配置、历史和恢复队列的最近有效备份
recovery/*.corrupt-*    自动隔离的损坏原文件，便于人工找回
logs/transmit-*.log     已脱敏的本地诊断日志，默认保留 7 天
```

配置和历史写入会先同步临时文件，再原子替换主文件；Windows 文件占用导致的短暂重命名失败会自动退避重试。主文件损坏时优先从备份恢复，主备均不可用时才创建安全的空数据，并保留损坏副本。

## SSH 配置发现

应用只在用户点击“导入 SSH”时读取一次 OpenSSH 配置：

```text
macOS:  ~/.ssh/config
Windows: %USERPROFILE%\.ssh\config
```

导入时会复制 `HostName`、`User`、`Port` 和 `IdentityFile` 等字段到 Transmit JSON。之后设备列表、编辑和删除只操作 Transmit 配置，不再自动读取或修改用户的 SSH 配置文件。带 `*` 或 `?` 的通配 Host 不会作为导入候选项。

## SSH 鉴权

设备面板中的鉴权卡会按需完成以下流程：

1. 读取远端主机指纹，用户确认后保存到设备配置。
2. 自动尝试 SSH agent 和常见默认私钥，也可以手动选择私钥或 `.pub` 公钥。
3. 如果远端尚未授权本机密钥，可输入一次远端密码；Electron main 通过 SFTP 去重写入 `~/.ssh/authorized_keys`，设置安全权限，并立即改用公钥复验。

远端密码只在本次 IPC 调用和 SSH 连接期间存在，不写入 `config.json`，也不记录到日志。配置只保存私钥路径和已确认的主机指纹。主机指纹变化时，鉴权和传输都会停止。

## 架构边界

- React 负责界面、状态和用户交互。
- preload 负责通过 `contextBridge` 暴露安全 API。
- Electron main 负责设备配置、按需 SSH 导入、SSH/SFTP 传输和历史持久化。
- 传输中的文件先写入 `.part` 临时文件，大小或 SHA-256 校验成功后再原子重命名；取消和不可恢复错误会清理临时文件，网络类可恢复错误则保留断点。
- 恢复任务固定复用首次选定的最终路径、临时路径和下载目录布局，并以磁盘或远端实际 `.part` 大小校正进度，避免重复字节和 `(1)` 路径漂移。
- 用户主动移除中断的上传任务时，应用不会为了清理而自动重连远端；对应的隐藏 `.part` 文件可能保留，可在远端确认后手动删除。
- 传输前后都会核对源文件大小与修改时间；源文件在传输期间变化时不会提交混合内容。
- 文件夹扫描由 Electron main 完成，不跟随符号链接；单次最多接受 20,000 个文件，并会汇总提示无法读取的项目。
- 远端文件夹下载会先在 Electron main 中预扫描，再把稳定的文件任务交给 React；下载路径逐段校验并在本机重建，避免目录逃逸。
- 下载同名文件夹时会创建 `folder (1)` 形式的独立副本；文件夹中的空目录也会保留，不与已有目录静默合并。
- 上传目标目录不存在时会尝试逐级创建；上传或下载遇到同名文件时会自动保留带序号的副本，不直接覆盖原文件。

传输层支持设备中配置的 `IdentityFile`、`SSH_AUTH_SOCK` 提供的 SSH agent，并会依次尝试用户目录下的 `id_ed25519`、`id_ecdsa` 和 `id_rsa`。远端密码仅用于安装公钥；当前不提供加密私钥口令输入。

前端组件不要直接执行系统命令。需要本机能力时，优先通过：

```text
React -> preload -> Electron main
```

这条边界接入。
