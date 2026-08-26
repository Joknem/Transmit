import type { FilePickerLocation, PickFilesRequest } from "./ipc.js";

const filePickerLocations = new Set<FilePickerLocation>([
    "desktop",
    "documents",
    "pictures",
]);

export type PickFilesRequestValidation =
    | { ok: true; location?: FilePickerLocation }
    | { ok: false };

export function validatePickFilesRequest(
    request: unknown,
): PickFilesRequestValidation {
    if (request === undefined) {
        return { ok: true };
    }

    if (
        typeof request !== "object" ||
        request === null ||
        Array.isArray(request)
    ) {
        return { ok: false };
    }

    const keys = Object.keys(request);
    if (keys.some((key) => key !== "location")) {
        return { ok: false };
    }

    const location = (request as PickFilesRequest).location;
    if (location === undefined) {
        return { ok: true };
    }

    if (!filePickerLocations.has(location)) {
        return { ok: false };
    }

    return { ok: true, location };
}
