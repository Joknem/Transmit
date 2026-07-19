# Transmit

Transmit 是一个基于 Electron + React + TypeScript 的局域网文件传输桌面应用原型。

当前仓库只保留桌面前端和 Electron 主进程代码。旧 Python 核心、旧 PySide GUI 和 Python 项目配置已经移除；后续真实传输能力由用户自行重新接入。

## 当前功能

- Electron 桌面窗口。
- React + TypeScript 前端界面。
- 远程目标卡片渲染。
- 文件选择区域和文件卡片列表。
- 拖拽文件到在线目标的交互原型。
- 传输队列和模拟传输进度。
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

Electron main 当前直接读取本机配置文件：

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
    },
    "SER8": {
      "host": "10.17.92.199",
      "port": 22,
      "dest": "~/inbox"
    }
  }
}
```

当前前端主要使用 `host` 显示目标信息；`port` 和 `dest` 是为后续真实传输能力预留的字段。

## 架构边界

- React 负责界面、状态和用户交互。
- preload 负责通过 `contextBridge` 暴露安全 API。
- Electron main 负责读取本机配置和后续调用本机能力。
- 真实传输能力暂未接入，后续由用户自行实现。

前端组件不要直接执行系统命令。需要本机能力时，优先通过：

```text
React -> preload -> Electron main
```

这条边界接入。
