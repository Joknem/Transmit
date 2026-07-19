/// <reference types="vite/client" />
import type {
    SendFilesRequest,
    SendFilesResponse,
    TransferProgressEvent,
    UpdateTargetRequest,
    UpdateTargetResponse,
} from "../electron/ipc";
import type { Device, PickedFile } from "./types";

declare global {
    interface Window {
        transmit?: {
            version: string;
            platform: string;
            listTargets: () => Promise<Device[]>;
            checkTargets: () => Promise<Device[]>;
            pickFiles: () => Promise<PickedFile[]>;
            getPathForFile: (file: File) => string;
            updateTarget: (
                request: UpdateTargetRequest,
            ) => Promise<UpdateTargetResponse>;
            sendFiles: (request: SendFilesRequest) => Promise<SendFilesResponse>;
            onTransferUpdate: (
                callback: (update: TransferProgressEvent) => void,
            ) => () => void;
        };
    }
}

export {};
