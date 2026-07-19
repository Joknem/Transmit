export type TransferStatus = "waiting" | "running" | "complete" | "failed";
export type TargetType = "pc" | "nas" | "smartphone";

export type PickedFilePayload = {
    id: string;
    name: string;
    size: number;
    path: string;
    type?: string;
};

export type TransferFilePayload = PickedFilePayload;

export type SendFilesRequest = {
    targetId: string;
    targetName: string;
    host: string;
    port?: number;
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
    dest?: string;
};

export type UpdateTargetRequest = {
    id: string;
    name: string;
    host: string;
    port?: number;
    dest?: string;
    type: TargetType;
};

export type UpdateTargetResponse = {
    ok: boolean;
    target?: TargetPayload;
    message?: string;
};
