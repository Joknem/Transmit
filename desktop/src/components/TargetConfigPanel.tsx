import { useEffect, useState } from "react";
import {
    Check,
    ChevronDown,
    Fingerprint,
    KeyRound,
    LoaderCircle,
    Save,
    ShieldCheck,
    Trash2,
    X,
} from "lucide-react";
import type {
    CreateTargetRequest,
    SshAuthenticationRequest,
    SshAuthenticationResponse,
    SshIdentitySummary,
    TargetType,
} from "../../electron/ipc";
import type { Device } from "../types";

export type TargetConfigMode = "create" | "edit" | "import";

type TargetConfigPanelProps = {
    mode: TargetConfigMode;
    device?: Device;
    isSaving: boolean;
    errorMessage: string | null;
    onClose: () => void;
    onSave: (request: CreateTargetRequest) => void;
    onDelete?: () => void;
};

type TargetConfigForm = {
    name: string;
    host: string;
    port: string;
    username: string;
    identityFile: string;
    hostKeyFingerprint: string;
    dest: string;
    type: TargetType;
};

type AuthViewStatus =
    | "idle"
    | "trusted"
    | "checking"
    | "untrusted"
    | "authentication-failed"
    | "authorizing"
    | "connected"
    | "host-mismatch"
    | "error";

const targetTypeOptions: Array<{ value: TargetType; label: string }> = [
    { value: "pc", label: "电脑" },
    { value: "nas", label: "NAS" },
    { value: "smartphone", label: "手机" },
];

function getFormFromDevice(device?: Device): TargetConfigForm {
    return {
        name: device?.name ?? "",
        host: device?.host ?? "",
        port: device?.port === undefined ? "" : String(device.port),
        username: device?.username ?? "",
        identityFile: device?.identityFile ?? "",
        hostKeyFingerprint: device?.hostKeyFingerprint ?? "",
        dest: device?.dest ?? "",
        type: device?.type ?? "pc",
    };
}

function getIdentityLabel(identityFile: string) {
    const parts = identityFile.split(/[\\/]/);
    return parts[parts.length - 1] || identityFile;
}

function parsePort(portText: string) {
    return portText.trim() === "" ? undefined : Number(portText.trim());
}

export function TargetConfigPanel({
    mode,
    device,
    isSaving,
    errorMessage,
    onClose,
    onSave,
    onDelete,
}: TargetConfigPanelProps) {
    const [form, setForm] = useState<TargetConfigForm>(() =>
        getFormFromDevice(device),
    );
    const [localError, setLocalError] = useState<string | null>(null);
    const [authStatus, setAuthStatus] = useState<AuthViewStatus>(() =>
        device?.hostKeyFingerprint ? "trusted" : "idle",
    );
    const [authMessage, setAuthMessage] = useState(
        device?.hostKeyFingerprint
            ? "主机身份已保存，可测试当前密钥"
            : "连接时先确认设备身份，再验证密钥",
    );
    const [observedFingerprint, setObservedFingerprint] = useState<string>();
    const [identity, setIdentity] = useState<SshIdentitySummary>();
    const [password, setPassword] = useState("");
    const [showAuthDetails, setShowAuthDetails] = useState(
        () => mode !== "edit" || !device?.hostKeyFingerprint,
    );

    const isAuthBusy =
        authStatus === "checking" || authStatus === "authorizing";

    useEffect(() => {
        const nextForm = getFormFromDevice(device);
        setForm(nextForm);
        setLocalError(null);
        setAuthStatus(nextForm.hostKeyFingerprint ? "trusted" : "idle");
        setAuthMessage(
            nextForm.hostKeyFingerprint
                ? "主机身份已保存，可测试当前密钥"
                : "连接时先确认设备身份，再验证密钥",
        );
        setObservedFingerprint(undefined);
        setIdentity(undefined);
        setPassword("");
        setShowAuthDetails(mode !== "edit" || !device?.hostKeyFingerprint);
    }, [device, mode]);

    function resetAuthentication(hostChanged = false) {
        setAuthStatus(
            !hostChanged && form.hostKeyFingerprint ? "trusted" : "idle",
        );
        setAuthMessage(
            !hostChanged && form.hostKeyFingerprint
                ? "主机身份已保存，可重新测试密钥"
                : "连接信息已变化，请重新验证",
        );
        setObservedFingerprint(undefined);
        setPassword("");
    }

    function updateForm<K extends keyof TargetConfigForm>(
        key: K,
        value: TargetConfigForm[K],
    ) {
        const hostChanged = key === "host" || key === "port";
        setForm((currentForm) => ({
            ...currentForm,
            [key]: value,
            ...(hostChanged ? { hostKeyFingerprint: "" } : {}),
        }));
        if (hostChanged || key === "username") {
            resetAuthentication(hostChanged);
            setShowAuthDetails(true);
        }
        setLocalError(null);
    }

    function getAuthenticationRequest(
        hostKeyFingerprint = form.hostKeyFingerprint,
    ): SshAuthenticationRequest | null {
        const host = form.host.trim();
        const port = parsePort(form.port);
        if (!host) {
            setLocalError("请先填写 Host");
            return null;
        }
        if (
            port !== undefined &&
            (!Number.isInteger(port) || port < 1 || port > 65535)
        ) {
            setLocalError("端口必须在 1 到 65535 之间");
            return null;
        }
        return {
            host,
            port,
            username: form.username.trim() || undefined,
            identityFile: form.identityFile.trim() || undefined,
            hostKeyFingerprint: hostKeyFingerprint || undefined,
        };
    }

    function applyAuthenticationResponse(response: SshAuthenticationResponse) {
        if (response.hostKeyFingerprint) {
            setObservedFingerprint(response.hostKeyFingerprint);
        }
        if (response.identity) {
            setIdentity(response.identity);
            setForm((currentForm) => ({
                ...currentForm,
                identityFile: response.identity?.identityFile ?? "",
            }));
        }
        setAuthMessage(response.message ?? "SSH 鉴权失败");
        setAuthStatus(
            response.status === "host-untrusted"
                ? "untrusted"
                : response.status,
        );
        if (!response.ok || response.status !== "connected") {
            setShowAuthDetails(true);
        }

        if (response.ok && response.status === "connected") {
            setForm((currentForm) => ({
                ...currentForm,
                hostKeyFingerprint:
                    response.hostKeyFingerprint ??
                    currentForm.hostKeyFingerprint,
            }));
        }
    }

    async function handlePickIdentity() {
        if (isAuthBusy || isSaving) {
            return;
        }
        try {
            const response = await window.transmit?.pickSshIdentity();
            if (!response?.ok) {
                if (response?.message) {
                    setAuthStatus("error");
                    setAuthMessage(response.message);
                }
                return;
            }
            setIdentity(response.identity);
            setForm((currentForm) => ({
                ...currentForm,
                identityFile: response.identity?.identityFile ?? "",
            }));
            setAuthStatus(form.hostKeyFingerprint ? "trusted" : "idle");
            setAuthMessage("密钥已选择，点击测试连接完成验证");
            setPassword("");
        } catch (error) {
            console.log("选择 SSH 密钥失败", error);
            setAuthStatus("error");
            setAuthMessage("无法读取所选 SSH 密钥");
        }
    }

    async function handleTestAuthentication(
        trustedFingerprint = form.hostKeyFingerprint,
    ) {
        const request = getAuthenticationRequest(trustedFingerprint);
        if (!request || isAuthBusy) {
            return;
        }

        setAuthStatus("checking");
        setAuthMessage("正在建立安全连接…");
        setLocalError(null);
        try {
            const response = await window.transmit?.testSshAuthentication(
                request,
            );
            if (!response) {
                throw new Error("鉴权服务不可用");
            }
            applyAuthenticationResponse(response);
        } catch (error) {
            console.log("测试 SSH 鉴权失败", error);
            setAuthStatus("error");
            setAuthMessage("无法完成 SSH 鉴权测试");
        }
    }

    function handleTrustHost() {
        if (!observedFingerprint) {
            return;
        }
        setForm((currentForm) => ({
            ...currentForm,
            hostKeyFingerprint: observedFingerprint,
        }));
        void handleTestAuthentication(observedFingerprint);
    }

    async function handleAuthorizeKey() {
        const request = getAuthenticationRequest();
        if (!request || !password || isAuthBusy) {
            if (!password) {
                setAuthMessage("请输入一次远端登录密码");
            }
            return;
        }

        setAuthStatus("authorizing");
        setAuthMessage("正在安全写入公钥并复验…");
        try {
            const response = await window.transmit?.authorizeSshKey({
                ...request,
                password,
            });
            setPassword("");
            if (!response) {
                throw new Error("授权服务不可用");
            }
            applyAuthenticationResponse(response);
        } catch (error) {
            setPassword("");
            console.log("SSH 公钥授权失败", error);
            setAuthStatus("authentication-failed");
            setAuthMessage("授权失败，请检查密码和远端 SSH 设置");
        }
    }

    function handleSubmit() {
        const name = form.name.trim();
        const host = form.host.trim();
        const port = parsePort(form.port);
        const username = form.username.trim();
        const identityFile = form.identityFile.trim();
        const dest = form.dest.trim();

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
            name,
            host,
            port,
            username: username || undefined,
            identityFile: identityFile || undefined,
            hostKeyFingerprint: form.hostKeyFingerprint || undefined,
            dest: dest || undefined,
            type: form.type,
        });
    }

    const currentError = localError ?? errorMessage;
    const panelTitle = {
        create: "添加远程设备",
        edit: device?.name ?? "编辑远程设备",
        import: device?.name ?? "导入 SSH 设备",
    }[mode];
    const panelEyebrow = {
        create: "手动设备",
        edit: "目标配置",
        import: "从 SSH 配置导入",
    }[mode];
    const saveText = mode === "create" ? "添加设备" : "保存";
    const authStatusText: Record<AuthViewStatus, string> = {
        idle: "未验证",
        trusted: "已信任",
        checking: "连接中",
        untrusted: "待确认",
        "authentication-failed": "待授权",
        authorizing: "授权中",
        connected: "连接正常",
        "host-mismatch": "身份变化",
        error: "连接异常",
    };

    return (
        <div className="target-config-layer" role="presentation">
            <button
                className="target-config-backdrop"
                type="button"
                aria-label="关闭配置面板"
                onClick={onClose}
                disabled={isSaving || isAuthBusy}
            />
            <aside
                className="target-config-panel"
                role="dialog"
                aria-modal="true"
                aria-labelledby="target-config-title"
            >
                <header className="target-config-header">
                    <div>
                        <span>{panelEyebrow}</span>
                        <h2 id="target-config-title">{panelTitle}</h2>
                    </div>
                    <button
                        className="icon-button"
                        type="button"
                        aria-label="关闭配置面板"
                        onClick={onClose}
                        disabled={isSaving || isAuthBusy}
                    >
                        <X size={18} />
                    </button>
                </header>

                {mode === "import" && (
                    <p className="target-config-notice">
                        已读取 SSH config。确认连接后保存为独立设备。
                    </p>
                )}

                <div className="target-config-body">
                    <label className="config-field">
                        <span>设备名称</span>
                        <input
                            value={form.name}
                            onChange={(event) =>
                                updateForm("name", event.target.value)
                            }
                            placeholder="Macbook"
                        />
                    </label>

                    <div className="config-field-row host-row">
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
                        <label className="config-field port-field">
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
                    </div>

                    <div className="config-field-row">
                        <label className="config-field">
                            <span>用户名</span>
                            <input
                                value={form.username}
                                onChange={(event) =>
                                    updateForm("username", event.target.value)
                                }
                                placeholder="例如 joknem"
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
                    </div>

                    <section className={`ssh-auth-card ${authStatus}`}>
                        <div className="ssh-auth-heading">
                            <span className="ssh-auth-icon">
                                {authStatus === "connected" ? (
                                    <ShieldCheck size={19} />
                                ) : (
                                    <KeyRound size={19} />
                                )}
                            </span>
                            <div>
                                <strong>SSH 鉴权</strong>
                                <small>{authMessage}</small>
                            </div>
                            <span className="ssh-auth-status">
                                {isAuthBusy && <LoaderCircle size={12} />}
                                {authStatusText[authStatus]}
                            </span>
                            <button
                                className={
                                    showAuthDetails
                                        ? "ssh-auth-toggle expanded"
                                        : "ssh-auth-toggle"
                                }
                                type="button"
                                aria-label={
                                    showAuthDetails
                                        ? "收起 SSH 鉴权详情"
                                        : "展开 SSH 鉴权详情"
                                }
                                onClick={() =>
                                    setShowAuthDetails(!showAuthDetails)
                                }
                            >
                                <ChevronDown size={16} />
                            </button>
                        </div>

                        {showAuthDetails && (
                        <div className="ssh-auth-details">
                        <div className="ssh-identity-row">
                            <div>
                                <span>身份密钥</span>
                                <strong>
                                    {identity?.label ??
                                        (form.identityFile
                                            ? getIdentityLabel(
                                                  form.identityFile,
                                              )
                                            : "自动选择本机密钥")}
                                </strong>
                                {identity?.fingerprint && (
                                    <small>{identity.fingerprint}</small>
                                )}
                            </div>
                            <button
                                type="button"
                                onClick={handlePickIdentity}
                                disabled={isAuthBusy || isSaving}
                            >
                                选择
                            </button>
                        </div>

                        {authStatus === "untrusted" &&
                            observedFingerprint && (
                                <div className="host-fingerprint-card">
                                    <Fingerprint size={18} />
                                    <div>
                                        <span>首次连接，请核对主机指纹</span>
                                        <code>{observedFingerprint}</code>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={handleTrustHost}
                                    >
                                        确认
                                    </button>
                                </div>
                            )}

                        {authStatus === "authentication-failed" && (
                            <div className="ssh-password-row">
                                <label>
                                    <span>远端密码仅用于本次授权</span>
                                    <input
                                        type="password"
                                        value={password}
                                        autoComplete="current-password"
                                        onChange={(event) =>
                                            setPassword(event.target.value)
                                        }
                                        onKeyDown={(event) => {
                                            if (event.key === "Enter") {
                                                void handleAuthorizeKey();
                                            }
                                        }}
                                        placeholder="输入一次登录密码"
                                    />
                                </label>
                                <button
                                    type="button"
                                    onClick={() => void handleAuthorizeKey()}
                                    disabled={!password}
                                >
                                    授权公钥
                                </button>
                            </div>
                        )}

                        <div className="ssh-auth-actions">
                            <span>
                                {authStatus === "connected" && (
                                    <>
                                        <Check size={14} /> 密码不会保存
                                    </>
                                )}
                            </span>
                            {authStatus !== "untrusted" &&
                                authStatus !== "authentication-failed" && (
                                    <button
                                        type="button"
                                        onClick={() =>
                                            void handleTestAuthentication()
                                        }
                                        disabled={isAuthBusy || isSaving}
                                    >
                                        {authStatus === "connected"
                                            ? "重新测试"
                                            : "测试连接"}
                                    </button>
                                )}
                        </div>
                        </div>
                        )}
                    </section>

                    <label className="config-field compact-field">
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
                                <option key={option.value} value={option.value}>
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
                    {mode === "edit" && onDelete && (
                        <button
                            className="delete-button"
                            type="button"
                            onClick={onDelete}
                            disabled={isSaving || isAuthBusy}
                        >
                            <Trash2 size={16} />
                            删除设备
                        </button>
                    )}
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={onClose}
                        disabled={isSaving || isAuthBusy}
                    >
                        取消
                    </button>
                    <button
                        className="primary-button"
                        type="button"
                        onClick={handleSubmit}
                        disabled={isSaving || isAuthBusy}
                    >
                        <Save size={17} />
                        {isSaving ? "处理中" : saveText}
                    </button>
                </footer>
            </aside>
        </div>
    );
}
