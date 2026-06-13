"""PySide6 desktop MVP for Transmit."""

from __future__ import annotations

import queue
import sys
from pathlib import Path

from PySide6.QtCore import QTimer, Qt
from PySide6.QtGui import QFont
from PySide6.QtWidgets import (
    QApplication,
    QAbstractItemView,
    QComboBox,
    QFileDialog,
    QFrame,
    QGridLayout,
    QGroupBox,
    QHBoxLayout,
    QHeaderView,
    QLabel,
    QLineEdit,
    QMainWindow,
    QMessageBox,
    QProgressBar,
    QPushButton,
    QSizePolicy,
    QSpinBox,
    QStyle,
    QTableWidget,
    QTableWidgetItem,
    QTextEdit,
    QVBoxLayout,
    QWidget,
)

from legacy_pyqt.gui.theme import APP_STYLESHEET, STATUS_BADGE_STYLE
from transmit_core.core.models import Target, TransferEvent, TransferStatus, TransferTask
from transmit_core.services.queue_service import TransferQueue
from transmit_core.services.site_service import SiteService


STATUS_TEXT = {
    TransferStatus.PENDING: "等待中",
    TransferStatus.RUNNING: "传输中",
    TransferStatus.COMPLETED: "已完成",
    TransferStatus.FAILED: "失败",
    TransferStatus.CANCELLED: "已取消",
}


class TransmitMainWindow(QMainWindow):
    def __init__(self) -> None:
        super().__init__()
        self.setWindowTitle("Transmit MVP")
        self.resize(1080, 720)
        self.setMinimumSize(860, 580)

        self.site_service = SiteService()
        self.ui_events: "queue.Queue[TransferEvent]" = queue.Queue()
        self.transfer_queue = TransferQueue(event_callback=self.ui_events.put)
        self.task_sources: dict[str, str] = {}
        self.task_rows: dict[str, int] = {}
        self.progress_widgets: dict[str, QProgressBar] = {}

        self._build_layout()
        self._load_targets()

        self.timer = QTimer(self)
        self.timer.timeout.connect(self._drain_events)
        self.timer.start(120)

    def _build_layout(self) -> None:
        root = QWidget(self)
        root.setObjectName("appRoot")
        layout = QVBoxLayout(root)
        layout.setContentsMargins(16, 14, 16, 16)
        layout.setSpacing(12)

        layout.addWidget(self._build_title_bar())
        layout.addWidget(self._build_connection_panel())
        layout.addWidget(self._build_source_panel())
        layout.addWidget(self._build_queue_panel(), stretch=2)
        layout.addWidget(self._build_log_panel(), stretch=3)

        self.setCentralWidget(root)

    def _build_title_bar(self) -> QFrame:
        frame = QFrame(self)
        frame.setObjectName("titleBar")
        layout = QHBoxLayout(frame)
        layout.setContentsMargins(2, 0, 2, 0)

        title_block = QVBoxLayout()
        title_block.setSpacing(2)
        title = QLabel("Transmit", frame)
        title.setObjectName("appTitle")
        subtitle = QLabel("桌面客户端", frame)
        subtitle.setObjectName("appSubtitle")
        title_block.addWidget(title)
        title_block.addWidget(subtitle)
        layout.addLayout(title_block)
        layout.addStretch()

        self.current_status_label = QLabel("空闲", frame)
        self.current_status_label.setObjectName("statusBadge")
        self._set_status_badge(TransferStatus.PENDING, "空闲")
        layout.addWidget(self.current_status_label)
        return frame

    def _build_connection_panel(self) -> QGroupBox:
        group = QGroupBox("远程目标", self)
        layout = QGridLayout(group)
        layout.setHorizontalSpacing(10)
        layout.setVerticalSpacing(10)
        layout.setColumnStretch(1, 1)
        layout.setColumnStretch(3, 2)
        layout.setColumnStretch(7, 3)

        self.target_combo = QComboBox(group)
        self.target_combo.currentTextChanged.connect(self._on_target_selected)
        self.host_input = QLineEdit(group)
        self.host_input.setPlaceholderText("user@example.com")
        self.port_input = QLineEdit(group)
        self.port_input.setFixedWidth(82)
        self.dest_input = QLineEdit(group)
        self.dest_input.setPlaceholderText("~/inbox")

        layout.addWidget(QLabel("站点"), 0, 0)
        layout.addWidget(self.target_combo, 0, 1)
        layout.addWidget(QLabel("主机"), 0, 2)
        layout.addWidget(self.host_input, 0, 3)
        layout.addWidget(QLabel("端口"), 0, 4)
        layout.addWidget(self.port_input, 0, 5)
        layout.addWidget(QLabel("远程目录"), 0, 6)
        layout.addWidget(self.dest_input, 0, 7)
        return group

    def _build_source_panel(self) -> QGroupBox:
        group = QGroupBox("本地文件", self)
        layout = QGridLayout(group)
        layout.setHorizontalSpacing(10)
        layout.setVerticalSpacing(10)
        layout.setColumnStretch(1, 1)

        self.source_input = QLineEdit(group)
        self.source_input.setPlaceholderText("选择要上传的文件或目录")
        file_button = QPushButton("选择文件", group)
        file_button.setIcon(self.style().standardIcon(QStyle.SP_FileIcon))
        file_button.clicked.connect(self._choose_file)
        dir_button = QPushButton("选择目录", group)
        dir_button.setIcon(self.style().standardIcon(QStyle.SP_DirOpenIcon))
        dir_button.clicked.connect(self._choose_directory)

        self.tool_combo = QComboBox(group)
        self.tool_combo.addItems(["auto", "rsync", "scp"])
        self.retries_spin = QSpinBox(group)
        self.retries_spin.setRange(0, 10)
        self.retries_spin.setValue(2)
        self.retries_spin.setFixedWidth(70)

        upload_button = QPushButton("开始上传", group)
        upload_button.setObjectName("primaryButton")
        upload_button.setIcon(self.style().standardIcon(QStyle.SP_ArrowUp))
        upload_button.clicked.connect(self._add_upload_task)

        layout.addWidget(QLabel("路径"), 0, 0)
        layout.addWidget(self.source_input, 0, 1)
        layout.addWidget(file_button, 0, 2)
        layout.addWidget(dir_button, 0, 3)
        layout.addWidget(QLabel("工具"), 0, 4)
        layout.addWidget(self.tool_combo, 0, 5)
        layout.addWidget(QLabel("重试"), 0, 6)
        layout.addWidget(self.retries_spin, 0, 7)
        layout.addWidget(upload_button, 0, 8)
        return group

    def _build_queue_panel(self) -> QGroupBox:
        group = QGroupBox("传输队列", self)
        layout = QVBoxLayout(group)
        layout.setSpacing(10)

        self.task_table = QTableWidget(0, 5, group)
        self.task_table.setHorizontalHeaderLabels(["本地路径", "远程目标", "状态", "进度", "消息"])
        self.task_table.setSelectionBehavior(QAbstractItemView.SelectRows)
        self.task_table.setEditTriggers(QAbstractItemView.NoEditTriggers)
        self.task_table.setAlternatingRowColors(True)
        self.task_table.setShowGrid(False)
        self.task_table.setWordWrap(False)
        self.task_table.verticalHeader().setVisible(False)
        self.task_table.verticalHeader().setDefaultSectionSize(36)
        header = self.task_table.horizontalHeader()
        header.setSectionResizeMode(0, QHeaderView.Stretch)
        header.setSectionResizeMode(1, QHeaderView.Stretch)
        header.setSectionResizeMode(2, QHeaderView.ResizeToContents)
        header.setSectionResizeMode(3, QHeaderView.Fixed)
        self.task_table.setColumnWidth(3, 118)
        header.setSectionResizeMode(4, QHeaderView.Stretch)
        layout.addWidget(self.task_table)

        actions = QHBoxLayout()
        self.queue_hint_label = QLabel("队列状态", group)
        actions.addWidget(self.queue_hint_label)
        actions.addStretch()
        cancel_button = QPushButton("取消当前", group)
        cancel_button.setObjectName("dangerButton")
        cancel_button.setIcon(self.style().standardIcon(QStyle.SP_DialogCancelButton))
        cancel_button.clicked.connect(self._cancel_current)
        actions.addWidget(cancel_button)
        layout.addLayout(actions)
        return group

    def _build_log_panel(self) -> QGroupBox:
        group = QGroupBox("日志", self)
        layout = QVBoxLayout(group)
        self.log_text = QTextEdit(group)
        self.log_text.setFont(QFont("Menlo", 12))
        self.log_text.setReadOnly(True)
        self.log_text.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Expanding)
        layout.addWidget(self.log_text)
        return group

    def _load_targets(self) -> None:
        self.target_combo.blockSignals(True)
        self.target_combo.clear()
        self.target_combo.addItems(sorted(self.site_service.targets))
        self.target_combo.blockSignals(False)
        target = self.site_service.get_default_target()
        index = self.target_combo.findText(target.name)
        if index >= 0:
            self.target_combo.setCurrentIndex(index)
        self._apply_target(target)

    def _on_target_selected(self, name: str) -> None:
        if name:
            self._apply_target(self.site_service.get_target(name))

    def _apply_target(self, target: Target) -> None:
        self.host_input.setText(target.host)
        self.port_input.setText(str(target.port))
        self.dest_input.setText(target.dest)

    def _choose_file(self) -> None:
        path, _ = QFileDialog.getOpenFileName(self, "选择要上传的文件")
        if path:
            self.source_input.setText(path)

    def _choose_directory(self) -> None:
        path = QFileDialog.getExistingDirectory(self, "选择要上传的目录")
        if path:
            self.source_input.setText(path)

    def _add_upload_task(self) -> None:
        try:
            task = self._create_upload_task()
        except ValueError as exc:
            QMessageBox.critical(self, "无法开始上传", str(exc))
            return

        target_label = f"{task.target.host}:{task.target.dest}"
        self.task_sources[task.id] = str(task.source)
        row = self.task_table.rowCount()
        self.task_table.insertRow(row)
        self.task_rows[task.id] = row
        self._set_row_values(
            row,
            [
                str(task.source),
                target_label,
                STATUS_TEXT[TransferStatus.PENDING],
                "",
                "Queued",
            ],
        )
        self._install_progress(row, task.id)
        self._set_progress(task.id, 0.0)

        self.transfer_queue.add_task(task)
        self.transfer_queue.start()
        self._append_log(f"已加入队列: {task.source} -> {target_label}")

    def _create_upload_task(self) -> TransferTask:
        source_text = self.source_input.text().strip()
        if not source_text:
            raise ValueError("请选择要上传的文件或目录。")

        source = Path(source_text).expanduser()
        if not source.exists():
            raise ValueError(f"本地路径不存在: {source}")

        host = self.host_input.text().strip()
        if not host:
            raise ValueError("请输入远程主机，例如 user@example.com。")

        try:
            port = int(self.port_input.text().strip())
        except ValueError as exc:
            raise ValueError("端口必须是数字。") from exc

        dest = self.dest_input.text().strip()
        if not dest:
            raise ValueError("请输入远程目录。")

        target = Target(
            name=self.target_combo.currentText().strip() or "custom",
            host=host,
            port=port,
            dest=dest,
        )
        return TransferTask(
            source=source.resolve(),
            target=target,
            tool=self.tool_combo.currentText(),
            retries=self.retries_spin.value(),
            is_dir=source.is_dir(),
        )

    def _cancel_current(self) -> None:
        if self.transfer_queue.is_running():
            self.transfer_queue.cancel_current()
            self._append_log("已请求取消当前传输。")
        else:
            self._set_status_badge(TransferStatus.PENDING, "空闲")

    def _drain_events(self) -> None:
        while True:
            try:
                event = self.ui_events.get_nowait()
            except queue.Empty:
                break
            self._handle_transfer_event(event)

        if not self.transfer_queue.is_running():
            self._set_status_badge(TransferStatus.PENDING, "空闲")

    def _handle_transfer_event(self, event: TransferEvent) -> None:
        row = self.task_rows.get(event.task_id)

        if row is not None:
            self._set_cell(row, 2, STATUS_TEXT[event.status])
            if event.progress_percent is not None:
                self._set_progress(event.task_id, event.progress_percent)
            elif event.status == TransferStatus.PENDING:
                self._set_progress(event.task_id, 0.0)
            if event.message:
                self._set_cell(row, 4, event.message)

        if event.message:
            source = self.task_sources.get(event.task_id, event.task_id)
            self._append_log(f"[{STATUS_TEXT[event.status]}] {source}: {event.message}")

        if event.status == TransferStatus.RUNNING:
            self._set_status_badge(event.status, "传输中")
        elif self.transfer_queue.is_running():
            self._set_status_badge(TransferStatus.RUNNING, "队列运行中")
        else:
            self._set_status_badge(event.status, STATUS_TEXT[event.status])

        if event.status in {TransferStatus.FAILED, TransferStatus.CANCELLED}:
            QApplication.beep()

    def _set_row_values(self, row: int, values: list[str]) -> None:
        for column, value in enumerate(values):
            self._set_cell(row, column, value)

    def _install_progress(self, row: int, task_id: str) -> None:
        progress = QProgressBar(self.task_table)
        progress.setRange(0, 100)
        progress.setValue(0)
        progress.setFormat("0%")
        self.progress_widgets[task_id] = progress
        self.task_table.setCellWidget(row, 3, progress)

    def _set_progress(self, task_id: str, value: float) -> None:
        progress = self.progress_widgets.get(task_id)
        if progress is None:
            return
        percent = max(0, min(100, int(round(value))))
        progress.setValue(percent)
        progress.setFormat(f"{percent}%")

    def _set_cell(self, row: int, column: int, value: str) -> None:
        item = self.task_table.item(row, column)
        if item is None:
            item = QTableWidgetItem()
            if column in {2, 3}:
                item.setTextAlignment(Qt.AlignCenter)
            self.task_table.setItem(row, column, item)
        item.setText(value)

    def _set_status_badge(self, status: TransferStatus, text: str) -> None:
        self.current_status_label.setText(text)
        self.current_status_label.setStyleSheet(
            f"{STATUS_BADGE_STYLE[status]} border-radius: 11px; padding: 4px 10px;"
        )

    def _append_log(self, message: str) -> None:
        self.log_text.append(message)
        self.log_text.verticalScrollBar().setValue(self.log_text.verticalScrollBar().maximum())


def main() -> int:
    app = QApplication(sys.argv)
    app.setStyle("Fusion")
    app.setStyleSheet(APP_STYLESHEET)
    window = TransmitMainWindow()
    window.show()
    return app.exec()
