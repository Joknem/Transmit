"""Sequential transfer queue used by the desktop MVP."""

from __future__ import annotations

import queue
import threading
from typing import Callable, Optional

from transmit_core.core.models import TransferEvent, TransferStatus, TransferTask
from transmit_core.protocols.ssh_client import extract_progress_percent
from transmit_core.services.transfer_service import TransferService


EventCallback = Callable[[TransferEvent], None]


class TransferQueue:
    """A small background queue with progress callbacks."""

    def __init__(
        self,
        transfer_service: Optional[TransferService] = None,
        event_callback: Optional[EventCallback] = None,
    ) -> None:
        self.transfer_service = transfer_service or TransferService()
        self.event_callback = event_callback
        self._tasks: "queue.Queue[TransferTask]" = queue.Queue()
        self._worker: Optional[threading.Thread] = None
        self._cancel_event = threading.Event()
        self._lock = threading.Lock()

    def add_task(self, task: TransferTask) -> None:
        task.status = TransferStatus.PENDING
        self._tasks.put(task)
        self._emit(task, TransferStatus.PENDING, "Queued")

    def start(self) -> None:
        with self._lock:
            if self._worker and self._worker.is_alive():
                return
            self._cancel_event.clear()
            self._worker = threading.Thread(target=self._run, name="transmit-transfer-queue", daemon=True)
            self._worker.start()

    def cancel_current(self) -> None:
        self._cancel_event.set()

    def is_running(self) -> bool:
        return bool(self._worker and self._worker.is_alive())

    def _run(self) -> None:
        while True:
            try:
                task = self._tasks.get_nowait()
            except queue.Empty:
                return

            self._cancel_event.clear()
            self._run_task(task)
            self._tasks.task_done()

    def _run_task(self, task: TransferTask) -> None:
        task.status = TransferStatus.RUNNING
        task.progress_percent = 0.0
        self._emit(task, TransferStatus.RUNNING, "Starting", 0.0)

        def handle_output(line: str) -> None:
            percent = extract_progress_percent(line)
            if percent is not None:
                task.progress_percent = percent
            self._emit(task, TransferStatus.RUNNING, line, task.progress_percent)

        try:
            result = self.transfer_service.run_task(
                task,
                output_callback=handle_output,
                cancel_event=self._cancel_event,
            )
        except Exception as exc:
            task.status = TransferStatus.FAILED
            task.message = str(exc)
            self._emit(task, TransferStatus.FAILED, str(exc), task.progress_percent)
            return

        if result.return_code == 0:
            task.status = TransferStatus.COMPLETED
            task.progress_percent = 100.0
            message = f"Completed in {result.elapsed_seconds:.1f}s"
            self._emit(task, TransferStatus.COMPLETED, message, 100.0, result.return_code)
        elif result.return_code == 130 or self._cancel_event.is_set():
            task.status = TransferStatus.CANCELLED
            self._emit(task, TransferStatus.CANCELLED, "Cancelled", task.progress_percent, result.return_code)
        else:
            task.status = TransferStatus.FAILED
            message = f"Failed with exit code {result.return_code} after {result.elapsed_seconds:.1f}s"
            self._emit(task, TransferStatus.FAILED, message, task.progress_percent, result.return_code)

    def _emit(
        self,
        task: TransferTask,
        status: TransferStatus,
        message: str = "",
        progress_percent: Optional[float] = None,
        return_code: Optional[int] = None,
    ) -> None:
        task.status = status
        task.message = message
        if progress_percent is not None:
            task.progress_percent = progress_percent

        if self.event_callback:
            self.event_callback(
                TransferEvent(
                    task_id=task.id,
                    status=status,
                    message=message,
                    progress_percent=task.progress_percent,
                    return_code=return_code,
                )
            )
