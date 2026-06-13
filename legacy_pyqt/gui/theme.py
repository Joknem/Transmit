"""Qt stylesheet and small visual constants for the desktop app."""

from __future__ import annotations

from transmit_core.core.models import TransferStatus


STATUS_BADGE_STYLE = {
    TransferStatus.PENDING: "background: #f1f5f9; color: #475569;",
    TransferStatus.RUNNING: "background: #dbeafe; color: #1d4ed8;",
    TransferStatus.COMPLETED: "background: #dcfce7; color: #166534;",
    TransferStatus.FAILED: "background: #fee2e2; color: #b91c1c;",
    TransferStatus.CANCELLED: "background: #fef3c7; color: #92400e;",
}

APP_STYLESHEET = """
QWidget {
    color: #1f2937;
    font-size: 13px;
}
QWidget#appRoot {
    background: #f5f7fb;
}
QFrame#titleBar {
    background: transparent;
}
QLabel#appTitle {
    color: #111827;
    font-size: 24px;
    font-weight: 700;
}
QLabel#appSubtitle {
    color: #64748b;
}
QLabel#statusBadge {
    border-radius: 11px;
    font-size: 12px;
    font-weight: 600;
    padding: 4px 10px;
}
QGroupBox {
    background: #ffffff;
    border: 1px solid #dbe3ef;
    border-radius: 8px;
    margin-top: 12px;
    padding: 12px;
    font-weight: 600;
}
QGroupBox::title {
    subcontrol-origin: margin;
    subcontrol-position: top left;
    left: 12px;
    padding: 0 6px;
    color: #334155;
}
QLabel {
    color: #475569;
}
QLineEdit, QComboBox, QSpinBox {
    min-height: 30px;
    background: #ffffff;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    padding: 4px 8px;
    selection-background-color: #2563eb;
}
QLineEdit:focus, QComboBox:focus, QSpinBox:focus {
    border-color: #2563eb;
}
QPushButton {
    min-height: 30px;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    padding: 5px 12px;
    background: #ffffff;
    color: #1f2937;
    font-weight: 600;
}
QPushButton:hover {
    background: #f8fafc;
    border-color: #94a3b8;
}
QPushButton:pressed {
    background: #e2e8f0;
}
QPushButton#primaryButton {
    background: #2563eb;
    border-color: #2563eb;
    color: #ffffff;
}
QPushButton#primaryButton:hover {
    background: #1d4ed8;
    border-color: #1d4ed8;
}
QPushButton#dangerButton {
    color: #b91c1c;
}
QTableWidget {
    background: #ffffff;
    alternate-background-color: #f8fafc;
    border: 1px solid #dbe3ef;
    border-radius: 6px;
    gridline-color: transparent;
    selection-background-color: #dbeafe;
    selection-color: #111827;
}
QHeaderView::section {
    background: #f1f5f9;
    color: #475569;
    border: none;
    border-bottom: 1px solid #dbe3ef;
    padding: 7px 8px;
    font-weight: 700;
}
QProgressBar {
    min-height: 18px;
    border: 1px solid #cbd5e1;
    border-radius: 9px;
    background: #eef2f7;
    text-align: center;
    color: #334155;
    font-size: 11px;
}
QProgressBar::chunk {
    border-radius: 8px;
    background: #2563eb;
}
QTextEdit {
    background: #0f172a;
    color: #dbeafe;
    border: 1px solid #1e293b;
    border-radius: 6px;
    padding: 8px;
    selection-background-color: #334155;
}
"""
