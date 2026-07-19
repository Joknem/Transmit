import type { PickedFilePayload, TargetPayload } from "../electron/ipc";

export type PickedFile = PickedFilePayload;

export type Device = TargetPayload & {
    location?: string;
};
