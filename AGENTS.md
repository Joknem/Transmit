# Repository Guidelines

## Project Structure & Module Organization

Transmit is a personal SSH/SFTP file transfer application for Windows and macOS, built with Electron, React, and TypeScript. It supports device management, on-demand OpenSSH config import, uploads, remote browsing, and file and folder downloads.

- `desktop/` contains the Electron main process, preload bridge, and React UI.
- `desktop/electron/main.ts` manages the application lifecycle and registers IPC handlers.
- `desktop/electron/preload.ts` exposes safe APIs to the renderer through `contextBridge`.
- `desktop/electron/ipc.ts` defines the request, response, and event types shared across the bridge.
- `desktop/electron/transfer.ts` implements transfers with `ssh2`. The scheduler limits concurrent files, and the transfer journal stores checkpoints for recovery.
- `desktop/electron/peer-service.ts` coordinates paired-computer sends and checks the SFTP relay inbox. Relay deliveries use the transfer journal until publication or acknowledgement completes.
- `desktop/src/App.tsx` coordinates the send, receive, and history views. Their components live in `desktop/src/components/`.
- `desktop/tests/` contains Vitest tests for SSH authentication, transfer recovery, scheduling, persistence, and renderer logic.
- `docs/` contains project notes and learning records.

Keep local system access out of React components. UI code should call preload APIs, and preload should forward to Electron main via IPC.

## Build, Test, and Development Commands

Install desktop dependencies:

```bash
cd desktop
npm install
```

Run the Electron application:

```bash
cd desktop
npm run dev
```

Run only the Vite web preview:

```bash
cd desktop
npm run dev:web
```

Run the Vitest suite, type checks, and production builds:

```bash
cd desktop
npm run verify
```

## Coding Style & Naming Conventions

React components use `PascalCase` filenames and exports, for example `DeviceCard.tsx`.

Use 4-space indentation across source files. Keep component-specific types close to the component unless they are shared widely.

For Electron APIs exposed to React:

- Define a small business-level API in `preload.ts`.
- Define shared payload types in `desktop/electron/ipc.ts` and declare the renderer API in `desktop/src/vite-env.d.ts`.
- Validate renderer requests in the main process. Keep filesystem access, SSH credentials, and SFTP operations in `desktop/electron/`.

## Testing Guidelines

For Electron changes, run `npm run verify` from `desktop/`. To run the tests independently:

```bash
cd desktop
npm test
```

When UI layout changes, run `npm run build` for automated verification. Do not invoke browser-control skills or browser automation for visual checks; this project does not provide that environment. Visual acceptance is handled by the user in the Electron window, unless the user explicitly asks for another verification method.

## Commit & Pull Request Guidelines

The current history uses short Chinese summaries. Keep commits concise and action-oriented, for example `整理项目目录结构` or `接入 Electron 目标列表`.

Pull requests should include a short description, commands run, screenshots for UI changes, and notes for behavior changes or migration steps.

## Security & Configuration Tips

Do not commit credentials, private SSH keys, local config files, build output, or temporary test files.

Electron stores application data under `app.getPath("userData")`:

```text
config.json      Device configuration, including confirmed host fingerprints
peer.json        Optional two-computer pairing and local inbox
transfers.json   Unfinished transfers and their recovery checkpoints
history.json     Transfer history
```

The legacy `~/.config/transmit/config.json` path is read only for first-run migration. Keep passwords, private key contents, and passphrases out of these files and diagnostic logs.

## Agent-Specific Instructions

Respond to repository users in Chinese unless they request otherwise. Delete temporary test files or generated scratch artifacts you create.
