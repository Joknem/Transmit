# Transmit 项目规划

## 1. 项目目标

Transmit 的目标是做成一个优雅、简洁、适合个人和少数朋友使用的局域网文件传输桌面应用。

当前阶段重点是打磨 Electron + React + TypeScript 桌面端，建立清晰的界面状态、组件边界和 Electron IPC 边界。

真实传输能力已经从当前仓库移除，后续由用户自行接入。

## 2. 当前状态

当前仓库保留：

- Electron 桌面窗口。
- React + TypeScript 前端。
- 远程目标卡片。
- 文件选择区域。
- 拖拽文件到目标设备的交互原型。
- 传输队列和模拟传输进度。
- Electron main 读取 `~/.config/transmit/config.json`。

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
- 配置文件：`~/.config/transmit/config.json`

设计原则：

- React 只负责界面、状态和用户交互。
- preload 只暴露小而明确的安全 API。
- Electron main 负责读取本机配置和后续本机能力。
- React 不直接读取任意本机文件，也不直接执行系统命令。
- 真实传输层由用户后续自行实现，并通过 Electron main 接入。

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
- 后续接入目标检测、真实传输和本机能力。

### 5.4 配置

目标配置文件：

```text
~/.config/transmit/config.json
```

示例：

```json
{
  "default_target": "Transformer",
  "targets": {
    "Transformer": {
      "host": "10.17.25.102",
      "port": 22,
      "dest": "~/inbox"
    }
  }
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
  -> 读取 ~/.config/transmit/config.json
  -> 返回 Device[]
  -> App.tsx setDevices(...)
```

后续发送文件：

```text
用户拖拽文件到设备卡片
  -> App.tsx 收集文件和目标设备
  -> window.transmit.sendFiles(...)
  -> preload.ts
  -> Electron main
  -> 用户自行实现的传输层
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

### 下一阶段

- 明确真实传输层的实现入口。
- 将 `simulateFileTransfer(...)` 替换为真实传输函数。
- 增加错误提示和失败状态。
- 增加设置页和目标管理能力。

### 后续增强

- 真实上传。
- 下载能力。
- 历史记录。
- 传输并发控制。
- 打包发布。
- 自动更新。

## 8. 发布前检查

- 不提交本机配置文件。
- 不提交私钥、密码或凭据。
- 不提交临时测试文件。
- `cd desktop && npm run build` 通过。
- UI 变更后运行 `npm run dev` 进行视觉检查。
