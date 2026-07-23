# Transmit

Transmit 是一个基于 Electron + React + TypeScript 的局域网文件传输桌面应用原型。

当前仓库只保留桌面前端和 Electron 主进程代码。旧 Python 核心、旧 PySide GUI 和 Python 项目配置已经移除；文件发送由 Electron 主进程中的 SSH/SFTP 传输层提供。

## 当前功能

- Electron 桌面窗口。
- React + TypeScript 前端界面。
- 远程目标卡片渲染。
- 手动添加、编辑和删除远程目标。
- 按需从 macOS 和 Windows 用户目录下的 OpenSSH 配置导入目标。
- 文件选择区域和文件卡片列表。
- 选择文件后点击在线设备，或拖拽文件到设备并通过 SFTP 发送。
- 拖入文件夹时先汇总确认，再递归加入全部普通文件；选择区按文件夹归组，上传时保留目录结构。
- 选择在线设备、浏览远端目录并通过 SFTP 下载到本机。
- 真实字节进度、实时速度、暂停、继续、取消和失败原因反馈。
- 发送、接收、历史三段式导航，以及可持久化的传输历史。
- 跨页面的底部传输队列，可折叠查看上传和下载任务。
- 一体化 SSH 鉴权：选择密钥、确认主机指纹、测试连接和一次性密码授权公钥。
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

验证 Electron 应用构建：

```bash
cd desktop
npm run build
```

## 项目结构

```text
desktop/         Electron + React + TypeScript 桌面应用
docs/            学习记录和项目说明
tests/           预留测试目录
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
      "host": "10.17.25.102",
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
- 传输中的文件先写入远端临时文件，成功后再重命名；取消或失败时会清理未完成文件。
- 文件夹扫描由 Electron main 完成，不跟随符号链接；单次最多接受 20,000 个文件，并会汇总提示无法读取的项目。
- 上传目标目录不存在时会尝试逐级创建；上传或下载遇到同名文件时会自动保留带序号的副本，不直接覆盖原文件。

传输层支持设备中配置的 `IdentityFile`、`SSH_AUTH_SOCK` 提供的 SSH agent，并会依次尝试用户目录下的 `id_ed25519`、`id_ecdsa` 和 `id_rsa`。远端密码仅用于安装公钥；当前不提供加密私钥口令输入。

前端组件不要直接执行系统命令。需要本机能力时，优先通过：

```text
React -> preload -> Electron main
```

这条边界接入。
