import { useEffect, useRef, useState } from "react";
import {
    Check,
    ChevronDown,
    Fingerprint,
    FolderCheck,
    FolderPlus,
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
    SshIdentityAccessResponse,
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
    | "passphrase-required"
    | "authorizing"
    | "connected"
    | "host-mismatch"
    | "error";

type DestinationCheckState =
    | "idle"
    | "checking"
    | "exists"
    | "missing"
    | "creating"
    | "created"
    | "not-directory"
    | "error";

type PendingIdentityAction =
    | { kind: "selection" }
    | { kind: "test"; trustedFingerprint?: string }
    | { kind: "destination"; createIfMissing: boolean };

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
    const [pendingIdentityAction, setPendingIdentityAction] =
        useState<PendingIdentityAction>();
    const [identityPassphrase, setIdentityPassphrase] = useState("");
    const [identityUnlockError, setIdentityUnlockError] = useState<string>();
    const [isUnlockingIdentity, setIsUnlockingIdentity] = useState(false);
    const [destinationState, setDestinationState] =
        useState<DestinationCheckState>("idle");
    const [destinationMessage, setDestinationMessage] = useState<string>();
    const authAttemptRef = useRef(0);
    const destinationAttemptRef = useRef(0);
    const [showAuthDetails, setShowAuthDetails] = useState(
        () => mode !== "edit" || !device?.hostKeyFingerprint,
    );

    const isAuthBusy =
        authStatus === "checking" ||
        authStatus === "authorizing" ||
        isUnlockingIdentity;
    const isDestinationBusy =
        destinationState === "checking" || destinationState === "creating";
    const isOperationBusy = isSaving || isAuthBusy || isDestinationBusy;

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
        setPendingIdentityAction(undefined);
        setIdentityPassphrase("");
        setIdentityUnlockError(undefined);
        setIsUnlockingIdentity(false);
        setDestinationState("idle");
        setDestinationMessage(undefined);
        authAttemptRef.current += 1;
        destinationAttemptRef.current += 1;
        setShowAuthDetails(mode !== "edit" || !device?.hostKeyFingerprint);
    }, [device, mode]);

    function resetAuthentication(hostChanged = false) {
        authAttemptRef.current += 1;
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
        setPendingIdentityAction(undefined);
        setIdentityPassphrase("");
        setIdentityUnlockError(undefined);
    }

    function resetDestinationCheck() {
        destinationAttemptRef.current += 1;
        setDestinationState("idle");
        setDestinationMessage(undefined);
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
        if (
            key === "host" ||
            key === "port" ||
            key === "username" ||
            key === "identityFile" ||
            key === "hostKeyFingerprint" ||
            key === "dest"
        ) {
            resetDestinationCheck();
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

    function applyIdentityAccessResponse(
        response: SshIdentityAccessResponse,
    ) {
        const identityFile =
            response.identity?.identityFile ?? response.identityFile;
        if (response.identity) {
            setIdentity(response.identity);
        }
        if (identityFile) {
            setForm((currentForm) => ({
                ...currentForm,
                identityFile,
            }));
            resetDestinationCheck();
        }
    }

    function requestIdentityPassphrase(
        identityFile: string,
        action: PendingIdentityAction,
        message = "私钥已加密，请先输入口令",
    ) {
        setForm((currentForm) => ({
            ...currentForm,
            identityFile,
        }));
        setIdentity(undefined);
        setPendingIdentityAction(action);
        setIdentityPassphrase("");
        setIdentityUnlockError(undefined);
        setAuthStatus("passphrase-required");
        setAuthMessage(message);
        setShowAuthDetails(true);
        resetDestinationCheck();
    }

    async function ensureIdentityForAction(action: PendingIdentityAction) {
        const identityFile = form.identityFile.trim();
        const authGeneration = authAttemptRef.current;

        try {
            const response = await window.transmit?.getSshIdentityStatus(
                identityFile ? { identityFile } : {},
            );
            if (!response) {
                throw new Error("私钥状态服务不可用");
            }
            if (authAttemptRef.current !== authGeneration) {
                return false;
            }
            if (response.ok && response.status === "ready") {
                applyIdentityAccessResponse(response);
                return true;
            }
            if (response.status === "passphrase-required") {
                const unlockIdentityFile =
                    response.identityFile ?? identityFile;
                if (!unlockIdentityFile) {
                    setAuthStatus("error");
                    setAuthMessage("无法确定需要解锁的 SSH 私钥");
                    setShowAuthDetails(true);
                    return false;
                }
                requestIdentityPassphrase(
                    unlockIdentityFile,
                    action,
                    response.message,
                );
                return false;
            }
            setAuthStatus("error");
            setAuthMessage(response.message ?? "无法读取 SSH 私钥");
            setShowAuthDetails(true);
            return false;
        } catch (error) {
            if (authAttemptRef.current !== authGeneration) {
                return false;
            }
            console.log("检查 SSH 私钥失败", error);
            setAuthStatus("error");
            setAuthMessage("无法检查 SSH 私钥");
            setShowAuthDetails(true);
            return false;
        }
    }

    function applyAuthenticationResponse(response: SshAuthenticationResponse) {
        if (response.hostKeyFingerprint) {
            setObservedFingerprint(response.hostKeyFingerprint);
        }
        const responseIdentityFile =
            response.identity?.identityFile ?? response.identityFile;
        if (response.identity) {
            setIdentity(response.identity);
        }
        if (responseIdentityFile) {
            setForm((currentForm) => ({
                ...currentForm,
                identityFile: responseIdentityFile,
            }));
            resetDestinationCheck();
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
            resetDestinationCheck();
        }
    }

    async function handlePickIdentity() {
        if (isOperationBusy) {
            return;
        }
        setPendingIdentityAction(undefined);
        setIdentityPassphrase("");
        setIdentityUnlockError(undefined);
        try {
            const response = await window.transmit?.pickSshIdentity();
            if (!response) {
                throw new Error("选择 SSH 密钥服务不可用");
            }
            if (
                response.status === "passphrase-required" &&
                response.identityFile
            ) {
                requestIdentityPassphrase(
                    response.identityFile,
                    { kind: "selection" },
                    response.message,
                );
                return;
            }
            if (!response.ok || response.status !== "ready") {
                if (response?.message) {
                    setAuthStatus("error");
                    setAuthMessage(response.message);
                }
                return;
            }
            applyIdentityAccessResponse(response);
            setAuthStatus(form.hostKeyFingerprint ? "trusted" : "idle");
            setAuthMessage("密钥已选择，点击测试连接完成验证");
            setPassword("");
        } catch (error) {
            console.log("选择 SSH 密钥失败", error);
            setAuthStatus("error");
            setAuthMessage("无法读取所选 SSH 密钥");
        }
    }

    async function runAuthenticationTest(
        trustedFingerprint = form.hostKeyFingerprint,
    ) {
        const request = getAuthenticationRequest(trustedFingerprint);
        if (!request || isAuthBusy) {
            return;
        }

        const attempt = authAttemptRef.current + 1;
        authAttemptRef.current = attempt;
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
            if (authAttemptRef.current !== attempt) {
                return;
            }
            if (response.status === "passphrase-required") {
                const identityFile =
                    response.identityFile ??
                    response.identity?.identityFile ??
                    form.identityFile.trim();
                if (identityFile) {
                    requestIdentityPassphrase(identityFile, {
                        kind: "test",
                        trustedFingerprint,
                    });
                    return;
                }
            }
            applyAuthenticationResponse(response);
        } catch (error) {
            if (authAttemptRef.current !== attempt) {
                return;
            }
            console.log("测试 SSH 鉴权失败", error);
            setAuthStatus("error");
            setAuthMessage("无法完成 SSH 鉴权测试");
        }
    }

    async function handleTestAuthentication(
        trustedFingerprint = form.hostKeyFingerprint,
    ) {
        if (isOperationBusy) {
            return;
        }
        if (!getAuthenticationRequest(trustedFingerprint)) {
            return;
        }
        if (
            !(await ensureIdentityForAction({
                kind: "test",
                trustedFingerprint,
            }))
        ) {
            return;
        }
        await runAuthenticationTest(trustedFingerprint);
    }

    function cancelIdentityPassphrase() {
        setPendingIdentityAction(undefined);
        setIdentityPassphrase("");
        setIdentityUnlockError(undefined);
        setAuthStatus(form.hostKeyFingerprint ? "trusted" : "idle");
        setAuthMessage(
            form.hostKeyFingerprint
                ? "主机身份已保存，私钥仍需解锁"
                : "私钥仍需解锁后才能测试连接",
        );
    }

    async function handleUnlockIdentity() {
        const action = pendingIdentityAction;
        const identityFile = form.identityFile.trim();
        if (!action || !identityFile || !identityPassphrase) {
            return;
        }

        const currentPassphrase = identityPassphrase;
        const authGeneration = authAttemptRef.current;
        setIdentityPassphrase("");
        setIsUnlockingIdentity(true);
        setIdentityUnlockError(undefined);
        try {
            const response = await window.transmit?.unlockSshIdentity({
                identityFile,
                passphrase: currentPassphrase,
            });
            if (authAttemptRef.current !== authGeneration) {
                return;
            }
            if (!response?.ok || response.status !== "ready") {
                setIdentityUnlockError(
                    response?.message ?? "私钥口令不正确",
                );
                return;
            }

            applyIdentityAccessResponse(response);
            setPendingIdentityAction(undefined);
            setAuthStatus(form.hostKeyFingerprint ? "trusted" : "idle");
            setAuthMessage("私钥已在本次运行中解锁");

            if (action.kind === "test") {
                void runAuthenticationTest(action.trustedFingerprint);
            } else if (action.kind === "destination") {
                void runPrepareRemoteDestination(action.createIfMissing);
            }
        } catch (error) {
            if (authAttemptRef.current !== authGeneration) {
                return;
            }
            console.log("解锁 SSH 私钥失败", error);
            setIdentityUnlockError("无法解锁私钥，请重试");
        } finally {
            setIsUnlockingIdentity(false);
        }
    }

    async function runPrepareRemoteDestination(createIfMissing: boolean) {
        const request = getAuthenticationRequest();
        if (!request || isDestinationBusy) {
            return;
        }

        const attempt = destinationAttemptRef.current + 1;
        destinationAttemptRef.current = attempt;
        setDestinationState(createIfMissing ? "creating" : "checking");
        setDestinationMessage(
            createIfMissing ? "正在创建目标目录…" : "正在检查目标目录…",
        );
        setLocalError(null);
        try {
            const response = await window.transmit?.prepareRemoteDestination({
                ...request,
                destination: form.dest.trim() || undefined,
                createIfMissing,
            });
            if (!response) {
                throw new Error("目标目录服务不可用");
            }
            if (destinationAttemptRef.current !== attempt) {
                return;
            }
            const responseIdentityFile = response.identityFile;
            if (responseIdentityFile) {
                setForm((currentForm) => ({
                    ...currentForm,
                    identityFile: responseIdentityFile,
                }));
            }
            if (
                response.errorCode ===
                    "PRIVATE_KEY_PASSPHRASE_REQUIRED" &&
                responseIdentityFile
            ) {
                requestIdentityPassphrase(
                    responseIdentityFile,
                    { kind: "destination", createIfMissing },
                    response.message,
                );
                return;
            }
            if (!response.ok || response.state === "not-directory") {
                setDestinationState(
                    response.state === "not-directory"
                        ? "not-directory"
                        : "error",
                );
                setDestinationMessage(
                    response.message ?? "无法检查远端目标目录",
                );
                return;
            }

            const nextState = response.state ?? "exists";
            setDestinationState(nextState);
            setDestinationMessage(
                nextState === "missing"
                    ? "目录不存在"
                    : nextState === "created"
                      ? "目录已创建"
                      : "目录存在",
            );
        } catch (error) {
            if (destinationAttemptRef.current !== attempt) {
                return;
            }
            console.log("检查远端目标目录失败", error);
            setDestinationState("error");
            setDestinationMessage("无法检查远端目标目录");
        }
    }

    async function handlePrepareRemoteDestination(createIfMissing: boolean) {
        if (isOperationBusy) {
            return;
        }
        if (!form.hostKeyFingerprint) {
            setDestinationState("error");
            setDestinationMessage("请先完成 SSH 鉴权");
            setShowAuthDetails(true);
            return;
        }
        if (!getAuthenticationRequest()) {
            return;
        }
        if (
            !(await ensureIdentityForAction({
                kind: "destination",
                createIfMissing,
            }))
        ) {
            return;
        }
        await runPrepareRemoteDestination(createIfMissing);
    }

    function handleTrustHost() {
        if (!observedFingerprint) {
            return;
        }
        setForm((currentForm) => ({
            ...currentForm,
            hostKeyFingerprint: observedFingerprint,
        }));
        resetDestinationCheck();
        void handleTestAuthentication(observedFingerprint);
    }

    async function handleAuthorizeKey() {
        const request = getAuthenticationRequest();
        if (!request || !password || isOperationBusy) {
            if (!password) {
                setAuthMessage("请输入一次远端登录密码");
            }
            return;
        }

        const attempt = authAttemptRef.current + 1;
        authAttemptRef.current = attempt;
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
            if (authAttemptRef.current !== attempt) {
                return;
            }
            applyAuthenticationResponse(response);
        } catch (error) {
            setPassword("");
            if (authAttemptRef.current !== attempt) {
                return;
            }
            console.log("SSH 公钥授权失败", error);
            setAuthStatus("authentication-failed");
            setAuthMessage("授权失败，请检查密码和远端 SSH 设置");
        }
    }

    function handleSubmit() {
        if (isOperationBusy) {
            return;
        }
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
        "passphrase-required": "待解锁",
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
                disabled={isOperationBusy}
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
                        disabled={isOperationBusy}
                    >
                        <X size={18} />
                    </button>
                </header>

                {mode === "import" && (
                    <p className="target-config-notice">
                        已读取 SSH config。确认连接后保存为独立设备。
                    </p>
                )}
                {mode === "edit" && device?.source === "ssh-import" && (
                    <p className="target-origin-note">
                        导入自 SSH 配置 · 已独立保存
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
                            placeholder="例如 办公电脑、家庭 NAS"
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
                                disabled={isOperationBusy}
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
                                disabled={isOperationBusy}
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
                                disabled={isOperationBusy}
                                placeholder="远端登录用户名"
                            />
                        </label>
                        <div className="config-field destination-config-field">
                            <div className="config-field-heading">
                                <label htmlFor="target-destination">
                                    目标目录
                                </label>
                                <button
                                    className={`destination-check-action ${destinationState}`}
                                    type="button"
                                    onClick={() =>
                                        void handlePrepareRemoteDestination(
                                            destinationState === "missing",
                                        )
                                    }
                                    disabled={
                                        !form.host.trim() ||
                                        !form.hostKeyFingerprint ||
                                        isOperationBusy
                                    }
                                    title={
                                        form.hostKeyFingerprint
                                            ? undefined
                                            : "请先完成 SSH 鉴权"
                                    }
                                >
                                    {isDestinationBusy ? (
                                        <LoaderCircle size={12} />
                                    ) : destinationState === "missing" ? (
                                        <FolderPlus size={12} />
                                    ) : (
                                        <FolderCheck size={12} />
                                    )}
                                    {destinationState === "missing"
                                        ? "创建"
                                        : isDestinationBusy
                                          ? destinationState === "creating"
                                              ? "创建中"
                                              : "检查中"
                                          : "检查"}
                                </button>
                            </div>
                            <input
                                id="target-destination"
                                value={form.dest}
                                onChange={(event) =>
                                    updateForm("dest", event.target.value)
                                }
                                disabled={isOperationBusy}
                                placeholder="留空则使用主目录 ~/"
                            />
                            {destinationState !== "idle" && (
                                <small
                                    className={`destination-check-message ${destinationState}`}
                                    role={
                                        destinationState === "error" ||
                                        destinationState === "not-directory"
                                            ? "alert"
                                            : "status"
                                    }
                                >
                                    {destinationMessage}
                                </small>
                            )}
                        </div>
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
                                disabled={isOperationBusy}
                            >
                                选择
                            </button>
                        </div>

                        {pendingIdentityAction && (
                            <div className="ssh-passphrase-unlock">
                                <div className="ssh-passphrase-copy">
                                    <strong>解锁私钥</strong>
                                    <small>
                                        {getIdentityLabel(form.identityFile)} ·
                                        仅在本次运行中使用，不保存也不发送远端
                                    </small>
                                </div>
                                <input
                                    type="password"
                                    value={identityPassphrase}
                                    autoComplete="off"
                                    spellCheck={false}
                                    placeholder="私钥口令"
                                    aria-label="私钥口令"
                                    aria-invalid={Boolean(identityUnlockError)}
                                    disabled={isUnlockingIdentity}
                                    onChange={(event) => {
                                        setIdentityPassphrase(
                                            event.target.value,
                                        );
                                        setIdentityUnlockError(undefined);
                                    }}
                                    onKeyDown={(event) => {
                                        if (event.key === "Enter") {
                                            event.preventDefault();
                                            void handleUnlockIdentity();
                                        }
                                    }}
                                />
                                <button
                                    className="ssh-passphrase-submit"
                                    type="button"
                                    onClick={() => void handleUnlockIdentity()}
                                    disabled={
                                        !identityPassphrase ||
                                        isUnlockingIdentity
                                    }
                                >
                                    {isUnlockingIdentity && (
                                        <LoaderCircle size={12} />
                                    )}
                                    {isUnlockingIdentity ? "解锁中" : "解锁"}
                                </button>
                                <button
                                    className="ssh-passphrase-cancel"
                                    type="button"
                                    onClick={cancelIdentityPassphrase}
                                    disabled={isUnlockingIdentity}
                                >
                                    取消
                                </button>
                                {identityUnlockError && (
                                    <small
                                        className="ssh-passphrase-error"
                                        role="alert"
                                    >
                                        {identityUnlockError}
                                    </small>
                                )}
                            </div>
                        )}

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
                                        disabled={isOperationBusy}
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
                                        disabled={isOperationBusy}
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
                                    disabled={!password || isOperationBusy}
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
                                        disabled={isOperationBusy}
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
                            disabled={isOperationBusy}
                        >
                            <Trash2 size={16} />
                            删除设备
                        </button>
                    )}
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={onClose}
                        disabled={isOperationBusy}
                    >
                        取消
                    </button>
                    <button
                        className="primary-button"
                        type="button"
                        onClick={handleSubmit}
                        disabled={isOperationBusy}
                    >
                        <Save size={17} />
                        {isSaving ? "处理中" : saveText}
                    </button>
                </footer>
            </aside>
        </div>
    );
}
