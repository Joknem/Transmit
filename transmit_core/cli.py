from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Sequence

from transmit_core.core.errors import ConfigError, TransferError
from transmit_core.core.models import Target
from transmit_core.protocols.ssh_client import DEFAULT_RETRIES, SshTransferClient
from transmit_core.services.site_service import CONFIG_PATH, load_config, load_targets, resolve_target


def build_targets_parser(prog: str = "transmit targets") -> argparse.ArgumentParser:
    return argparse.ArgumentParser(
        prog=prog,
        description="List configured transfer targets.",
    )


def build_upload_parser(prog: str = "transmit upload") -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog=prog,
        description="Upload files or directories to another machine through your relay host.",
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument("source", nargs="?", help="File path to upload.")
    group.add_argument("-r", "--recursive", metavar="DIR", help="Directory path to upload.")
    parser.add_argument(
        "-t",
        "--target",
        help="Target alias from config. Defaults to default_target in config.",
    )
    parser.add_argument(
        "--host",
        help="Override remote SSH target in user@host form.",
    )
    parser.add_argument(
        "-p",
        "--port",
        type=int,
        help="Override remote SSH port.",
    )
    parser.add_argument(
        "--dest",
        help="Override remote destination directory.",
    )
    parser.add_argument(
        "--tool",
        choices=("auto", "rsync", "scp"),
        default="auto",
        help="Transfer tool to use. Default: auto",
    )
    parser.add_argument(
        "--retries",
        type=int,
        default=DEFAULT_RETRIES,
        help=f"Retry count for the transfer stage. Default: {DEFAULT_RETRIES}",
    )
    parser.add_argument(
        "--list-targets",
        action="store_true",
        help="List configured target aliases and exit.",
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="Print underlying commands before execution.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print the command without executing it.",
    )
    return parser


def resolve_source(args: argparse.Namespace) -> tuple[Path, bool]:
    if not args.source and not args.recursive:
        raise TransferError("Please provide a file path or use -r/--recursive with a directory.")

    if args.recursive:
        path = Path(args.recursive).expanduser().resolve()
        if not path.exists():
            raise FileNotFoundError(f"Directory does not exist: {path}")
        if not path.is_dir():
            raise NotADirectoryError(f"Expected a directory for -r/--recursive: {path}")
        return path, True

    path = Path(args.source).expanduser().resolve()
    if not path.exists():
        raise FileNotFoundError(f"Path does not exist: {path}")
    return path, path.is_dir()


def print_targets(targets: dict[str, Target], default_target: str) -> None:
    print(f"Config: {CONFIG_PATH}")
    for name in sorted(targets):
        target = targets[name]
        marker = "*" if name == default_target else " "
        print(f"{marker} {name:12} {target.host}:{target.port} -> {target.dest}")


def run_targets(argv: Sequence[str], prog: str = "transmit targets") -> int:
    parser = build_targets_parser(prog)
    parser.parse_args(argv)

    try:
        config = load_config()
        targets, default_target = load_targets(config)
    except ConfigError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    print_targets(targets, default_target)
    return 0


def run_upload(argv: Sequence[str], prog: str = "transmit upload") -> int:
    parser = build_upload_parser(prog)
    args = parser.parse_args(argv)

    try:
        config = load_config()
        targets, default_target = load_targets(config)
        if args.list_targets:
            print_targets(targets, default_target)
            return 0

        source, is_dir = resolve_source(args)
        target = resolve_target(
            targets=targets,
            default_target=default_target,
            target_name=args.target,
            host=args.host,
            port=args.port,
            dest=args.dest,
        )
        client = SshTransferClient()
        commands = client.build_commands(source, is_dir, target, args.tool)
    except (FileNotFoundError, NotADirectoryError, ConfigError, TransferError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    print(f"Source : {source}")
    print(f"Target : {target.name} ({target.host}:{target.port})")
    print(f"Dest   : {target.dest}")
    print(f"Tool   : {commands.tool}")
    print(f"Resume : {'enabled' if commands.tool == 'rsync' else 'disabled'}")

    try:
        result = client.transfer(
            source=source,
            is_dir=is_dir,
            target=target,
            preferred_tool=commands.tool,
            retries=args.retries,
            verbose=args.verbose,
            dry_run=args.dry_run,
            output_callback=print,
        )
    except KeyboardInterrupt:
        print("\nTransfer cancelled.", file=sys.stderr)
        return 130

    if result.return_code == 0:
        if not args.dry_run:
            print(f"Transfer completed in {result.elapsed_seconds:.1f}s.")
        return 0

    print(
        f"Transfer failed with exit code {result.return_code} after {result.elapsed_seconds:.1f}s.",
        file=sys.stderr,
    )
    return result.return_code
