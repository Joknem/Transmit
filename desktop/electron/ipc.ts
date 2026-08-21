export type TransferStatus =
    | "waiting"
    | "running"
    | "paused"
    | "complete"
    | "failed"
    | "canceled";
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
};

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
    files: TransferFilePayload[];
};

export type SendFilesResponse = {
    ok: boolean;
    taskIds: string[];
    message?: string;
};

export type TransferProgressEvent = {
    id: string;
    transferredBytes: number;
    totalBytes: number;
    speedBytesPerSecond: number;
    status: TransferStatus;
    errorMessage?: string;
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

export type BrowseRemoteDirectoryResponse = {
    ok: boolean;
    currentPath?: string;
    parentPath?: string;
    entries: RemoteDirectoryEntry[];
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
    files: TransferFilePayload[];
    directories?: DownloadDirectoryPayload[];
};

export type DownloadFilesResponse = SendFilesResponse;

export type TransferControlRequest =
    | { id: string; ids?: never }
    | { id?: never; ids: string[] };

export type TransferControlResponse = {
    ok: boolean;
    message?: string;
};

export type TransferHistoryStatus = "complete" | "failed" | "canceled";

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
    status: TransferHistoryStatus;
    errorMessage?: string;
    startedAt: string;
    finishedAt: string;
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

export type PickSshIdentityResponse = {
    ok: boolean;
    identity?: SshIdentitySummary;
    message?: string;
};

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
    | "authentication-failed"
    | "error";

export type SshAuthenticationResponse = {
    ok: boolean;
    status: SshAuthenticationStatus;
    hostKeyFingerprint?: string;
    identity?: SshIdentitySummary;
    message?: string;
};

export type AuthorizeSshKeyRequest = SshAuthenticationRequest & {
    password: string;
};
