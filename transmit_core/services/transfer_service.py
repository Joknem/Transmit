"""Business service for running transfer tasks."""

from __future__ import annotations

from pathlib import Path
from threading import Event
from typing import Callable, Optional

from transmit_core.core.errors import TransferError
from transmit_core.core.models import Target, TransferResult, TransferTask
from transmit_core.protocols.ssh_client import DEFAULT_RETRIES, SshTransferClient

OutputCallback = Callable[[str], None]


class TransferService:
    """Executes uploads through the currently supported SSH transfer adapter."""

    def __init__(self, ssh_client: Optional[SshTransferClient] = None) -> None:
        self.ssh_client = ssh_client or SshTransferClient()

    def upload(
        self,
        source: Path,
        target: Target,
        tool: str = "auto",
        retries: int = DEFAULT_RETRIES,
        verbose: bool = False,
        dry_run: bool = False,
        output_callback: Optional[OutputCallback] = None,
        cancel_event: Optional[Event] = None,
    ) -> TransferResult:
        source = source.expanduser().resolve()
        if not source.exists():
            raise FileNotFoundError(f"Path does not exist: {source}")

        return self.ssh_client.transfer(
            source=source,
            is_dir=source.is_dir(),
            target=target,
            preferred_tool=tool,
            retries=retries,
            verbose=verbose,
            dry_run=dry_run,
            output_callback=output_callback,
            cancel_event=cancel_event,
        )

    def run_task(
        self,
        task: TransferTask,
        verbose: bool = False,
        dry_run: bool = False,
        output_callback: Optional[OutputCallback] = None,
        cancel_event: Optional[Event] = None,
    ) -> TransferResult:
        if task.direction.value != "upload":
            raise TransferError("MVP currently supports upload tasks only.")

        source = task.source.expanduser().resolve()
        if not source.exists():
            raise FileNotFoundError(f"Path does not exist: {source}")

        return self.ssh_client.transfer(
            source=source,
            is_dir=task.resolved_is_dir(),
            target=task.target,
            preferred_tool=task.tool,
            retries=task.retries,
            verbose=verbose,
            dry_run=dry_run,
            output_callback=output_callback,
            cancel_event=cancel_event,
        )
