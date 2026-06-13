# Repository Guidelines

## Project Structure & Module Organization

This repository is split into a reusable Python core and desktop UI shells.

- `main.py` is the root command dispatcher for `gui`, `targets`, and `upload`.
- `transmit_core/` contains Python domain code, CLI helpers, protocol adapters, transfer services, storage, and utilities.
- `desktop/` contains the Electron + React + TypeScript UI prototype.
- `legacy_pyqt/` contains the older PySide6 GUI, kept as a working reference.
- `tests/` is reserved for Python tests. `docs/` is reserved for project notes and design docs.

Keep transfer logic out of UI modules. UI code should call CLI/service boundaries instead of invoking `ssh`, `rsync`, or `scp` directly.

## Build, Test, and Development Commands

Python setup:

```bash
uv sync
```

Run the legacy PySide6 GUI:

```bash
uv run python main.py
```

Run CLI commands:

```bash
uv run python main.py targets
uv run python main.py upload README.md --dry-run
```

Run the Electron prototype:

```bash
cd desktop
npm install
npm run dev
```

Validate the Electron app:

```bash
cd desktop
npm run build
```

## Coding Style & Naming Conventions

Python uses 4-space indentation, type hints, dataclasses for simple models, and explicit package imports such as `transmit_core.services.site_service`. Use `snake_case` for functions, modules, and variables; use `PascalCase` for classes.

React components use `PascalCase` filenames and exports, for example `DeviceCard.tsx`. Keep component-specific types close to the component unless they are shared widely.

## Testing Guidelines

There is no full Python test suite yet. Add tests under `tests/` using `test_*.py` names. Focus first on config parsing, command construction, queue state transitions, and JSON/event output once added.

For Electron changes, run `npm run build`. When UI layout changes, also run `npm run dev` and visually verify the default window.

## Commit & Pull Request Guidelines

The current history uses short Chinese summaries. Keep commits concise and action-oriented, for example `整理项目目录结构` or `接入 Electron 目标列表`.

Pull requests should include a short description, commands run, screenshots for UI changes, and notes for behavior changes or migration steps.

## Security & Configuration Tips

Do not commit credentials, private SSH keys, local config files, build output, or temporary test files. Configuration is read from `~/.ssh/config`, `~/.config/transmit/config.json`, and `TRANSMIT_*` environment variables.

## Agent-Specific Instructions

Respond to repository users in Chinese unless they request otherwise. Delete temporary test files or generated scratch artifacts you create.
