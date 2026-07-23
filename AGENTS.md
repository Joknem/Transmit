# Repository Guidelines

## Project Structure & Module Organization

This repository currently contains an Electron + React + TypeScript desktop prototype.

- `desktop/` contains the Electron main process, preload bridge, and React UI.
- `desktop/electron/main.ts` creates the desktop window and owns local system access.
- `desktop/electron/preload.ts` exposes safe APIs to the renderer through `contextBridge`.
- `desktop/src/` contains the React renderer code.
- `docs/` contains project notes and learning records.
- `tests/` is currently reserved for future tests.

The previous Python core and legacy PySide GUI have been removed. Future backend or transfer logic will be added by the user.

Keep local system access out of React components. UI code should call preload APIs, and preload should forward to Electron main via IPC.

## Build, Test, and Development Commands

Install desktop dependencies:

```bash
cd desktop
npm install
```

Run the Electron prototype:

```bash
cd desktop
npm run dev
```

Run only the Vite web preview:

```bash
cd desktop
npm run dev:web
```

Validate the Electron app:

```bash
cd desktop
npm run build
```

## Coding Style & Naming Conventions

React components use `PascalCase` filenames and exports, for example `DeviceCard.tsx`.

Use 4-space indentation across source files. Keep component-specific types close to the component unless they are shared widely.

For Electron APIs exposed to React:

- Define a small business-level API in `preload.ts`.
- Declare its TypeScript shape in `desktop/src/vite-env.d.ts`.
- Handle local file access or process execution in `desktop/electron/main.ts`, not in React components.

## Testing Guidelines

For Electron changes, run:

```bash
cd desktop
npm run build
```

When UI layout changes, run `npm run build` for automated verification. Do not invoke browser-control skills or browser automation for visual checks; this project does not provide that environment. Visual acceptance is handled by the user in the Electron window, unless the user explicitly asks for another verification method.

## Commit & Pull Request Guidelines

The current history uses short Chinese summaries. Keep commits concise and action-oriented, for example `整理项目目录结构` or `接入 Electron 目标列表`.

Pull requests should include a short description, commands run, screenshots for UI changes, and notes for behavior changes or migration steps.

## Security & Configuration Tips

Do not commit credentials, private SSH keys, local config files, build output, or temporary test files.

The target configuration is stored under Electron's user data directory:

```text
app.getPath("userData")/config.json
```

The legacy `~/.config/transmit/config.json` path is read only for first-run migration.

## Agent-Specific Instructions

Respond to repository users in Chinese unless they request otherwise. Delete temporary test files or generated scratch artifacts you create.
