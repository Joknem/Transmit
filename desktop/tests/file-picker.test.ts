import { describe, expect, it } from "vitest";
import { validatePickFilesRequest } from "../electron/file-picker";

describe("file picker request validation", () => {
    it("accepts the default picker and each supported system location", () => {
        expect(validatePickFilesRequest(undefined)).toEqual({ ok: true });
        expect(validatePickFilesRequest({})).toEqual({ ok: true });

        for (const location of ["desktop", "documents", "pictures"] as const) {
            expect(validatePickFilesRequest({ location })).toEqual({
                ok: true,
                location,
            });
        }
    });

    it("rejects arbitrary paths and unsupported Electron locations", () => {
        for (const location of [
            "downloads",
            "userData",
            "../Desktop",
            "C:\\Users\\Admin\\Desktop",
        ]) {
            expect(validatePickFilesRequest({ location })).toEqual({
                ok: false,
            });
        }
    });

    it("rejects malformed or extended requests", () => {
        for (const request of [
            null,
            [],
            "desktop",
            1,
            { location: null },
            { location: "desktop", path: "C:\\" },
        ]) {
            expect(validatePickFilesRequest(request)).toEqual({ ok: false });
        }
    });
});
