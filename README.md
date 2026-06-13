# Transmit

Transmit 是一个 Python 远程文件传输工具。当前 MVP 已包含：

- 命令行上传入口。
- PySide6 桌面 GUI 上传入口。
- Electron + React 桌面界面原型。
- 自动读取 `~/.ssh/config` 里的 SSH Host。
- 站点配置读取和覆盖。
- 本地文件/目录选择。
- SSH + `rsync` / `scp` 上传。
- 后台传输队列。
- 传输日志、状态徽标和队列进度条。

## 环境管理

项目使用 `uv` 管理 Python 版本、虚拟环境和依赖。

项目默认 Python 版本写在 `.python-version` 中，当前为 Python 3.12。

安装依赖：

```bash
uv sync
```

## 运行旧 PySide6 GUI

```bash
uv run python main.py
```

旧 GUI 使用 `PySide6` 实现，代码位于 `legacy_pyqt/`。

## 运行 Electron 原型

```bash
cd desktop
npm run dev
```

如果是第一次拉取项目，需要先安装前端依赖：

```bash
cd desktop
npm install
```

当前 Electron 原型是静态界面，代码位于 `desktop/`，还没有接入 Python 传输核心。

## 运行 CLI

查看目标：

```bash
uv run python main.py targets
```

上传文件：

```bash
uv run python main.py upload ./example.txt
```

上传目录：

```bash
uv run python main.py upload -r ./example-dir
```

只打印命令，不执行上传：

```bash
uv run python main.py upload ./example.txt --dry-run
```

为了兼容早期用法，`uv run python main.py --list-targets` 和
`uv run python main.py ./example.txt` 仍然可用。

## 项目结构

```text
transmit_core/   Python 功能核心：模型、配置、协议、传输服务和 CLI 辅助逻辑
desktop/         Electron + React 桌面界面原型
legacy_pyqt/     旧 PySide6 GUI，暂时保留作为可运行版本和参考
main.py          根入口，负责分发 GUI / targets / upload 命令
tests/           Python 测试目录
docs/            文档目录
```

## 配置目标

程序会先读取本机 SSH 配置：

```text
~/.ssh/config
```

普通 `Host` 条目会自动出现在 GUI 的站点下拉框和 CLI 的目标列表中。自动发现时会保留 SSH 别名作为连接目标，因此 `IdentityFile`、`User`、`HostName`、`Ciphers`、`Compression` 等 OpenSSH 配置仍由 `ssh`、`scp`、`rsync` 自己处理。

会跳过 `Host *`、`Host *.example.com`、`Host !xxx` 这类通配或排除模式。

默认配置文件路径：

```text
~/.config/transmit/config.json
```

示例：

```json
{
  "default_target": "relay",
  "targets": {
    "relay": {
      "host": "user@example.com",
      "port": 22,
      "dest": "~/inbox"
    }
  }
}
```

`~/.config/transmit/config.json` 中的同名目标会覆盖 `~/.ssh/config` 自动发现的目标。`dest` 是 Transmit 自己使用的远程上传目录，SSH config 中没有这个字段，所以自动发现的目标默认使用 `TRANSMIT_DEST` 或 `~/inbox`。

如果没有配置文件，程序会使用环境变量或内置默认值：

- `TRANSMIT_HOST`
- `TRANSMIT_PORT`
- `TRANSMIT_DEST`

## MVP 范围

当前 MVP 支持上传，不支持下载、远程目录浏览、站点编辑保存、密码管理和 SFTP 图形化浏览。

下一阶段优先事项：

1. 增加 SFTP 协议适配器。
2. 增加远程目录浏览。
3. 增加下载任务。
4. 增加站点管理器。
5. 接入系统安全凭据存储。
