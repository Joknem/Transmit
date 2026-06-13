"""Core data models used by CLI, services, and GUI."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Optional
from uuid import uuid4


class TransferDirection(str, Enum):
    UPLOAD = "upload"
    DOWNLOAD = "download"


class TransferStatus(str, Enum):
    PENDING = "pending"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


@dataclass(frozen=True)
class Target:
    name: str
    host: str
    port: int
    dest: str


@dataclass
class TransferTask:
    source: Path
    target: Target
    tool: str = "auto"
    retries: int = 2
    direction: TransferDirection = TransferDirection.UPLOAD
    is_dir: Optional[bool] = None
    id: str = field(default_factory=lambda: uuid4().hex)
    status: TransferStatus = TransferStatus.PENDING
    progress_percent: Optional[float] = None
    message: str = ""

    def resolved_is_dir(self) -> bool:
        if self.is_dir is not None:
            return self.is_dir
        return self.source.is_dir()


@dataclass(frozen=True)
class TransferResult:
    return_code: int
    elapsed_seconds: float


@dataclass(frozen=True)
class TransferEvent:
    task_id: str
    status: TransferStatus
    message: str = ""
    progress_percent: Optional[float] = None
    return_code: Optional[int] = None
