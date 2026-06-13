from __future__ import annotations

import argparse
import sys
from typing import Sequence

from transmit_core.cli import run_targets, run_upload


def build_root_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="transmit",
        description="Transmit desktop app and command-line uploader.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""examples:
  transmit
  transmit gui
  transmit targets
  transmit upload ./example.txt
  transmit upload -r ./example-dir --dry-run""",
    )
    parser.add_argument(
        "command",
        nargs="?",
        choices=("gui", "upload", "targets"),
        help="Command to run. Defaults to gui when omitted.",
    )
    return parser


def run_gui() -> int:
    from legacy_pyqt.app.main import main as gui_main

    return gui_main()


def main(argv: Sequence[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)

    if not args:
        return run_gui()

    command = args[0]
    if command in {"-h", "--help"}:
        build_root_parser().print_help()
        return 0
    if command == "gui":
        return run_gui()
    if command == "upload":
        return run_upload(args[1:])
    if command == "targets":
        return run_targets(args[1:])

    # Backward compatibility for the original CLI shape:
    #   python main.py ./example.txt
    #   python main.py --list-targets
    return run_upload(args, prog="transmit")


if __name__ == "__main__":
    raise SystemExit(main())
