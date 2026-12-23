import { useEffect, useRef, useState } from "react";
import {
    AlertTriangle,
    FolderTree,
    Info,
    KeyRound,
    LoaderCircle,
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
    undo?: () => void;
    id: number;
    message: string;
    tone?: "info" | "error";
};

type AppNoticeProps = AppNoticeModel & {
    onClose: () => void;
};

type PassphraseDialogProps = {
    identityLabel: string;
    onCancel: () => void;
    onUnlock: (passphrase: string) => Promise<string | null>;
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

export function PassphraseDialog({
    identityLabel,
    onCancel,
    onUnlock,
}: PassphraseDialogProps) {
    const dialogRef = useRef<HTMLElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const onCancelRef = useRef(onCancel);
    const isUnlockingRef = useRef(false);
    const [passphrase, setPassphrase] = useState("");
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [isUnlocking, setIsUnlocking] = useState(false);

    useEffect(() => {
        onCancelRef.current = onCancel;
    }, [onCancel]);

    useEffect(() => {
        isUnlockingRef.current = isUnlocking;
    }, [isUnlocking]);

    useEffect(() => {
        const previousActiveElement = document.activeElement;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !isUnlockingRef.current) {
                onCancelRef.current();
                return;
            }

            if (event.key === "Tab") {
                const focusableElements = Array.from(
                    dialogRef.current?.querySelectorAll<HTMLElement>(
                        "input, button:not(:disabled)",
                    ) ?? [],
                );
                const firstElement = focusableElements[0];
                const lastElement =
                    focusableElements[focusableElements.length - 1];
                if (
                    event.shiftKey &&
                    document.activeElement === firstElement
                ) {
                    event.preventDefault();
                    lastElement?.focus();
                } else if (
                    !event.shiftKey &&
                    document.activeElement === lastElement
                ) {
                    event.preventDefault();
                    firstElement?.focus();
                }
            }
        };

        inputRef.current?.focus();
        document.addEventListener("keydown", handleKeyDown);
        return () => {
            document.removeEventListener("keydown", handleKeyDown);
            if (previousActiveElement instanceof HTMLElement) {
                previousActiveElement.focus();
            }
        };
    }, []);

    async function handleSubmit() {
        if (!passphrase || isUnlocking) {
            return;
        }

        const currentPassphrase = passphrase;
        setPassphrase("");
        isUnlockingRef.current = true;
        setIsUnlocking(true);
        setErrorMessage(null);
        try {
            const message = await onUnlock(currentPassphrase);
            if (message) {
                setErrorMessage(message);
                requestAnimationFrame(() => inputRef.current?.focus());
            }
        } catch {
            setErrorMessage("无法解锁私钥，请重试");
            requestAnimationFrame(() => inputRef.current?.focus());
        } finally {
            isUnlockingRef.current = false;
            setIsUnlocking(false);
        }
    }

    return (
        <div
            className="app-dialog-layer"
            onMouseDown={() => {
                if (!isUnlocking) {
                    onCancel();
                }
            }}
        >
            <section
                ref={dialogRef}
                className="app-dialog passphrase-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="passphrase-dialog-title"
                aria-describedby="passphrase-dialog-description"
                onMouseDown={(event) => event.stopPropagation()}
            >
                <span className="app-dialog-icon" aria-hidden="true">
                    <KeyRound size={22} />
                </span>
                <div className="app-dialog-copy">
                    <h2 id="passphrase-dialog-title">输入私钥口令</h2>
                    <p id="passphrase-dialog-description">
                        {identityLabel} 已加密。口令仅在本次运行的内存中使用，不会保存，也不会发送给远端设备。
                    </p>
                    <input
                        ref={inputRef}
                        className="passphrase-input"
                        type="password"
                        value={passphrase}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="私钥口令"
                        aria-label="私钥口令"
                        aria-invalid={Boolean(errorMessage)}
                        aria-describedby={
                            errorMessage ? "passphrase-dialog-error" : undefined
                        }
                        disabled={isUnlocking}
                        onChange={(event) => {
                            setPassphrase(event.target.value);
                            setErrorMessage(null);
                        }}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") {
                                event.preventDefault();
                                void handleSubmit();
                            }
                        }}
                    />
                    {errorMessage && (
                        <small
                            id="passphrase-dialog-error"
                            className="passphrase-error"
                            role="alert"
                        >
                            {errorMessage}
                        </small>
                    )}
                </div>
                <div className="app-dialog-actions">
                    <button
                        className="app-dialog-cancel"
                        type="button"
                        onClick={onCancel}
                        disabled={isUnlocking}
                    >
                        取消
                    </button>
                    <button
                        className="app-dialog-confirm"
                        type="button"
                        onClick={() => void handleSubmit()}
                        disabled={!passphrase || isUnlocking}
                    >
                        {isUnlocking && <LoaderCircle size={14} />}
                        {isUnlocking ? "解锁中" : "解锁"}
                    </button>
                </div>
            </section>
        </div>
    );
}

export function AppNotice({
    undo,
    message,
    tone = "info",
    onClose,
}: AppNoticeProps) {
    const NoticeIcon = tone === "error" ? AlertTriangle : Info;

    return (
        <div
            className={`app-notice ${tone}${undo ? " with-undo" : ""}`}
            role={tone === "error" ? "alert" : "status"}
        >
            <NoticeIcon size={17} />
            <span>{message}</span>
            {undo && <button type="button" className="undo-button" title="撤销 · Ctrl / ⌘ + Z" onClick={undo}>撤销</button>}
            <button type="button" onClick={onClose} aria-label="关闭提示">
                <X size={15} />
            </button>
        </div>
    );
}
