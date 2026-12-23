import type { PickedFilePayload, TargetPayload } from "../electron/ipc";

export type PickedFile = PickedFilePayload & { preview?: string };

export type Device = TargetPayload & {
    location?: string;
    phoneId?: string;
};
