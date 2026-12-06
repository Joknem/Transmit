/// <reference types="vite/client" />
import type {
    AuthorizeSshKeyRequest,
    PeerSettings,
    PeerRoute,
    PeerSyncResult,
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
    PickSshIdentityResponse,
    PickDownloadDirectoryResponse,
    PrepareRemoteDownloadRequest,
    PrepareRemoteDownloadResponse,
    PrepareRemoteDestinationRequest,
    PrepareRemoteDestinationResponse,
    RecoverTransfersRequest,
    SendFilesRequest,
    SendFilesResponse,
    SshAuthenticationRequest,
    SshAuthenticationResponse,
    TransferControlRequest,
    TransferControlResponse,
    TransferHistoryItem,
    TransferProgressEvent,
    SshIdentityAccessResponse,
    UnlockSshIdentityRequest,
    UnlockSshIdentityResponse,
    UpdateTargetRequest,
    UpdateTargetResponse,
} from "../electron/ipc";
import type { Device, PickedFile } from "./types";

declare global {
    interface Window {
        transmit?: {
            version: string;
            peerSettings: () => Promise<PeerSettings | null>;
            configurePeer: (settings: Omit<PeerSettings, "inbox"> | null) => Promise<PeerSettings | null>;
            peerRoute: (id: string) => Promise<PeerRoute | null>;
            relayFiles: (request: SendFilesRequest) => Promise<SendFilesResponse>;
            syncPeer: (key?: string) => Promise<PeerSyncResult>;
            onPeerIncoming: (callback: (request: DownloadFilesRequest) => void) => () => void;
            platform: string;
            listTargets: () => Promise<Device[]>;
            checkTargets: () => Promise<Device[]>;
            listSshCandidates: () => Promise<Device[]>;
            pickFiles: (request?: PickFilesRequest) => Promise<PickedFile[]>;
            captureClipboardImage: () => Promise<CaptureClipboardImageResponse>;
            getPathForFile: (file: File) => string;
            inspectDroppedPaths: (
                request: InspectDroppedPathsRequest,
            ) => Promise<InspectDroppedPathsResponse>;
            updateTarget: (
                request: UpdateTargetRequest,
            ) => Promise<UpdateTargetResponse>;
            createTarget: (
                request: CreateTargetRequest,
            ) => Promise<CreateTargetResponse>;
            deleteTarget: (
                request: DeleteTargetRequest,
            ) => Promise<DeleteTargetResponse>;
            pickSshIdentity: () => Promise<PickSshIdentityResponse>;
            getSshIdentityStatus: (
                request: GetSshIdentityStatusRequest,
            ) => Promise<SshIdentityAccessResponse>;
            unlockSshIdentity: (
                request: UnlockSshIdentityRequest,
            ) => Promise<UnlockSshIdentityResponse>;
            testSshAuthentication: (
                request: SshAuthenticationRequest,
            ) => Promise<SshAuthenticationResponse>;
            authorizeSshKey: (
                request: AuthorizeSshKeyRequest,
            ) => Promise<SshAuthenticationResponse>;
            prepareRemoteDestination: (
                request: PrepareRemoteDestinationRequest,
            ) => Promise<PrepareRemoteDestinationResponse>;
            sendFiles: (request: SendFilesRequest) => Promise<SendFilesResponse>;
            browseRemoteDirectory: (
                request: BrowseRemoteDirectoryRequest,
            ) => Promise<BrowseRemoteDirectoryResponse>;
            prepareRemoteDownload: (
                request: PrepareRemoteDownloadRequest,
            ) => Promise<PrepareRemoteDownloadResponse>;
            pickDownloadDirectory: () => Promise<PickDownloadDirectoryResponse>;
            openLocalPath: (
                request: OpenLocalPathRequest,
            ) => Promise<OpenLocalPathResponse>;
            openDiagnosticLogs: () => Promise<OpenLocalPathResponse>;
            downloadFiles: (
                request: DownloadFilesRequest,
            ) => Promise<DownloadFilesResponse>;
            pauseTransfer: (
                request: TransferControlRequest,
            ) => Promise<TransferControlResponse>;
            resumeTransfer: (
                request: TransferControlRequest,
            ) => Promise<TransferControlResponse>;
            cancelTransfer: (
                request: TransferControlRequest,
            ) => Promise<TransferControlResponse>;
            listRecoverableTransfers: () =>
                Promise<ListRecoverableTransfersResponse>;
            recoverTransfers: (
                request: RecoverTransfersRequest,
            ) => Promise<TransferControlResponse>;
            discardRecoverableTransfers: (
                request: DiscardRecoverableTransfersRequest,
            ) => Promise<TransferControlResponse>;
            listTransferHistory: () => Promise<TransferHistoryItem[]>;
            clearTransferHistory: () => Promise<ClearTransferHistoryResponse>;
            minimizeWindow: () => Promise<void>;
            toggleMaximizeWindow: () => Promise<boolean>;
            isWindowMaximized: () => Promise<boolean>;
            closeWindow: () => Promise<void>;
            onWindowMaximizedChange: (
                callback: (maximized: boolean) => void,
            ) => () => void;
            onTransferUpdate: (
                callback: (update: TransferProgressEvent) => void,
            ) => () => void;
        };
    }
}

export {};
