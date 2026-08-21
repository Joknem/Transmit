import { useEffect, useRef } from "react";
import {
    AlertTriangle,
    FolderTree,
    Info,
    Trash2,
    X,
} from "lucide-react";

export type ConfirmDialogModel = {
    title: string;
    description: string;
    detail?: string;
    confirmLabel: string;
    tone?: "primary" | "danger";
    icon?: "folder" | "danger";
};

type ConfirmDialogProps = ConfirmDialogModel & {
    onCancel: () => void;
    onConfirm: () => void;
};

export type AppNoticeModel = {
    id: number;
    message: string;
    tone?: "info" | "error";
};

type AppNoticeProps = AppNoticeModel & {
    onClose: () => void;
};

export function ConfirmDialog({
    title,
    description,
    detail,
    confirmLabel,
    tone = "primary",
    icon = "folder",
    onCancel,
    onConfirm,
}: ConfirmDialogProps) {
    const dialogRef = useRef<HTMLElement>(null);
    const cancelButtonRef = useRef<HTMLButtonElement>(null);
    const onCancelRef = useRef(onCancel);
    const DialogIcon = icon === "danger" ? Trash2 : FolderTree;

    useEffect(() => {
        onCancelRef.current = onCancel;
    }, [onCancel]);

    useEffect(() => {
        const previousActiveElement = document.activeElement;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                onCancelRef.current();
                return;
            }

            if (event.key === "Tab") {
                const buttons = Array.from(
                    dialogRef.current?.querySelectorAll("button") ?? [],
                );
                const firstButton = buttons[0];
                const lastButton = buttons[buttons.length - 1];
                if (
                    event.shiftKey &&
                    document.activeElement === firstButton
                ) {
                    event.preventDefault();
                    lastButton?.focus();
                } else if (
                    !event.shiftKey &&
                    document.activeElement === lastButton
                ) {
                    event.preventDefault();
                    firstButton?.focus();
                }
            }
        };

        cancelButtonRef.current?.focus();
        document.addEventListener("keydown", handleKeyDown);
        return () => {
            document.removeEventListener("keydown", handleKeyDown);
            if (previousActiveElement instanceof HTMLElement) {
                previousActiveElement.focus();
            }
        };
    }, []);

    return (
        <div className="app-dialog-layer" onMouseDown={onCancel}>
            <section
                ref={dialogRef}
                className={`app-dialog ${tone}`}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="app-dialog-title"
                aria-describedby={
                    detail
                        ? "app-dialog-description app-dialog-detail"
                        : "app-dialog-description"
                }
                onMouseDown={(event) => event.stopPropagation()}
            >
                <span className="app-dialog-icon" aria-hidden="true">
                    <DialogIcon size={23} />
                </span>
                <div className="app-dialog-copy">
                    <span className="app-dialog-kicker">操作确认</span>
                    <h2 id="app-dialog-title">{title}</h2>
                    <p id="app-dialog-description">{description}</p>
                    {detail && <small id="app-dialog-detail">{detail}</small>}
                </div>
                <div className="app-dialog-actions">
                    <button
                        ref={cancelButtonRef}
                        className="app-dialog-cancel"
                        type="button"
                        onClick={onCancel}
                    >
                        取消
                    </button>
                    <button
                        className="app-dialog-confirm"
                        type="button"
                        onClick={onConfirm}
                    >
                        {confirmLabel}
                    </button>
                </div>
            </section>
        </div>
    );
}

export function AppNotice({
    message,
    tone = "info",
    onClose,
}: AppNoticeProps) {
    const NoticeIcon = tone === "error" ? AlertTriangle : Info;

    return (
        <div
            className={`app-notice ${tone}`}
            role={tone === "error" ? "alert" : "status"}
        >
            <NoticeIcon size={17} />
            <span>{message}</span>
            <button type="button" onClick={onClose} aria-label="关闭提示">
                <X size={15} />
            </button>
        </div>
    );
}
