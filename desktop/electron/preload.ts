import {
    contextBridge,
    ipcRenderer,
    webUtils,
    type IpcRendererEvent,
} from "electron";
import type {
    AuthorizeSshKeyRequest,
    BrowseRemoteDirectoryRequest,
    BrowseRemoteDirectoryResponse,
    CaptureClipboardImageResponse,
    ClearTransferHistoryResponse,
    CreateTargetRequest,
    CreateTargetResponse,
    DeleteTargetRequest,
    DeleteTargetResponse,
    DiscardRecoverableTransfersRequest,
    DownloadFilesRequest,
    DownloadFilesResponse,
    GetSshIdentityStatusRequest,
    InspectDroppedPathsRequest,
    InspectDroppedPathsResponse,
    ListRecoverableTransfersResponse,
    OpenLocalPathRequest,
    OpenLocalPathResponse,
    PickFilesRequest,
    PickedFilePayload,
    PickDownloadDirectoryResponse,
    PickSshIdentityResponse,
    PrepareRemoteDestinationRequest,
    PrepareRemoteDestinationResponse,
    PrepareRemoteDownloadRequest,
    PrepareRemoteDownloadResponse,
    RecoverTransfersRequest,
    SendFilesRequest,
    SendFilesResponse,
    SshAuthenticationRequest,
    SshAuthenticationResponse,
    SshIdentityAccessResponse,
    TransferControlRequest,
    TransferControlResponse,
    TransferHistoryItem,
    TransferProgressEvent,
    UnlockSshIdentityRequest,
    UnlockSshIdentityResponse,
    UpdateTargetRequest,
    UpdateTargetResponse,
} from "./ipc.js";

contextBridge.exposeInMainWorld("transmit", {
    version: "0.3.5",
    peerSettings: () => ipcRenderer.invoke("peer:settings"),
    configurePeer: (settings: Omit<import("./ipc.js").PeerSettings, "inbox"> | null) => ipcRenderer.invoke("peer:configure", settings),
    peerRoute: (id: string) => ipcRenderer.invoke("peer:route", id),
    relayFiles: (request: SendFilesRequest) => ipcRenderer.invoke("peer:send", request),
    syncPeer: (key?: string) => ipcRenderer.invoke("peer:sync", key),
    onPeerIncoming: (callback: (request: DownloadFilesRequest) => void) => {
        const listener = (_event: IpcRendererEvent, request: DownloadFilesRequest) => callback(request);
        ipcRenderer.on("peer:incoming", listener);
        return () => { ipcRenderer.removeListener("peer:incoming", listener); };
    },
    platform: process.platform,
    listTargets: () => ipcRenderer.invoke("targets:list"),
    checkTargets: () => ipcRenderer.invoke("targets:check"),
    listSshCandidates: () => ipcRenderer.invoke("targets:ssh-candidates"),
    pickFiles: (request?: PickFilesRequest): Promise<PickedFilePayload[]> =>
        ipcRenderer.invoke("files:pick", request),
    captureClipboardImage: (): Promise<CaptureClipboardImageResponse> =>
        ipcRenderer.invoke("clipboard:capture-image"),
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
    inspectDroppedPaths: (
        request: InspectDroppedPathsRequest,
    ): Promise<InspectDroppedPathsResponse> =>
        ipcRenderer.invoke("files:inspect-dropped", request),
    updateTarget: (
        request: UpdateTargetRequest,
    ): Promise<UpdateTargetResponse> =>
        ipcRenderer.invoke("targets:update", request),
    createTarget: (
        request: CreateTargetRequest,
    ): Promise<CreateTargetResponse> =>
        ipcRenderer.invoke("targets:create", request),
    deleteTarget: (
        request: DeleteTargetRequest,
    ): Promise<DeleteTargetResponse> =>
        ipcRenderer.invoke("targets:delete", request),
    pickSshIdentity: (): Promise<PickSshIdentityResponse> =>
        ipcRenderer.invoke("ssh-auth:pick-identity"),
    getSshIdentityStatus: (
        request: GetSshIdentityStatusRequest,
    ): Promise<SshIdentityAccessResponse> =>
        ipcRenderer.invoke("ssh-auth:identity-status", request),
    unlockSshIdentity: (
        request: UnlockSshIdentityRequest,
    ): Promise<UnlockSshIdentityResponse> =>
        ipcRenderer.invoke("ssh-auth:unlock-identity", request),
    testSshAuthentication: (
        request: SshAuthenticationRequest,
    ): Promise<SshAuthenticationResponse> =>
        ipcRenderer.invoke("ssh-auth:test", request),
    authorizeSshKey: (
        request: AuthorizeSshKeyRequest,
    ): Promise<SshAuthenticationResponse> =>
        ipcRenderer.invoke("ssh-auth:authorize", request),
    prepareRemoteDestination: (
        request: PrepareRemoteDestinationRequest,
    ): Promise<PrepareRemoteDestinationResponse> =>
        ipcRenderer.invoke("remote:prepare-upload-destination", request),
    sendFiles: (request: SendFilesRequest): Promise<SendFilesResponse> =>
        ipcRenderer.invoke("transfer:send", request),
    browseRemoteDirectory: (
        request: BrowseRemoteDirectoryRequest,
    ): Promise<BrowseRemoteDirectoryResponse> =>
        ipcRenderer.invoke("remote:browse", request),
    prepareRemoteDownload: (
        request: PrepareRemoteDownloadRequest,
    ): Promise<PrepareRemoteDownloadResponse> =>
        ipcRenderer.invoke("remote:prepare-download", request),
    pickDownloadDirectory: (): Promise<PickDownloadDirectoryResponse> =>
        ipcRenderer.invoke("downloads:pick-directory"),
    openLocalPath: (
        request: OpenLocalPathRequest,
    ): Promise<OpenLocalPathResponse> =>
        ipcRenderer.invoke("local-path:open", request),
    openDiagnosticLogs: (): Promise<OpenLocalPathResponse> =>
        ipcRenderer.invoke("diagnostics:open-log-directory"),
    downloadFiles: (
        request: DownloadFilesRequest,
    ): Promise<DownloadFilesResponse> =>
        ipcRenderer.invoke("transfer:download", request),
    pauseTransfer: (
        request: TransferControlRequest,
    ): Promise<TransferControlResponse> =>
        ipcRenderer.invoke("transfer:pause", request),
    resumeTransfer: (
        request: TransferControlRequest,
    ): Promise<TransferControlResponse> =>
        ipcRenderer.invoke("transfer:resume", request),
    cancelTransfer: (
        request: TransferControlRequest,
    ): Promise<TransferControlResponse> =>
        ipcRenderer.invoke("transfer:cancel", request),
    listRecoverableTransfers: (): Promise<ListRecoverableTransfersResponse> =>
        ipcRenderer.invoke("transfer:list-recoverable"),
    recoverTransfers: (
        request: RecoverTransfersRequest,
    ): Promise<TransferControlResponse> =>
        ipcRenderer.invoke("transfer:recover", request),
    discardRecoverableTransfers: (
        request: DiscardRecoverableTransfersRequest,
    ): Promise<TransferControlResponse> =>
        ipcRenderer.invoke("transfer:discard-recoverable", request),
    listTransferHistory: (): Promise<TransferHistoryItem[]> =>
        ipcRenderer.invoke("history:list"),
    clearTransferHistory: (): Promise<ClearTransferHistoryResponse> =>
        ipcRenderer.invoke("history:clear"),
    minimizeWindow: (): Promise<void> =>
        ipcRenderer.invoke("window:minimize"),
    toggleMaximizeWindow: (): Promise<boolean> =>
        ipcRenderer.invoke("window:toggle-maximize"),
    isWindowMaximized: (): Promise<boolean> =>
        ipcRenderer.invoke("window:is-maximized"),
    closeWindow: (): Promise<void> => ipcRenderer.invoke("window:close"),
    onWindowMaximizedChange: (callback: (maximized: boolean) => void) => {
        const listener = (
            _event: IpcRendererEvent,
            maximized: boolean,
        ) => {
            callback(maximized);
        };

        ipcRenderer.on("window:maximized-change", listener);
        return () => {
            ipcRenderer.removeListener("window:maximized-change", listener);
        };
    },
    onTransferUpdate: (callback: (update: TransferProgressEvent) => void) => {
        const listener = (
            _event: IpcRendererEvent,
            update: TransferProgressEvent,
        ) => {
            callback(update);
        };

        ipcRenderer.on("transfer:update", listener);
        return () => {
            ipcRenderer.removeListener("transfer:update", listener);
        };
    },
});
