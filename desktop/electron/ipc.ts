export type CloudAction =
    | { type: "status" | "invite" | "cancel" | "folder" | "sync" }
    | { type: "register"; invitation: string }
    | { type: "remove" | "approve"; id: string; code?: string };

export type PhoneSendRequest = { phone: string; ids: string[] };

export type CloudStatus = {
    receipts?: number;
    enrolled: boolean;
    origin?: string;
    name: string;
    folder: string;
    url?: string;
    expires?: number;
    error?: string;
    online: boolean;
    phones: { id: string; name: string; code: string | null; expires: number | null }[];
    progress?: { name: string; bytes: number; total: number };
    completed: number;
};

export type PhoneAction =
    | { type: "start"; address?: string }
    | { type: "choose-folder" | "stop" }
    | { type: "approve" | "reject"; code: string };

export type PhoneState = {
    phase: "waiting" | "pending" | "connected" | "expired" | "stopped" | "error";
    folder: string;
    networks: { name: string; address: string }[];
    address?: string;
    url?: string;
    expiresAt?: number;
    client?: { address: string; name: string; code: string };
    progress?: { name: string; bytes: number; total: number };
    completed: number;
    lastFile?: string;
    error?: string;
};

export type QuickShortcut = string;

export type DirectInboxSource = {
    peerId: string;
    inbox: string;
    custom: boolean;
    error?: string;
};

export type DirectInboxStatus = {
    sources: DirectInboxSource[];
    received: number;
    error?: string;
};

export type PeerSettings = {
    peerId: string;
    serverId: string;
    side: "A" | "B";
    inbox: string;
};

export type PeerDeliveryStatus = {
    key: string;
    title: string;
    state: "ready" | "received" | "held";
    outgoing: boolean;
};

export type PeerSyncResult = {
    deliveries: PeerDeliveryStatus[];
    message?: string;
};

export type PeerRoute = {
    endpointId: string;
    host: string;
    viaRelay: boolean;
};

export type TransferStatus =
    | "waiting"
    | "running"
    | "paused"
    | "interrupted"
    | "verifying"
    | "complete"
    | "failed"
    | "canceled";
export type TransferVerification = "size" | "sha256";
export type TransferErrorCode =
    | "AUTHENTICATION_FAILED"
    | "HOST_KEY_MISMATCH"
    | "DNS_LOOKUP_FAILED"
    | "CONNECTION_REFUSED"
    | "CONNECTION_TIMEOUT"
    | "CONNECTION_LOST"
    | "PRIVATE_KEY_UNREADABLE"
    | "PRIVATE_KEY_PASSPHRASE_REQUIRED"
    | "DESTINATION_NOT_FOUND"
    | "LOCAL_PERMISSION_DENIED"
    | "REMOTE_PERMISSION_DENIED"
    | "LOCAL_DISK_FULL"
    | "REMOTE_DISK_FULL"
    | "LOCAL_IO_ERROR"
    | "REMOTE_IO_ERROR"
    | "REMOTE_OPERATION_UNSUPPORTED"
    | "SOURCE_NOT_FOUND"
    | "SOURCE_CHANGED"
    | "INVALID_PATH"
    | "DESTINATION_CONFLICT"
    | "SIZE_MISMATCH"
    | "CHECKSUM_MISMATCH"
    | "TASK_CONFLICT"
    | "RESUME_STATE_INVALID"
    | "UNKNOWN";
export type TargetType = "pc" | "nas" | "smartphone";
export type TargetSource = "manual" | "ssh-import";

export type PickedFilePayload = {
    id: string;
    name: string;
    size: number;
    path: string;
    type?: string;
    relativePath?: string;
    folderGroupId?: string;
    folderName?: string;
    modifiedAt?: string;
};

export type FilePickerLocation = "desktop" | "documents" | "pictures";

export type PickFilesRequest = {
    location?: FilePickerLocation;
};

export type CaptureClipboardResponse =
    | { ok: true; file: PickedFilePayload; preview?: string }
    | { ok: false; message: string };

export type InspectDroppedPathsRequest = {
    paths: string[];
    reservedFolderNames?: string[];
};

export type DroppedFolderSummary = {
    id: string;
    name: string;
    path: string;
    fileCount: number;
    totalSize: number;
};

export type InspectDroppedPathsResponse = {
    ok: boolean;
    directFiles: PickedFilePayload[];
    folderFiles: PickedFilePayload[];
    folders: DroppedFolderSummary[];
    skippedCount: number;
    message?: string;
};

export type TransferFilePayload = PickedFilePayload;

export type SendFilesRequest = {
    targetId: string;
    targetName: string;
    host: string;
    port?: number;
    username?: string;
    identityFile?: string;
    hostKeyFingerprint?: string;
    dest?: string;
    verification?: TransferVerification;
    files: TransferFilePayload[];
};

export type SendFilesResponse = {
    receiptWarning?: boolean;
    ok: boolean;
    taskIds: string[];
    errorCode?: TransferErrorCode;
    identityFile?: string;
    message?: string;
};

export type TransferProgressEvent = {
    id: string;
    transferredBytes: number;
    totalBytes: number;
    speedBytesPerSecond: number;
    status: TransferStatus;
    errorMessage?: string;
    errorCode?: TransferErrorCode;
    retryable?: boolean;
};

export type RemoteDirectoryEntry = {
    name: string;
    path: string;
    type: "file" | "directory";
    size: number;
    modifiedAt?: string;
};

export type BrowseRemoteDirectoryRequest = {
    targetId: string;
    host: string;
    port?: number;
    username?: string;
    identityFile?: string;
    hostKeyFingerprint?: string;
    path?: string;
};

export type RemotePreviewResponse =
    | { ok: true; mime: string; bytes: Uint8Array; truncated: boolean }
    | { ok: false; message: string };

export type BrowseRemoteDirectoryResponse = {
    ok: boolean;
    homePath?: string;
    currentPath?: string;
    parentPath?: string;
    entries: RemoteDirectoryEntry[];
    errorCode?: TransferErrorCode;
    identityFile?: string;
    message?: string;
};

export type PrepareRemoteDownloadRequest = BrowseRemoteDirectoryRequest & {
    paths: string[];
};

export type DownloadDirectoryPayload = {
    relativePath: string;
    folderGroupId: string;
    folderName: string;
};

export type RemoteDownloadFolderSummary = {
    id: string;
    name: string;
    path: string;
    fileCount: number;
    totalSize: number;
};

export type PrepareRemoteDownloadResponse = {
    ok: boolean;
    files: TransferFilePayload[];
    directories: DownloadDirectoryPayload[];
    folders: RemoteDownloadFolderSummary[];
    skippedCount: number;
    errorCode?: TransferErrorCode;
    identityFile?: string;
    message?: string;
};

export type PickDownloadDirectoryResponse = {
    path?: string;
};

export type OpenLocalPathRequest = {
    path: string;
};

export type OpenLocalPathResponse = {
    ok: boolean;
    message?: string;
};

export type DownloadFilesRequest = {
    targetId: string;
    targetName: string;
    host: string;
    port?: number;
    username?: string;
    identityFile?: string;
    hostKeyFingerprint?: string;
    localDirectory: string;
    verification?: TransferVerification;
    files: TransferFilePayload[];
    directories?: DownloadDirectoryPayload[];
};

export type DownloadFilesResponse = SendFilesResponse;

export type TransferControlRequest =
    | { id: string; ids?: never }
    | { id?: never; ids: string[] };

export type TransferControlResponse = {
    ok: boolean;
    errorCode?: TransferErrorCode;
    identityFile?: string;
    message?: string;
};

export type RecoverableTransferItem = {
    id: string;
    batchId: string;
    status: Exclude<
        TransferStatus,
        "complete" | "failed" | "canceled"
    >;
    direction: "send" | "receive";
    fileName: string;
    totalBytes: number;
    transferredBytes: number;
    targetId: string;
    targetName: string;
    targetHost: string;
    identityFile?: string;
    destination?: string;
    folderGroupId?: string;
    folderName?: string;
    interruptedAt: string;
    retryable?: boolean;
    errorMessage?: string;
    errorCode?: TransferErrorCode;
};

export type ListRecoverableTransfersResponse = {
    items: RecoverableTransferItem[];
};

export type RecoverTransfersRequest = {
    ids: string[];
};

export type DiscardRecoverableTransfersRequest = RecoverTransfersRequest;

export type TransferHistoryStatus = "complete" | "failed" | "canceled";

export type HistoryFocus = { id: string };

export type TransferHistoryItem = {
    id: string;
    taskId: string;
    direction: "send" | "receive";
    fileName: string;
    totalBytes: number;
    transferredBytes: number;
    targetId: string;
    targetName: string;
    targetHost: string;
    destination?: string;
    localFile?: string;
    folderCount?: number;
    missing?: boolean;
    unavailable?: boolean;
    status: TransferHistoryStatus;
    errorMessage?: string;
    startedAt: string;
    finishedAt: string;
};

export type InboxAction = "status" | "choose" | "stop" | "scan";
export type InboxReport = {
    folder: string;
    added?: number;
    moved?: number;
    skipped?: number;
    error?: string;
};

export type ClearTransferHistoryResponse = {
    ok: boolean;
    message?: string;
};

export type TargetPayload = {
    id: string;
    name: string;
    detail: string;
    state: "在线" | "离线";
    type: TargetType;
    accent: "blue" | "green" | "teal" | "indigo";
    host: string;
    port?: number;
    username?: string;
    identityFile?: string;
    hostKeyFingerprint?: string;
    dest?: string;
    source: TargetSource;
    sshAlias?: string;
};

export type CreateTargetRequest = {
    name: string;
    host: string;
    port?: number;
    username?: string;
    identityFile?: string;
    hostKeyFingerprint?: string;
    dest?: string;
    type: TargetType;
    source?: TargetSource;
    sshAlias?: string;
};

export type UpdateTargetRequest = CreateTargetRequest & {
    id: string;
};

export type TargetMutationResponse = {
    ok: boolean;
    target?: TargetPayload;
    message?: string;
};

export type CreateTargetResponse = TargetMutationResponse;
export type UpdateTargetResponse = TargetMutationResponse;

export type DeleteTargetRequest = {
    id: string;
};

export type DeleteTargetResponse = {
    ok: boolean;
    message?: string;
};

export type SshIdentitySummary = {
    identityFile: string;
    publicKeyFile?: string;
    algorithm: string;
    fingerprint: string;
    label: string;
};

export type SshIdentityAccessStatus =
    | "ready"
    | "passphrase-required"
    | "error";

export type SshIdentityAccessResponse = {
    ok: boolean;
    status: SshIdentityAccessStatus;
    identityFile?: string;
    identity?: SshIdentitySummary;
    message?: string;
};

export type PickSshIdentityResponse = SshIdentityAccessResponse;

export type GetSshIdentityStatusRequest = {
    identityFile?: string;
};

export type UnlockSshIdentityRequest = {
    identityFile: string;
    passphrase: string;
};

export type UnlockSshIdentityResponse = SshIdentityAccessResponse;

export type SshAuthenticationRequest = {
    host: string;
    port?: number;
    username?: string;
    identityFile?: string;
    hostKeyFingerprint?: string;
};

export type SshAuthenticationStatus =
    | "connected"
    | "host-untrusted"
    | "host-mismatch"
    | "passphrase-required"
    | "authentication-failed"
    | "error";

export type SshAuthenticationResponse = {
    ok: boolean;
    status: SshAuthenticationStatus;
    hostKeyFingerprint?: string;
    identityFile?: string;
    identity?: SshIdentitySummary;
    message?: string;
};

export type AuthorizeSshKeyRequest = SshAuthenticationRequest & {
    password: string;
};

export type PrepareRemoteDestinationRequest = SshAuthenticationRequest & {
    destination?: string;
    createIfMissing?: boolean;
};

export type PrepareRemoteDestinationResponse = {
    ok: boolean;
    state?: "exists" | "missing" | "created" | "not-directory";
    resolvedPath?: string;
    errorCode?: TransferErrorCode;
    identityFile?: string;
    message?: string;
};

// 以系统默认程序打开常见文档和媒体，其余格式只定位到文件夹。
export function canOpenDownload(file: string) {
    return /\.(pdf|png|jpe?g|webp|gif|txt|mp3|mp4|mov|wav)$/i.test(file);
}

export type QuickLayout = { rows: number; extra: number; modal: boolean };
export type TaskProgress = { value: number; mode: "none" | "normal" | "paused" | "error" | "indeterminate" };
export type UpdateAction = "status" | "check" | "download" | "install" | "skip" | "enable" | "disable";
export type UpdateState = {
    current: string;
    platform: "windows" | "mac" | "unsupported";
    automatic: boolean;
    phase: "idle" | "checking" | "latest" | "available" | "downloading" | "ready" | "installing" | "error";
    version?: string;
    notes?: string;
    bytes?: number;
    percent?: number;
    message?: string;
};
