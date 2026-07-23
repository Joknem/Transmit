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
    return (
        <div className="target-config-layer" role="presentation">
            <button
                className="target-config-backdrop"
                type="button"
                aria-label="关闭 SSH 导入面板"
                onClick={onClose}
            />
            <aside
                className="target-config-panel ssh-import-panel"
                role="dialog"
                aria-modal="true"
                aria-labelledby="ssh-import-title"
            >
                <header className="target-config-header">
                    <div>
                        <span>一次性读取 ~/.ssh/config</span>
                        <h2 id="ssh-import-title">选择要导入的设备</h2>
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

                <p className="target-config-notice">
                    导入后设备会写入 Transmit 的 JSON 配置。以后查看、编辑和删除设备都不会再次读取 SSH 配置。
                </p>

                <div className="ssh-candidate-list">
                    {candidates.map((device) => (
                        <button
                            className="ssh-candidate-item"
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

                <footer className="target-config-actions">
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={onClose}
                    >
                        关闭
                    </button>
                </footer>
            </aside>
        </div>
    );
}
