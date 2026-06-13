"""SSH based transfer adapter using rsync or scp."""

from __future__ import annotations

import re
import shutil
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from shlex import join
from threading import Event
from typing import Callable, Optional

from transmit_core.core.errors import TransferError
from transmit_core.core.models import Target, TransferResult


CONNECT_TIMEOUT = 15
SERVER_ALIVE_INTERVAL = 15
SERVER_ALIVE_COUNT_MAX = 6
DEFAULT_RETRIES = 2

OutputCallback = Callable[[str], None]


@dataclass(frozen=True)
class BuiltTransferCommands:
    tool: str
    mkdir_command: list[str]
    transfer_command: list[str]


def pick_tool(preferred: str) -> str:
    if preferred != "auto":
        if shutil.which(preferred) is None:
            raise TransferError(f"Requested tool is not installed: {preferred}")
        return preferred

    if shutil.which("rsync"):
        return "rsync"
    if shutil.which("scp"):
        return "scp"
    raise TransferError("Neither rsync nor scp is available on this machine.")


def build_remote_target(target: Target) -> str:
    return f"{target.host}:{target.dest}"


def build_ssh_option_args(target: Target) -> list[str]:
    return [
        "-p",
        str(target.port),
        "-o",
        f"ConnectTimeout={CONNECT_TIMEOUT}",
        "-o",
        f"ServerAliveInterval={SERVER_ALIVE_INTERVAL}",
        "-o",
        f"ServerAliveCountMax={SERVER_ALIVE_COUNT_MAX}",
        "-o",
        "TCPKeepAlive=yes",
    ]


def build_scp_option_args(target: Target) -> list[str]:
    return [
        "-P",
        str(target.port),
        "-o",
        f"ConnectTimeout={CONNECT_TIMEOUT}",
        "-o",
        f"ServerAliveInterval={SERVER_ALIVE_INTERVAL}",
        "-o",
        f"ServerAliveCountMax={SERVER_ALIVE_COUNT_MAX}",
        "-o",
        "TCPKeepAlive=yes",
    ]


def build_rsync_ssh_command(target: Target) -> str:
    return join(["ssh", *build_ssh_option_args(target)])


def build_mkdir_command(target: Target) -> list[str]:
    return ["ssh", *build_ssh_option_args(target), target.host, "mkdir", "-p", target.dest]


def build_transfer_command(
    tool: str,
    source: Path,
    is_dir: bool,
    target: Target,
) -> list[str]:
    remote_target = build_remote_target(target)

    if tool == "rsync":
        return [
            "rsync",
            "-ah",
            "--partial",
            "--append-verify",
            "--progress",
            "--stats",
            "--info=progress2,stats1,name0",
            "-e",
            build_rsync_ssh_command(target),
            "--timeout=60",
            str(source),
            remote_target,
        ]

    command = ["scp", *build_scp_option_args(target)]
    if is_dir:
        command.append("-r")
    command.extend([str(source), remote_target])
    return command


def should_retry(tool: str, code: int) -> bool:
    if tool == "rsync":
        return code in {10, 30, 35, 255}
    if tool == "scp":
        return code == 255
    return False


class SshTransferClient:
    """Runs the existing SSH transfer strategy behind a reusable interface."""

    def build_commands(
        self,
        source: Path,
        is_dir: bool,
        target: Target,
        preferred_tool: str = "auto",
    ) -> BuiltTransferCommands:
        tool = pick_tool(preferred_tool)
        return BuiltTransferCommands(
            tool=tool,
            mkdir_command=build_mkdir_command(target),
            transfer_command=build_transfer_command(tool, source, is_dir, target),
        )

    def transfer(
        self,
        source: Path,
        is_dir: bool,
        target: Target,
        preferred_tool: str = "auto",
        retries: int = DEFAULT_RETRIES,
        verbose: bool = False,
        dry_run: bool = False,
        output_callback: Optional[OutputCallback] = None,
        cancel_event: Optional[Event] = None,
    ) -> TransferResult:
        commands = self.build_commands(source, is_dir, target, preferred_tool)
        started = time.monotonic()

        if dry_run:
            self._emit(output_callback, f"[mkdir] {join(commands.mkdir_command)}")
            self._emit(output_callback, f"[send ] {join(commands.transfer_command)}")
            return TransferResult(return_code=0, elapsed_seconds=0.0)

        self._emit(output_callback, "Preparing remote directory...")
        mkdir_code = self._run_command(
            commands.mkdir_command,
            label="mkdir",
            verbose=verbose,
            output_callback=output_callback,
            cancel_event=cancel_event,
        )
        if mkdir_code != 0:
            elapsed = time.monotonic() - started
            return TransferResult(return_code=mkdir_code, elapsed_seconds=elapsed)

        attempts = retries + 1
        final_code = 1
        for attempt in range(1, attempts + 1):
            if cancel_event and cancel_event.is_set():
                return TransferResult(return_code=130, elapsed_seconds=time.monotonic() - started)

            if attempts > 1:
                self._emit(output_callback, f"Starting transfer ({attempt}/{attempts})...")
            else:
                self._emit(output_callback, "Starting transfer...")

            final_code = self._run_command(
                commands.transfer_command,
                label="send",
                verbose=verbose,
                output_callback=output_callback,
                cancel_event=cancel_event,
            )
            if final_code == 0:
                break

            if attempt >= attempts or not should_retry(commands.tool, final_code):
                break

            wait_seconds = min(5 * attempt, 15)
            self._emit(
                output_callback,
                f"Transfer interrupted (exit {final_code}). Retrying in {wait_seconds}s...",
            )
            self._sleep_with_cancel(wait_seconds, cancel_event)

        return TransferResult(return_code=final_code, elapsed_seconds=time.monotonic() - started)

    def _run_command(
        self,
        command: list[str],
        label: str,
        verbose: bool,
        output_callback: Optional[OutputCallback],
        cancel_event: Optional[Event],
    ) -> int:
        if verbose:
            self._emit(output_callback, f"[{label}] {join(command)}")

        try:
            process = subprocess.Popen(
                command,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
        except OSError as exc:
            self._emit(output_callback, f"Failed to start command: {exc}")
            return 127

        assert process.stdout is not None
        while True:
            if cancel_event and cancel_event.is_set():
                process.terminate()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    process.kill()
                return 130

            line = process.stdout.readline()
            if line:
                self._emit(output_callback, line.rstrip())
                continue

            code = process.poll()
            if code is not None:
                rest = process.stdout.read()
                if rest:
                    for rest_line in rest.splitlines():
                        self._emit(output_callback, rest_line.rstrip())
                return code

            time.sleep(0.05)

    def _sleep_with_cancel(self, seconds: int, cancel_event: Optional[Event]) -> None:
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if cancel_event and cancel_event.is_set():
                return
            time.sleep(0.2)

    def _emit(self, output_callback: Optional[OutputCallback], message: str) -> None:
        if output_callback:
            output_callback(message)


def extract_progress_percent(line: str) -> Optional[float]:
    match = re.search(r"\b(\d{1,3})%\b", line)
    if not match:
        return None

    percent = float(match.group(1))
    return max(0.0, min(100.0, percent))
