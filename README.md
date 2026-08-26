# Transmit

Transmit 是一个基于 Electron + React + TypeScript 的个人 SSH/SFTP 文件传输桌面应用。

当前仓库只保留桌面前端和 Electron 主进程代码。旧 Python 核心、旧 PySide GUI 和 Python 项目配置已经移除；文件发送由 Electron 主进程中的 SSH/SFTP 传输层提供。

## 产品定位

- 这是个人自用工具，不以公开发布、账号体系或多人协作为当前目标。
- 当前只完成桌面端，并保持 Windows 与 macOS 两端可用；项目提供两端的本地打包配置，但不建设公开发布流程。
- 手机端与多端配置/历史同步属于后续阶段；桌面端先把传输正确性、目录语义和日常体验打稳。

## 当前版本

当前桌面基线为 `0.3.5`。Windows 已支持生成安装版和便携版；macOS 使用同一套代码与打包配置，需要在 macOS 机器上生成 DMG/ZIP。构建产物只用于个人设备，不提交到 Git。

## 当前功能

- Electron 桌面窗口。
- React + TypeScript 前端界面。
- 远程目标卡片渲染。
- 手动添加、编辑和删除远程目标。
- 按需从 macOS 和 Windows 用户目录下的 OpenSSH 配置导入目标。
- 发送页采用双栏工作台：左侧连续呈现目标设备、文件入口和传输队列，右侧展示真实的最近传输、常用位置和设备概览。
- 文件选择区域和文件卡片列表；“桌面、文档、图片”快捷入口只打开对应系统目录，不向 renderer 暴露任意路径能力。
- 在发送面板按 `Ctrl+V` 或 `Command+V` 可直接粘贴剪贴板图片；应用会生成带时间戳的 PNG 文件并加入当前文件列表，不会自动发送。
- 选择文件后点击在线设备，或拖拽文件到设备并通过 SFTP 发送。
- 拖入文件夹时先汇总确认，再递归加入全部普通文件；选择区按文件夹归组，上传时保留目录结构。
- 选择在线设备、浏览远端目录；文件与文件夹均可勾选，文件夹通过 SFTP 递归下载并保留空目录和层级结构。
- 真实字节进度、实时速度、暂停、继续、取消和结构化失败原因反馈。
- 网络中断后保留 `.part` 断点；应用重启后显示“待恢复”，由用户确认继续，不会在后台自动连接设备。
- 传输提交前默认校验文件大小，也可在队列中启用 SHA-256 全量校验。
- 单批最多同时处理 2 个文件、整个进程最多同时处理 4 个文件；排队、暂停、取消和恢复都遵循同一套受控调度。
- 发送、接收、历史三段式导航，以及可持久化的传输历史。
- 发送页内嵌完整传输队列，接收页和历史页继续显示共享队列；同一文件夹聚合为一项，支持整体进度、组级控制和按需展开文件明细。
- 一体化 SSH 鉴权：选择密钥、确认主机指纹、测试连接和一次性密码授权公钥。
- 支持加密 SSH 私钥；口令只用于解锁当前运行会话，退出后清除，不写入配置、恢复账本、历史或日志。
- 设备面板可以按需检查上传目标目录，并在用户明确点击后递归创建缺失目录；实际传输仍保留幂等创建兜底。
- 统一的应用内确认框和轻提示，不依赖系统原生 `confirm/alert`。
- 一体化无边框桌面窗口与“万事屋”视觉主题；角色图片只作为个人主题素材，不作为公开发行资源。
- 配置、历史和恢复队列采用原子写入并维护备份；损坏副本会保留到恢复目录。
- 本地诊断日志会脱敏记录传输状态和错误，可从历史页直接打开日志目录。

## 首次使用

1. 在发送页手动添加设备，或从本机 OpenSSH 配置导入。
2. 打开设备配置，确认主机指纹并测试密钥鉴权；需要时用一次性远端密码安装公钥。
3. 选择文件、拖入文件夹或粘贴剪贴板图片，然后点击在线设备开始发送。
4. 下载时进入接收页，选择在线设备、远端文件和本机保存目录。

## 开发命令

开发环境需要 Node.js `^20.19.0` 或 `>=22.12.0`。克隆仓库后按锁文件安装依赖：

```bash
cd desktop
npm ci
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

Windows 产物中，`Transmit Setup <version>.exe` 是安装版，`Transmit <version>.exe` 是便携版。macOS 的 DMG 用于常规拖拽安装，ZIP 便于直接解压或留存。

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
desktop/src/components/        发送、接收、历史、鉴权和队列组件
desktop/electron/transfer.ts   SFTP 上传、下载、续传与校验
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
clipboard-images/*.png  粘贴图片的受管源文件缓存，用于断点与重启恢复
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
4. 如果私钥本身经过加密，应用会单独请求“私钥口令”；解锁后本次运行中的发送、接收和恢复可以复用，关闭应用即失效。

远端登录密码与本地私钥口令是两种独立凭据。二者都不会写入 `config.json`、`transfers.json`、历史或日志；私钥口令只以可清理的内存缓冲区保留到本次运行结束。配置只保存私钥路径和已确认的主机指纹。主机指纹变化时，鉴权和传输都会停止。

## 架构边界

- React 负责界面、状态和用户交互。
- preload 负责通过 `contextBridge` 暴露安全 API。
- Electron main 负责设备配置、按需 SSH 导入、SSH/SFTP 传输和历史持久化。
- 文件选择快捷入口只接受 `desktop`、`documents`、`pictures` 三个业务枚举，由 main 映射为系统目录；renderer 不能传入任意默认路径。
- 传输中的文件先写入 `.part` 临时文件，大小或 SHA-256 校验成功后再原子重命名；取消和不可恢复错误会清理临时文件，网络类可恢复错误则保留断点。
- 恢复任务固定复用首次选定的最终路径、临时路径和下载目录布局，并以磁盘或远端实际 `.part` 大小校正进度，避免重复字节和 `(1)` 路径漂移。
- 用户主动移除中断的上传任务时，应用不会为了清理而自动重连远端；对应的隐藏 `.part` 文件可能保留，可在远端确认后手动删除。
- 传输前后都会核对源文件大小与修改时间；源文件在传输期间变化时不会提交混合内容。
- 文件夹扫描由 Electron main 完成，不跟随符号链接；单次最多接受 20,000 个文件，并会汇总提示无法读取的项目。
- 剪贴板图片由 Electron main 读取并写入用户数据目录，renderer 不传输 Base64；缓存文件使用私有权限，仍被恢复账本引用时不会清理，未引用且超过 7 天才会在启动时删除。
- 远端文件夹下载会先在 Electron main 中预扫描，再把稳定的文件任务交给 React；下载路径逐段校验并在本机重建，避免目录逃逸。
- 下载同名文件夹时会创建 `folder (1)` 形式的独立副本；文件夹中的空目录也会保留，不与已有目录静默合并。
- 上传目标目录不存在时会尝试逐级创建；上传或下载遇到同名文件时会自动保留带序号的副本，不直接覆盖原文件。
- 传输调度采用固定上限：每个批次最多 2 个活动文件、整个进程最多 4 个活动文件。路径分配和目录创建仍串行协调，避免并发任务争用同一个名称或目录。

传输层支持设备中配置的 `IdentityFile`、`SSH_AUTH_SOCK` 提供的 SSH agent，并会依次尝试用户目录下的 `id_ed25519`、`id_ecdsa` 和 `id_rsa`。远端密码仅用于安装公钥；加密私钥口令仅用于本机解密密钥，不会发送给远端。

前端组件不要直接执行系统命令。需要本机能力时，优先通过：

```text
React -> preload -> Electron main
```

这条边界接入。

## 相关文档

- `PROJECT_PLAN.md`：当前基线、后续阶段和明确不做的范围。
- `docs/助手文档.md`：协作方式、架构边界和日常验证约定。
- `docs/学习记录.md`：已经理解的关键概念与后续学习方向。
