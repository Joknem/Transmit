# Transmit 项目规划

## 1. 项目目标

Transmit 的目标是做成一个优雅、简洁、适合个人和少数朋友使用的局域网文件传输桌面应用。

当前阶段重点是打磨 Electron + React + TypeScript 桌面端，建立清晰的界面状态、组件边界和 Electron IPC 边界。

当前已经接入 SSH/SFTP 字节流发送，能够反馈真实进度和速度，并支持暂停、继续、取消与失败原因展示。

## 2. 当前状态

当前仓库保留：

- Electron 桌面窗口。
- React + TypeScript 前端。
- 远程目标卡片。
- 文件选择区域。
- 拖拽文件到目标设备的交互原型。
- 传输队列和基础传输状态。
- Electron main 读取用户数据目录中的版本化 `config.json`。
- 手动添加、编辑和删除远程目标。
- 用户主动从 `~/.ssh/config` 一次性导入 OpenSSH 目标。
- 使用 SSH/SFTP 顺序发送文件，并用远端临时文件避免留下不完整的最终文件。
- 支持拖入文件夹、确认后递归扫描，并在远端重建原有目录结构。
- 通过 SFTP 浏览远端目录并下载文件到用户选择的本机目录。
- 上传和下载都采用临时文件，并在同名冲突时自动保留副本。
- 设备面板内完成主机指纹确认、密钥选择、连接测试和一次性密码公钥授权。

当前仓库不再包含：

- 旧 Python 核心。
- 旧 PySide GUI。
- Python CLI。
- Python 项目依赖配置。

## 3. 技术路线

当前阶段采用：

- 桌面壳：Electron
- 前端：React + TypeScript
- 构建工具：Vite
- 图标：lucide-react
- 配置文件：`app.getPath("userData")/config.json`

设计原则：

- React 只负责界面、状态和用户交互。
- preload 只暴露小而明确的安全 API。
- Electron main 负责读取本机配置和后续本机能力。
- React 不直接读取任意本机文件，也不直接执行系统命令。
- 真实传输层位于 Electron main，React 只通过 preload IPC 操作任务。

## 4. 目录结构

```text
transmit/
  PROJECT_PLAN.md
  README.md
  AGENTS.md

  desktop/
    package.json
    electron/
      main.ts
      preload.ts
    src/
      App.tsx
      main.tsx
      components/
      styles/

  docs/
  tests/
```

## 5. 模块职责

### 5.1 React renderer

位置：`desktop/src/`

职责：

- 渲染主界面。
- 管理 `devices`、`pickedFiles`、`transfers` 等 UI 状态。
- 处理文件选择、拖拽、队列显示、取消按钮等用户交互。
- 通过 `window.transmit.*` 调用 preload 暴露的 API。

### 5.2 preload

位置：`desktop/electron/preload.ts`

职责：

- 使用 `contextBridge` 暴露安全 API。
- 使用 `ipcRenderer.invoke(...)` 调用 Electron main。
- 不直接承载复杂业务逻辑。

示例边界：

```text
window.transmit.listTargets()
window.transmit.checkTargets()
window.transmit.sendFiles(...)
```

### 5.3 Electron main

位置：`desktop/electron/main.ts`

职责：

- 创建桌面窗口。
- 注册 IPC handler。
- 读取目标配置。
- 负责目标检测、SSH 配置发现、配置写入和本机传输能力。

### 5.4 配置

目标配置文件：

```text
app.getPath("userData")/config.json
```

示例：

```json
{
  "version": 1,
  "targets": [
    {
      "id": "uuid",
      "name": "Transformer",
      "type": "pc",
      "host": "10.17.25.102",
      "port": 22,
      "destination": "~/inbox",
      "source": "manual"
    }
  ]
}
```

## 6. 调用链设计

读取目标列表：

```text
App.tsx
  -> window.transmit.listTargets()
  -> preload.ts
  -> ipcRenderer.invoke("targets:list")
  -> main.ts
  -> 读取用户数据目录中的 config.json
  -> 返回 Device[]
  -> App.tsx setDevices(...)
```

发送文件：

```text
用户拖拽文件到设备卡片
  -> App.tsx 收集文件和目标设备
  -> window.transmit.sendFiles(...)
  -> preload.ts
  -> Electron main
  -> Electron main 建立 SSH/SFTP 字节流
  -> 传输进度事件返回 React
  -> 更新传输队列
```

## 7. 功能路线图

### 当前阶段

- 清理旧 Python 架构。
- 稳定 Electron + React 项目结构。
- 从配置文件渲染目标设备。
- 刷新按钮触发目标状态检测。
- 完善传输队列的前端状态。
- 梳理 `useEffect`、`useRef`、IPC、preload 类型声明。
- 明确 `sendFiles` 请求结构。
- 建立 `transfer:update` 进度事件订阅通道。
- 精简为发送、接收、历史三段式导航。
- 持久化传输终态，并提供历史列表和清空能力。
- 接收页支持设备选择、远端目录浏览、本机目录选择和真实下载。
- 传输队列提升为发送、接收和历史页共享的底部抽屉。
- 发送支持点击在线设备或拖拽两种方式；历史支持方向和结果筛选。

### 下一阶段

- 增加目标目录检查和创建能力。
- 增加加密私钥口令的会话级输入。
- 为大量任务增加并发数控制。
- 完善目标来源管理能力。

### 后续增强

- 传输并发控制。
- 打包发布。
- 自动更新。

## 8. 发布前检查

- 不提交本机配置文件。
- 不提交私钥、密码或凭据。
- 不提交临时测试文件。
- `cd desktop && npm run build` 通过。
- UI 变更由 Agent 运行 `npm run build` 做自动验证，不调用浏览器控制技能；实际视觉验收由用户在 Electron 窗口中完成。
