"""Load and resolve saved transfer targets."""

from __future__ import annotations

import json
import os
import shlex
from pathlib import Path
from typing import Optional

from transmit_core.core.errors import ConfigError
from transmit_core.core.models import Target


DEFAULT_HOST = os.environ.get("TRANSMIT_HOST", "joknem@42.193.117.200")
DEFAULT_PORT = int(os.environ.get("TRANSMIT_PORT", "6666"))
DEFAULT_DEST = os.environ.get("TRANSMIT_DEST", "~/inbox")
CONFIG_PATH = Path.home() / ".config" / "transmit" / "config.json"
SSH_CONFIG_PATH = Path.home() / ".ssh" / "config"
SSH_DEFAULT_PORT = 22


def load_config(config_path: Path = CONFIG_PATH) -> dict:
    if not config_path.exists():
        return {}

    try:
        return json.loads(config_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ConfigError(f"Invalid config file {config_path}: {exc}") from exc


def load_ssh_config_targets(
    ssh_config_path: Path = SSH_CONFIG_PATH,
    default_dest: str = DEFAULT_DEST,
) -> dict[str, Target]:
    """Create transfer targets from concrete Host entries in ~/.ssh/config."""

    if not ssh_config_path.exists():
        return {}

    targets: dict[str, Target] = {}
    aliases: list[str] = []
    options: dict[str, str] = {}

    def flush() -> None:
        if not aliases:
            return
        try:
            port = int(options.get("port", SSH_DEFAULT_PORT))
        except ValueError:
            port = SSH_DEFAULT_PORT

        for alias in aliases:
            if not _is_concrete_host_alias(alias):
                continue
            targets[alias] = Target(
                name=alias,
                host=alias,
                port=port,
                dest=default_dest,
            )

    try:
        lines = ssh_config_path.read_text(encoding="utf-8").splitlines()
    except UnicodeDecodeError:
        lines = ssh_config_path.read_text().splitlines()

    for raw_line in lines:
        parts = _split_ssh_config_line(raw_line)
        if not parts:
            continue

        key = parts[0].lower()
        values = parts[1:]
        if "=" in key and not values:
            key, value = key.split("=", 1)
            values = [value]

        if key == "host":
            flush()
            aliases = values
            options = {}
            continue

        if aliases and values:
            options[key] = values[0]

    flush()
    return targets


def load_targets(config: dict, config_path: Path = CONFIG_PATH) -> tuple[dict[str, Target], str]:
    raw_targets = config.get("targets", {})
    configured_default_target = config.get("default_target")
    targets = load_ssh_config_targets()

    for name, raw in raw_targets.items():
        try:
            targets[name] = Target(
                name=name,
                host=raw["host"],
                port=int(raw.get("port", DEFAULT_PORT)),
                dest=raw.get("dest", DEFAULT_DEST),
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise ConfigError(f"Invalid target config for '{name}' in {config_path}") from exc

    default_target = _choose_default_target(targets, configured_default_target)

    if not targets:
        targets["relay"] = Target(
            name="relay",
            host=DEFAULT_HOST,
            port=DEFAULT_PORT,
            dest=DEFAULT_DEST,
        )
        default_target = "relay"

    return targets, default_target


def _split_ssh_config_line(line: str) -> list[str]:
    stripped = line.strip()
    if not stripped or stripped.startswith("#"):
        return []

    try:
        parts = shlex.split(stripped, comments=True, posix=True)
    except ValueError:
        return []

    if len(parts) == 1 and "=" in parts[0]:
        return parts
    if len(parts) >= 2:
        return parts
    return []


def _is_concrete_host_alias(alias: str) -> bool:
    if not alias or alias.startswith("!"):
        return False
    return not any(token in alias for token in "*?[]")


def _choose_default_target(targets: dict[str, Target], configured_default: Optional[str]) -> str:
    if configured_default:
        if configured_default not in targets:
            available = ", ".join(sorted(targets)) or "none"
            raise ConfigError(
                f"Unknown default_target '{configured_default}' in {CONFIG_PATH}. "
                f"Available targets: {available}"
            )
        return configured_default

    if "relay" in targets:
        return "relay"
    if targets:
        return next(iter(targets))
    return "relay"


def resolve_target(
    targets: dict[str, Target],
    default_target: str,
    target_name: Optional[str] = None,
    host: Optional[str] = None,
    port: Optional[int] = None,
    dest: Optional[str] = None,
) -> Target:
    resolved_name = target_name or default_target
    target = targets.get(resolved_name)
    if target is None:
        available = ", ".join(sorted(targets))
        raise ConfigError(f"Unknown target '{resolved_name}'. Available targets: {available}")

    return Target(
        name=target.name,
        host=host or target.host,
        port=port or target.port,
        dest=dest or target.dest,
    )


class SiteService:
    """Small facade around target configuration for GUI and CLI callers."""

    def __init__(self, config_path: Path = CONFIG_PATH) -> None:
        self.config_path = config_path
        self.targets: dict[str, Target] = {}
        self.default_target = "relay"
        self.reload()

    def reload(self) -> None:
        config = load_config(self.config_path)
        self.targets, self.default_target = load_targets(config, self.config_path)

    def get_default_target(self) -> Target:
        return resolve_target(self.targets, self.default_target)

    def get_target(self, name: str) -> Target:
        return resolve_target(self.targets, self.default_target, target_name=name)
