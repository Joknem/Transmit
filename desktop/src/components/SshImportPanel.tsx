import { usePanelFocus } from "./usePanelFocus";
import { KeyRound, Server, X } from "lucide-react";
import type { Device } from "../types";

type SshImportPanelProps = {
    candidates: Device[];
    errorMessage: string | null;
    onClose: () => void;
    onSelect: (device: Device) => void;
};

export function SshImportPanel({
    candidates,
    errorMessage,
    onClose,
    onSelect,
}: SshImportPanelProps) {
    const panelFocus = usePanelFocus(onClose);
    return (
        <div className="target-config-layer" role="presentation">
            <button
                className="target-config-backdrop"
                tabIndex={-1}
                type="button"
                aria-label="关闭 SSH 导入面板"
                onClick={onClose}
            />
            <aside
                {...panelFocus}
                className="target-config-panel ssh-import-panel"
                role="dialog"
                aria-modal="true"
                aria-labelledby="ssh-import-title"
            >
                <header className="target-config-header">
                    <div>
                        <h2 id="ssh-import-title">从 SSH 导入</h2>
                        <span>~/.ssh/config</span>
                    </div>
                    <button
                        className="icon-button"
                        type="button"
                        aria-label="关闭 SSH 导入面板"
                        onClick={onClose}
                    >
                        <X size={18} />
                    </button>
                </header>

                <div className="ssh-candidate-list">
                    {candidates.map((device) => (
                        <button
                            className="ssh-candidate-item"
                            title={device.detail}
                            type="button"
                            key={device.id}
                            onClick={() => onSelect(device)}
                        >
                            <span className="ssh-candidate-icon">
                                <Server size={20} />
                            </span>
                            <span className="ssh-candidate-copy">
                                <strong>{device.name}</strong>
                                <small>{device.detail}</small>
                            </span>
                            <span className="ssh-candidate-action">
                                <KeyRound size={15} />
                                导入
                            </span>
                        </button>
                    ))}

                    {candidates.length === 0 && !errorMessage && (
                        <div className="ssh-candidate-empty">
                            没有可导入的新 SSH 设备
                        </div>
                    )}
                </div>

                {errorMessage && (
                    <p className="target-config-error">{errorMessage}</p>
                )}

            </aside>
        </div>
    );
}
