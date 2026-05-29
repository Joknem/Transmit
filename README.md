# Transmit

Transmit 是一个 Python 远程文件传输工具。当前 MVP 已包含：

- 命令行上传入口。
- PySide6 桌面 GUI 上传入口。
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

## 运行 GUI

```bash
uv run python -m app.main
```

当前 GUI 使用 `PySide6` 实现。

## 运行 CLI

查看目标：

```bash
uv run python main.py --list-targets
```

上传文件：

```bash
uv run python main.py ./example.txt
```

上传目录：

```bash
uv run python main.py -r ./example-dir
```

只打印命令，不执行上传：

```bash
uv run python main.py ./example.txt --dry-run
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
