# Transmit 项目规划

## 1. 项目目标

Transmit 的目标是从当前命令行文件传输工具，演进为一个跨平台桌面远程文件传输软件。

目标平台：

- macOS
- Windows
- Ubuntu / 常见 Linux 桌面发行版

核心目标：

- 保留 Python 作为核心实现语言，优先复用现有传输逻辑。
- 将传输核心与 GUI 解耦，后续可以同时支持 CLI、PySide6 桌面界面，甚至 Electron/Tauri 外壳。
- 支持本地文件选择、远程目录浏览、上传、下载、传输队列、进度展示、失败重试和站点管理。
- 后续逐步支持 SFTP、FTP、FTPS 等协议。

## 2. 当前状态

当前项目已有 `main.py`，主要能力是：

- 自动读取 `~/.ssh/config` 中的普通 Host 条目。
- 读取 `~/.config/transmit/config.json` 中的目标配置，并允许同名覆盖。
- 通过 SSH 创建远程目录。
- 使用 `rsync` 或 `scp` 上传文件或目录。
- 支持重试、dry-run、目标列表、命令行参数覆盖配置。

这部分逻辑已经整理到 `transmit_core/`，作为 CLI 和桌面界面共同复用的 Python 功能核心。

## 3. 技术路线

### 3.1 推荐路线

当前阶段采用：

- 核心语言：Python
- 主要 GUI 原型：Electron + React
- 旧 GUI：PySide6 / Qt，暂时保留在 `legacy_pyqt/` 作为可运行版本和参考
- 打包：Electron Builder / PyInstaller / Nuitka 组合方案后续验证
- 密码管理：keyring，后续接入系统钥匙串 / 凭据管理器

### 3.2 设计原则

- `transmit_core/core`、`transmit_core/protocols`、`transmit_core/services` 不依赖 PySide6 或 Electron。
- GUI 只负责展示和交互，不直接调用 `ftplib`、`paramiko`、`subprocess` 等底层传输实现。
- 所有协议都通过统一接口暴露给业务层。
- 传输任务通过队列统一调度，便于暂停、取消、重试和并发控制。
- 敏感信息不明文写入普通配置文件。

## 4. 目录结构

```text
transmit/
  main.py
  PROJECT_PLAN.md
  pyproject.toml
  uv.lock

  transmit_core/
    __init__.py
    cli.py
    core/
      __init__.py
      models.py
      events.py
      errors.py
    protocols/
      __init__.py
      base.py
      ssh_client.py
      sftp_client.py
      ftp_client.py
      ftps_client.py
    services/
      __init__.py
      connection_service.py
      file_service.py
      transfer_service.py
      queue_service.py
      site_service.py
    storage/
      __init__.py
      settings_store.py
      site_store.py
      history_store.py
      secret_store.py
    utils/
      __init__.py
      paths.py
      logging.py
      platform.py

  desktop/
    package.json
    electron/
    src/

  legacy_pyqt/
    app/
    gui/

  docs/
  tests/
```

目前 Python 功能核心已经整理到 `transmit_core/`，Electron 原型放在 `desktop/`，旧 PySide6 GUI 暂存于 `legacy_pyqt/`。

## 5. 模块职责

### 5.1 启动层

应用启动层。

职责：

- 初始化日志、配置、主题和依赖。
- 启动 CLI、旧 PySide6 GUI 或 Electron 界面。
- 处理应用级异常。

规划文件：

- `main.py`：根入口，负责命令分发。
- `transmit_core/cli.py`：CLI 上传和目标列表逻辑。
- `desktop/electron/main.ts`：Electron 应用入口。
- `legacy_pyqt/app/main.py`：旧 PySide6 GUI 入口。

### 5.2 `core`

纯核心领域层，不依赖 GUI 和具体协议库。

职责：

- 定义数据模型。
- 定义统一错误类型。
- 定义事件和进度回调结构。

规划模型：

- `ConnectionProfile`：站点连接信息。
- `RemoteFileInfo`：远程文件/目录信息。
- `LocalFileInfo`：本地文件/目录信息。
- `TransferTask`：上传或下载任务。
- `TransferProgress`：进度、速度、剩余时间。
- `TransferStatus`：等待、运行、暂停、完成、失败、取消。

### 5.3 `protocols`

协议适配层，负责直接和远程服务器通信。

职责：

- 定义统一远程客户端接口。
- 实现不同协议的连接、目录列表、上传、下载、删除、重命名等操作。
- 屏蔽 FTP、SFTP、FTPS、SSH/rsync/scp 的实现差异。

规划接口：

```python
class RemoteClient:
    def connect(self) -> None: ...
    def disconnect(self) -> None: ...
    def listdir(self, path: str) -> list: ...
    def mkdir(self, path: str) -> None: ...
    def delete(self, path: str) -> None: ...
    def rename(self, old_path: str, new_path: str) -> None: ...
    def upload(self, local_path: str, remote_path: str, progress=None) -> None: ...
    def download(self, remote_path: str, local_path: str, progress=None) -> None: ...
```

协议优先级：

1. 保留现有 SSH + rsync/scp 能力。
2. 优先支持 SFTP，因为它比传统 FTP 更安全，也更符合远程文件管理场景。
3. 再支持 FTP 和 FTPS，兼容传统服务器。

### 5.4 `services`

业务服务层。GUI 和 CLI 都应该调用这一层。

职责：

- `connection_service.py`：连接、断开、测试连接、重连。
- `file_service.py`：本地/远程目录读取、文件删除、重命名、新建目录。
- `transfer_service.py`：单个上传/下载任务执行、进度计算、错误处理。
- `queue_service.py`：传输队列、并发控制、暂停、继续、取消、失败重试。
- `site_service.py`：SSH config 自动发现、站点配置管理、最近连接记录、默认站点。

### 5.5 `storage`

持久化层。

职责：

- `settings_store.py`：窗口大小、主题、默认下载目录、并发数等普通设置。
- `site_store.py`：站点配置，不保存明文密码。
- `history_store.py`：传输历史和最近路径。
- `secret_store.py`：密码、密钥口令等敏感信息。

敏感信息策略：

- macOS：Keychain
- Windows：Credential Manager
- Linux：Secret Service / libsecret
- Python 层可以优先使用 `keyring` 统一封装。

### 5.6 `gui`

桌面界面层。

职责：

- 展示本地文件树。
- 展示远程文件树。
- 提供连接栏、站点管理、传输队列、日志面板。
- 将用户操作转换为服务层调用。
- 接收核心事件并刷新界面。

规划界面：

- 顶部：快速连接栏，包含协议、主机、端口、用户名、连接按钮。
- 中间左侧：本地文件浏览器。
- 中间右侧：远程文件浏览器。
- 底部：传输队列、进度、速度、状态、错误信息。
- 弹窗：站点管理、覆盖确认、错误详情、偏好设置。

### 5.7 `utils`

通用工具层。

职责：

- 跨平台路径处理。
- 日志格式化。
- 平台检测。
- 文件大小、速度、时间格式化。

## 6. 调用链设计

典型上传流程：

```text
用户在 GUI 中选择本地文件并点击上传
  -> desktop/src 通过 Electron IPC 发起请求
  -> transmit_core/cli 或后续本地服务创建上传任务
  -> transmit_core/services/queue_service 添加 TransferTask
  -> transmit_core/services/transfer_service 执行任务
  -> transmit_core/protocols/*_client 调用具体协议上传
  -> JSON 事件或核心事件返回给 Electron
  -> desktop/src 更新传输队列和进度条
```

典型远程目录浏览流程：

```text
用户双击远程目录
  -> desktop/src 通过 Electron IPC 请求目录
  -> transmit_core/services/file_service.listdir_remote(path)
  -> transmit_core/services/connection_service 提供当前 RemoteClient
  -> transmit_core/protocols/*_client.listdir(path)
  -> 返回 RemoteFileInfo 列表
  -> desktop/src 刷新远程文件面板
```

## 7. 功能路线图

### 7.1 MVP 阶段

目标：先做出可用的跨平台桌面版本。

- PySide6 主窗口。
- Electron + React 静态界面原型。
- 本地文件和目录选择。
- SSH/rsync/scp 上传能力迁移到服务层。
- 远程目标配置读取。
- SSH config 自动发现。
- 上传进度展示。
- 基础传输队列。
- 错误提示和日志面板。
- 统一浅色主题、状态徽标和队列进度条。

当前 MVP 已完成基础 PySide6 版本，并新增 Electron + React 静态界面原型。项目已使用 `uv` 管理 Python 依赖，核心层不依赖 GUI 框架，后续优先让 Electron 调用 `transmit_core/`。

### 7.2 1.0 阶段

目标：具备完整远程文件管理体验。

- SFTP 连接。
- 远程目录浏览。
- 上传和下载。
- 文件删除、重命名、新建目录。
- 站点管理器。
- 保存常用连接。
- 密码或密钥口令接入系统安全存储。
- 传输队列支持取消、重试、并发数量设置。
- Windows、macOS、Ubuntu 安装包。

### 7.3 后续增强

- FTP / FTPS 支持。
- 拖拽上传和下载。
- 断点续传。
- 文件覆盖策略：覆盖、跳过、重命名、只覆盖较旧文件。
- 目录同步。
- 传输历史搜索。
- 主题切换。
- 自动更新。
- 国际化。

## 8. 打包与发布规划

候选工具：

- Electron Builder：用于 Electron 桌面壳和前端资源。
- PyInstaller：上手快，适合早期。
- Nuitka：编译质量更高，但配置成本更高。
- Briefcase：适合 Python 桌面应用发布，但生态和控制力需要验证。

目标产物：

- macOS：`.app` / `.dmg`
- Windows：`.exe` / 安装包
- Ubuntu：AppImage / `.deb`

发布前检查：

- 不把密码写入配置文件。
- 不把本机绝对路径写死。
- 不把测试文件、临时文件、缓存文件提交到项目。
- 分别在 macOS、Windows、Ubuntu 上验证连接、上传、下载、取消和失败重试。

## 9. 开发顺序建议

1. 保持现有 CLI 行为不变，先补单元测试。
2. 为 `targets` 和 `upload` 增加 JSON 输出，方便 Electron 调用。
3. Electron 读取真实目标列表，替换静态设备卡片。
4. Electron 拖拽文件后调用 Python 上传，并消费进度事件。
5. 增加 SFTP 协议适配器，实现远程目录浏览和下载。
6. 增加站点管理和安全密码存储。
7. 做跨平台打包和安装包验证。

## 10. 近期不做的事

为了控制复杂度，早期暂不做：

- 多云盘协议。
- 自动同步。
- 内置编辑器。
- 复杂权限管理。
- 服务端组件。

这些能力可以在核心架构稳定后再评估。
