"""Shared application exceptions."""


class TransmitError(RuntimeError):
    """Base exception for expected Transmit failures."""


class ConfigError(TransmitError):
    """Raised when the user configuration is invalid."""


class TransferError(TransmitError):
    """Raised when a transfer cannot be started or completed."""
