import {
    contextBridge,
    ipcRenderer,
    webUtils,
    type IpcRendererEvent,
} from "electron";
import type {
    PickedFilePayload,
    SendFilesRequest,
    SendFilesResponse,
    TransferProgressEvent,
    UpdateTargetRequest,
    UpdateTargetResponse,
} from "./ipc.js";

contextBridge.exposeInMainWorld("transmit", {
    version: "0.1.0",
    platform: process.platform,
    listTargets: () => ipcRenderer.invoke("targets:list"),
    checkTargets: () => ipcRenderer.invoke("targets:check"),
    pickFiles: (): Promise<PickedFilePayload[]> =>
        ipcRenderer.invoke("files:pick"),
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
    updateTarget: (
        request: UpdateTargetRequest,
    ): Promise<UpdateTargetResponse> =>
        ipcRenderer.invoke("targets:update", request),
    sendFiles: (request: SendFilesRequest): Promise<SendFilesResponse> =>
        ipcRenderer.invoke("transfer:send", request),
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
