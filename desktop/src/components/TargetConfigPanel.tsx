import { useEffect, useState } from "react";
import { Save, X } from "lucide-react";
import type { TargetType, UpdateTargetRequest } from "../../electron/ipc";
import type { Device } from "../types";

type TargetConfigPanelProps = {
    device: Device;
    isSaving: boolean;
    errorMessage: string | null;
    onClose: () => void;
    onSave: (request: UpdateTargetRequest) => void;
};

type TargetConfigForm = {
    name: string;
    host: string;
    port: string;
    dest: string;
    type: TargetType;
};

const targetTypeOptions: Array<{ value: TargetType; label: string }> = [
    { value: "pc", label: "电脑" },
    { value: "nas", label: "NAS" },
    { value: "smartphone", label: "手机" },
];

function getFormFromDevice(device: Device): TargetConfigForm {
    return {
        name: device.name,
        host: device.host,
        port: device.port === undefined ? "" : String(device.port),
        dest: device.dest ?? "",
        type: device.type,
    };
}

export function TargetConfigPanel({
    device,
    isSaving,
    errorMessage,
    onClose,
    onSave,
}: TargetConfigPanelProps) {
    const [form, setForm] = useState<TargetConfigForm>(() =>
        getFormFromDevice(device),
    );
    const [localError, setLocalError] = useState<string | null>(null);

    useEffect(() => {
        setForm(getFormFromDevice(device));
        setLocalError(null);
    }, [device]);

    function updateForm<K extends keyof TargetConfigForm>(
        key: K,
        value: TargetConfigForm[K],
    ) {
        setForm((currentForm) => ({
            ...currentForm,
            [key]: value,
        }));
        setLocalError(null);
    }

    function handleSubmit() {
        const name = form.name.trim();
        const host = form.host.trim();
        const portText = form.port.trim();
        const dest = form.dest.trim();
        const port = portText === "" ? undefined : Number(portText);

        if (!name) {
            setLocalError("设备名称不能为空");
            return;
        }

        if (!host) {
            setLocalError("Host 不能为空");
            return;
        }

        if (
            port !== undefined &&
            (!Number.isInteger(port) || port < 1 || port > 65535)
        ) {
            setLocalError("端口必须在 1 到 65535 之间");
            return;
        }

        onSave({
            id: device.id,
            name,
            host,
            port,
            dest: dest || undefined,
            type: form.type,
        });
    }

    const currentError = localError ?? errorMessage;

    return (
        <div className="target-config-layer" role="presentation">
            <button
                className="target-config-backdrop"
                type="button"
                aria-label="关闭配置面板"
                onClick={onClose}
            />
            <aside
                className="target-config-panel"
                role="dialog"
                aria-modal="true"
                aria-labelledby="target-config-title"
            >
                <header className="target-config-header">
                    <div>
                        <span>目标配置</span>
                        <h2 id="target-config-title">{device.name}</h2>
                    </div>
                    <button
                        className="icon-button"
                        type="button"
                        aria-label="关闭配置面板"
                        onClick={onClose}
                    >
                        <X size={18} />
                    </button>
                </header>

                <div className="target-config-body">
                    <label className="config-field">
                        <span>设备名称</span>
                        <input
                            value={form.name}
                            onChange={(event) =>
                                updateForm("name", event.target.value)
                            }
                            placeholder="Transformer"
                        />
                    </label>

                    <label className="config-field">
                        <span>Host</span>
                        <input
                            value={form.host}
                            onChange={(event) =>
                                updateForm("host", event.target.value)
                            }
                            placeholder="192.168.1.10"
                        />
                    </label>

                    <label className="config-field">
                        <span>端口</span>
                        <input
                            value={form.port}
                            inputMode="numeric"
                            onChange={(event) =>
                                updateForm("port", event.target.value)
                            }
                            placeholder="22"
                        />
                    </label>

                    <label className="config-field">
                        <span>目标目录</span>
                        <input
                            value={form.dest}
                            onChange={(event) =>
                                updateForm("dest", event.target.value)
                            }
                            placeholder="~/inbox"
                        />
                    </label>

                    <label className="config-field">
                        <span>设备类型</span>
                        <select
                            value={form.type}
                            onChange={(event) =>
                                updateForm(
                                    "type",
                                    event.target.value as TargetType,
                                )
                            }
                        >
                            {targetTypeOptions.map((option) => (
                                <option
                                    key={option.value}
                                    value={option.value}
                                >
                                    {option.label}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>

                {currentError && (
                    <p className="target-config-error">{currentError}</p>
                )}

                <footer className="target-config-actions">
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={onClose}
                        disabled={isSaving}
                    >
                        取消
                    </button>
                    <button
                        className="primary-button"
                        type="button"
                        onClick={handleSubmit}
                        disabled={isSaving}
                    >
                        <Save size={17} />
                        {isSaving ? "保存中" : "保存"}
                    </button>
                </footer>
            </aside>
        </div>
    );
}
